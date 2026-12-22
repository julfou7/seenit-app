/**
 * #504 : prévalidation exhaustive et non destructive de la migration Firestore.
 *
 * Toutes les préconditions connues sont évaluées en une seule passe, sans s'arrêter au premier échec. Les
 * commandes GCP passent par une allowlist de lectures : une mutation ne peut pas être ajoutée ici par erreur.
 * Le checkpoint ne contient ni contenu de document, ni membre IAM, ni jeton, ni sortie d'erreur brute.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PLAN = Object.freeze({
  project: 'gen-lang-client-0201895414',
  repository: 'julfou7/seenit-app',
  defaultDatabase: 'default',
  aiDatabase: 'ai-studio-seenit-065aead8-cc5a-4b86-9f25-dd812194ffa4',
  rollbackArtifactDatabase: '(default)',
  defaultLocation: 'eur3',
  aiLocation: 'us-west1',
  cloudRunRegion: 'europe-west1',
  cloudRunService: 'seenit-app',
  canonicalOrigin: 'https://seenit.cloud.run'
});

const READ_ONLY_GCLOUD_COMMANDS = Object.freeze([
  'auth print-access-token',
  'eventarc triggers list',
  'firestore databases describe',
  'firestore databases list',
  'firestore fields ttls list',
  'firestore indexes composite list',
  'firestore indexes fields list',
  'functions list',
  'run services describe',
  'run services get-iam-policy',
  'storage buckets list'
]);

const REQUIRED_PERMISSIONS = Object.freeze([
  'datastore.databases.create',
  'datastore.databases.delete',
  'datastore.databases.export',
  'datastore.databases.import',
  'datastore.databases.update',
  'datastore.entities.get',
  'datastore.entities.list',
  'firebaserules.releases.update',
  'firebaserules.rulesets.create',
  'run.services.setIamPolicy',
  'run.services.update',
  'storage.buckets.create',
  'storage.objects.create',
  'storage.objects.get'
]);

const FAILURE_LABELS = Object.freeze({
  api_disabled: 'API GCP désactivée',
  permission_denied: 'permission de lecture absente',
  not_found: 'ressource introuvable',
  invalid_output: 'réponse illisible',
  command_failed: 'commande en échec'
});

const MODES = new Set(['preflight-only', 'migrate', 'resume']);

class ReadError extends Error {
  constructor(kind) {
    super(FAILURE_LABELS[kind]);
    this.kind = kind;
  }
}

function classifyFailure(stderr) {
  const text = String(stderr || '');
  if (/SERVICE_DISABLED|has not been used in project|not enabled/i.test(text)) return 'api_disabled';
  if (/PERMISSION_DENIED|does not have permission|\b403\b/i.test(text)) return 'permission_denied';
  if (/NOT_FOUND|could not be found|cannot find|\b404\b/i.test(text)) return 'not_found';
  return 'command_failed';
}

function assertReadOnlyGcloud(args) {
  const command = args.slice(0, args.findIndex(arg => arg.startsWith('-')) >>> 0).join(' ');
  const allowed = READ_ONLY_GCLOUD_COMMANDS.some(entry => command === entry || command.startsWith(`${entry} `));
  if (!allowed) throw new Error(`Commande gcloud refusée par le préflight en lecture seule : ${command}`);
}

function createReader(spawn = spawnSync) {
  const run = (command, args, input) => {
    const result = spawn(command, args, {
      encoding: 'utf8',
      input,
      maxBuffer: 64 * 1024 * 1024,
      // gcloud peut proposer d'activer une API désactivée : ce serait une mutation.
      env: { ...process.env, CLOUDSDK_CORE_SHOULD_PROMPT_TO_ENABLE_API: 'false', CLOUDSDK_CORE_DISABLE_PROMPTS: '1' }
    });
    if (result.error || result.status !== 0) throw new ReadError(classifyFailure(result.stderr));
    return result.stdout;
  };
  const parse = text => {
    try {
      return JSON.parse(text);
    } catch {
      throw new ReadError('invalid_output');
    }
  };
  const gcloud = args => {
    assertReadOnlyGcloud(args);
    return run('gcloud', args);
  };
  return {
    gcloudJson: args => parse(gcloud([...args, '--format=json'])),
    head: () => run('git', ['rev-parse', 'HEAD']).trim(),
    digest: (project, databaseId, probe) => {
      const args = ['scripts/firestore-database-digest.cjs', ...(probe ? ['--probe'] : []), databaseId];
      const result = spawn('node', args, {
        encoding: 'utf8',
        env: { ...process.env, GOOGLE_CLOUD_PROJECT: project }
      });
      if (result.error || result.status !== 0) throw new ReadError(classifyFailure(result.stderr));
      return parse(result.stdout);
    },
    // testIamPermissions n'exige aucun droit et ne modifie rien ; le jeton passe par stdin, jamais par argv.
    grantedPermissions: (project, permissions) => {
      const token = gcloud(['auth', 'print-access-token']).trim();
      const config = [
        `url = "https://cloudresourcemanager.googleapis.com/v1/projects/${project}:testIamPermissions"`,
        `header = "Authorization: Bearer ${token}"`,
        'header = "Content-Type: application/json"'
      ].join('\n');
      const body = JSON.stringify({ permissions });
      const output = run('curl', ['--silent', '--show-error', '--fail', '--max-time', '30', '--data', body, '--config', '-'], config);
      return parse(output).permissions || [];
    },
    health: origin => {
      try {
        const output = run('curl', ['--silent', '--show-error', '--max-time', '15', '--write-out', '\n%{http_code}', `${origin}/api/health`]);
        const separator = output.lastIndexOf('\n');
        const status = Number(output.slice(separator + 1));
        let body = null;
        try {
          body = JSON.parse(output.slice(0, separator));
        } catch {
          // Un corps non JSON est un endpoint non sain, pas une erreur de lecture.
        }
        return { status, body };
      } catch {
        return { status: 0, body: null };
      }
    }
  };
}

const databaseId = database => String(database.name || '').split('/').at(-1);

/** Les tombstones (`deleteTime`) d'anciennes bases ne font pas partie de la topologie active. */
function activeDatabaseIds(databases) {
  return databases.filter(database => !database.deleteTime).map(databaseId).sort();
}

function mismatches(metadata, expected) {
  return Object.entries(expected)
    .filter(([key, value]) => metadata[key] !== value)
    .map(([key, value]) => `${key}=${metadata[key] ?? 'absent'} (attendu ${value})`);
}

/**
 * Un service public l'est soit par désactivation du contrôle IAM d'invocation, soit par `allUsers`. Aucun des
 * deux n'est supposé : le verrou de trafic sait suspendre et rétablir chacun d'eux.
 */
function publicAccessModes(service, policy) {
  const modes = [];
  if (String(service?.metadata?.annotations?.['run.googleapis.com/invoker-iam-disabled'] ?? 'false') === 'true') {
    modes.push('invoker-iam-disabled');
  }
  const allUsers = (policy?.bindings || []).some(
    binding => binding.role === 'roles/run.invoker' && (binding.members || []).includes('allUsers')
  );
  if (allUsers) modes.push('all-users');
  return modes;
}

function isCanonicalHealth({ status, body }) {
  return status === 200 && body?.status === 'ok' && body?.service === 'seenit-backend' && body?.identity === 'canonical';
}

/** `gcloud storage` a renvoyé du camelCase REST puis du snake_case : au moins une des deux formes doit être lisible. */
function hasReadableBucketContract(bucket) {
  const uniform = bucket.uniform_bucket_level_access ?? bucket.iamConfiguration?.uniformBucketLevelAccess?.enabled;
  const prevention = bucket.public_access_prevention ?? bucket.iamConfiguration?.publicAccessPrevention;
  return typeof uniform === 'boolean' && typeof prevention === 'string' && typeof bucket.location === 'string';
}

function expectedCommand(plan, sha, resumeRunId) {
  return `/migrate-firestore-default project=${plan.project} sha=${sha}${resumeRunId ? ` resume=${resumeRunId}` : ''}`;
}

function runPreflight({ mode, env, reader, plan = PLAN, resumeState = null, readFile = file => fs.readFileSync(file, 'utf8') }) {
  if (!MODES.has(mode)) throw new Error(`Mode de préflight inconnu : ${mode}`);
  const checks = [];
  const facts = { rollbackArtifactPresent: false, publicAccessModes: [] };
  const raw = {};
  const record = (id, status, detail) => {
    checks.push({ id, status, detail });
    return status === 'PASS';
  };
  const verify = (id, evaluate) => {
    try {
      const { ok, detail, skipped } = evaluate();
      return record(id, skipped ? 'SKIP' : ok ? 'PASS' : 'FAIL', detail);
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      return record(id, 'FAIL', `Lecture impossible : ${error.message}.`);
    }
  };
  const project = env.GCP_PROJECT_ID || '';
  const sha = env.SEENIT_MIGRATION_SHA || '';

  const projectOk = verify('project', () => ({ ok: project === plan.project, detail: `Projet ${plan.project} exigé.` }));
  verify('main-sha', () => ({
    ok: /^[0-9a-f]{40}$/.test(sha) && reader.head() === sha,
    detail: 'Le checkout doit être exactement le SHA autorisé.'
  }));
  verify('repository', () => ({ ok: env.GITHUB_REPOSITORY === plan.repository, detail: `Dépôt ${plan.repository} exigé.` }));
  verify('owner-command', () => {
    if (mode === 'preflight-only') return { skipped: true, detail: 'Exigée seulement pour une migration.' };
    const command = expectedCommand(plan, sha, mode === 'resume' ? resumeState?.runId : '');
    return {
      ok: env.GITHUB_EVENT_NAME === 'issue_comment' && env.SEENIT_MIGRATION_CONFIRMATION === command,
      detail: 'Commentaire propriétaire contenant la commande exacte.'
    };
  });

  // Un projet inattendu n'est jamais interrogé.
  if (!projectOk) {
    record('gcp', 'SKIP', 'Lectures GCP non exécutées sur un projet refusé.');
    return buildCheckpoint({ mode, env, plan, sha, checks, facts, raw });
  }

  verify('static-config', () => {
    const lockdown = JSON.parse(readFile('firebase.migration-lockdown.json')).firestore.map(entry => entry.database).sort();
    const canonical = JSON.parse(readFile('firebase.json')).firestore.map(entry => entry.database);
    const rule = JSON.parse(readFile('config/firestore-export-lifecycle.json')).rule[0];
    return {
      ok: lockdown.join() === [plan.aiDatabase, plan.defaultDatabase].sort().join()
        && canonical.join() === plan.defaultDatabase
        && rule.action.type === 'Delete' && rule.condition.age === 30,
      detail: 'Règles de maintenance, règles canoniques et expiration des exports.'
    };
  });

  let databases = [];
  const gcp = ['--project', plan.project];
  const active = () => activeDatabaseIds(databases);
  const listed = verify('database-inventory', () => {
    databases = reader.gcloudJson(['firestore', 'databases', 'list', ...gcp]);
    return { ok: Array.isArray(databases), detail: 'Inventaire des bases Firestore lisible.' };
  });
  const unlisted = { skipped: true, detail: 'Inventaire des bases indisponible.' };

  const describeDatabase = (id, database, expected) => verify(id, () => {
    if (!listed) return unlisted;
    if (!active().includes(database)) return { ok: false, detail: `Base ${database} absente.` };
    const metadata = reader.gcloudJson(['firestore', 'databases', 'describe', ...gcp, '--database', database]);
    raw[database] = metadata;
    const differences = mismatches(metadata, expected);
    return { ok: differences.length === 0, detail: differences.join(' ; ') || 'Métadonnées conformes.' };
  });

  const describeCloudRun = () => {
    const target = [plan.cloudRunService, ...gcp, '--region', plan.cloudRunRegion];
    facts.publicAccessModes = publicAccessModes(
      reader.gcloudJson(['run', 'services', 'describe', ...target]),
      reader.gcloudJson(['run', 'services', 'get-iam-policy', ...target])
    );
    return facts.publicAccessModes;
  };

  if (mode === 'resume') {
    verify('resume-state', () => ({
      ok: isResumableState(resumeState, plan),
      detail: 'Checkpoint d’une migration interrompue après suppression de default, avec export et digest source.'
    }));
    verify('topology', () => listed
      ? { ok: active().every(id => id === plan.defaultDatabase), detail: `Bases actives : ${active().join(', ') || 'aucune'}.` }
      : unlisted);
    // Réimporter un export dans une base déjà rouverte écraserait des écritures récentes.
    verify('traffic-still-locked', () => {
      const modes = describeCloudRun();
      const publiclyHealthy = isCanonicalHealth(reader.health(plan.canonicalOrigin));
      return { ok: modes.length === 0 && !publiclyHealthy, detail: 'Cloud Run doit être resté en maintenance.' };
    });
  } else {
    verify('topology', () => {
      if (!listed) return unlisted;
      const expected = [plan.defaultDatabase, plan.aiDatabase].sort();
      const withArtifact = [...expected, plan.rollbackArtifactDatabase].sort();
      const found = active().join();
      facts.rollbackArtifactPresent = active().includes(plan.rollbackArtifactDatabase);
      return {
        ok: found === expected.join() || found === withArtifact.join(),
        detail: found === plan.defaultDatabase
          ? 'default est la seule base active : la migration a déjà eu lieu.'
          : `${active().length} base(s) active(s), ${databases.length - active().length} tombstone(s) ignoré(s).`
      };
    });
    const standard = {
      databaseEdition: 'STANDARD',
      type: 'FIRESTORE_NATIVE',
      freeTier: false,
      pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED'
    };
    describeDatabase('default-metadata', plan.defaultDatabase, {
      ...standard,
      locationId: plan.defaultLocation,
      deleteProtectionState: 'DELETE_PROTECTION_ENABLED'
    });
    describeDatabase('ai-studio-metadata', plan.aiDatabase, {
      ...standard,
      locationId: plan.aiLocation,
      databaseEdition: 'ENTERPRISE',
      freeTier: true,
      deleteProtectionState: 'DELETE_PROTECTION_DISABLED',
      firestoreDataAccessMode: 'DATA_ACCESS_MODE_ENABLED'
    });
    if (facts.rollbackArtifactPresent) {
      describeDatabase('rollback-artifact-metadata', plan.rollbackArtifactDatabase, {
        ...standard,
        locationId: 'nam5',
        deleteProtectionState: 'DELETE_PROTECTION_DISABLED'
      });
      verify('rollback-artifact-empty', () => {
        const report = reader.digest(plan.project, plan.rollbackArtifactDatabase, false);
        return {
          ok: report.documentCount === 0 && Object.keys(report.collectionGroupCounts).length === 0,
          detail: `${report.documentCount} document(s) dans l’artefact de rollback (0 exigé).`
        };
      });
    }

    for (const [label, database] of [['default', plan.defaultDatabase], ['ai-studio', plan.aiDatabase]]) {
      const target = [...gcp, '--database', database];
      const present = listed && active().includes(database);
      const absent = { skipped: true, detail: `Base ${label} non inventoriée.` };
      verify(`${label}-digest-contract`, () => {
        if (!present) return absent;
        reader.digest(plan.project, database, true);
        return { ok: true, detail: 'Parcours documentaire accepté par l’API.' };
      });
      verify(`${label}-indexes`, () => {
        if (!present) return absent;
        const composite = reader.gcloudJson(['firestore', 'indexes', 'composite', 'list', ...target]);
        const fields = reader.gcloudJson(['firestore', 'indexes', 'fields', 'list', ...target]);
        const exemptions = fields.filter(field => !String(field.name).includes('/collectionGroups/__default__/'));
        return {
          ok: composite.length === 0 && exemptions.length === 0,
          detail: `${composite.length} index composite(s), ${exemptions.length} exemption(s) de champ.`
        };
      });
      verify(`${label}-ttl`, () => {
        if (!present) return absent;
        const ttls = reader.gcloudJson(['firestore', 'fields', 'ttls', 'list', ...target]);
        return { ok: ttls.length === 0, detail: `${ttls.length} politique(s) TTL.` };
      });
    }

    for (const [id, args] of [
      ['eventarc-triggers', ['eventarc', 'triggers', 'list', ...gcp, '--location=-']],
      ['cloud-functions', ['functions', 'list', ...gcp, '--v2']]
    ]) {
      verify(id, () => ({
        ok: !/firestore|document/i.test(JSON.stringify(reader.gcloudJson(args))),
        detail: 'Aucun déclencheur Firestore ne doit exister.'
      }));
    }

    verify('run-resource-names', () => {
      if (!listed) return unlisted;
      const names = [env.VERIFY_DEFAULT, env.VERIFY_AI];
      return {
        ok: names.every(name => /^[a-z][a-z0-9-]{2,61}[a-z0-9]$/.test(name || ''))
          && !databases.some(database => names.includes(databaseId(database))),
        detail: 'Identifiants des bases de répétition valides et libres.'
      };
    });
    verify('export-buckets', () => {
      const buckets = reader.gcloudJson(['storage', 'buckets', 'list', ...gcp]);
      const names = [env.DEFAULT_BUCKET, env.AI_BUCKET];
      const readable = buckets.every(hasReadableBucketContract);
      return {
        ok: names.every(name => /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name || ''))
          && !buckets.some(bucket => names.includes(bucket.name))
          && readable,
        detail: readable ? 'Noms libres et métadonnées de bucket lisibles.' : 'Format des métadonnées de bucket inconnu.'
      };
    });
    verify('cloud-run-invocation-mode', () => {
      const modes = describeCloudRun();
      return {
        ok: modes.length > 0,
        detail: modes.length > 0 ? `Mode public : ${modes.join(' + ')}.` : 'Aucun mode public supporté par le verrou de trafic.'
      };
    });
    verify('canonical-health', () => {
      const health = reader.health(plan.canonicalOrigin);
      return { ok: isCanonicalHealth(health), detail: `${plan.canonicalOrigin}/api/health : HTTP ${health.status || 'injoignable'}.` };
    });
  }

  verify('write-permissions', () => {
    const granted = new Set(reader.grantedPermissions(plan.project, REQUIRED_PERMISSIONS));
    const missing = REQUIRED_PERMISSIONS.filter(permission => !granted.has(permission));
    return {
      ok: missing.length === 0,
      detail: missing.length === 0 ? 'Droits de migration présents.' : `Droits absents : ${missing.join(', ')}.`
    };
  });

  return buildCheckpoint({ mode, env, plan, sha, checks, facts, raw });
}

function buildCheckpoint({ mode, env, plan, sha, checks, facts, raw }) {
  const failures = checks.filter(check => check.status === 'FAIL').map(check => check.id);
  const checkpoint = {
    schemaVersion: 1,
    kind: 'preflight',
    mode,
    status: failures.length === 0 ? 'PASS' : 'FAIL',
    project: plan.project,
    sha,
    runId: env.GITHUB_RUN_ID || 'local',
    failures,
    checks,
    facts,
    nextAction: failures.length === 0
      ? 'Toutes les préconditions connues sont satisfaites.'
      : `Traiter en une fois : ${failures.join(', ')}. Aucune ressource n’a été créée ni modifiée.`
  };
  return { checkpoint, raw };
}

/** Une reprise n'a de sens qu'après engagement de la suppression de default et avant preuve de sa restauration. */
function isResumableState(state, plan = PLAN) {
  const run = `${state?.runId}-${state?.runAttempt}`;
  return state?.schemaVersion === 1
    && state.kind === 'migration'
    && state.project === plan.project
    && /^[0-9]+-[0-9]+$/.test(run)
    && state.defaultDeleted === true
    && state.defaultRestored === false
    && state.defaultExport === `gs://${plan.project}-fs-default-${run}/default`
    && Number.isInteger(state.defaultSource?.documentCount)
    && /^[0-9a-f]{64}$/.test(state.defaultSource?.digest || '')
    && Array.isArray(state.publicAccessModes)
    && state.publicAccessModes.length > 0
    && state.publicAccessModes.every(mode => ['invoker-iam-disabled', 'all-users'].includes(mode));
}

function renderReport(checkpoint) {
  const icons = { PASS: '✅', FAIL: '❌', SKIP: '➖' };
  return [
    `## Préflight Firestore (${checkpoint.mode}) : ${checkpoint.status}`,
    '',
    '| Précondition | Résultat | Détail |',
    '|---|---|---|',
    ...checkpoint.checks.map(check => `| ${check.id} | ${icons[check.status]} ${check.status} | ${check.detail} |`),
    '',
    checkpoint.nextAction,
    ''
  ].join('\n');
}

function main() {
  const [mode, stateDirectory] = process.argv.slice(2);
  if (!MODES.has(mode) || !stateDirectory) {
    throw new Error('Usage: node scripts/firestore-migration-preflight.cjs <preflight-only|migrate|resume> <dossier>');
  }
  const resumeState = mode === 'resume'
    ? JSON.parse(fs.readFileSync(process.env.SEENIT_MIGRATION_RESUME_STATE || '', 'utf8'))
    : null;
  const { checkpoint, raw } = runPreflight({ mode, env: process.env, reader: createReader(), resumeState });
  fs.mkdirSync(stateDirectory, { recursive: true });
  fs.writeFileSync(path.join(stateDirectory, 'preflight.json'), `${JSON.stringify(checkpoint, null, 2)}\n`);
  if (raw[PLAN.aiDatabase]) {
    fs.writeFileSync(path.join(stateDirectory, 'ai-before.json'), JSON.stringify(raw[PLAN.aiDatabase]));
  }
  const report = renderReport(checkpoint);
  process.stdout.write(report);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (checkpoint.status !== 'PASS') process.exitCode = 1;
}

module.exports = {
  PLAN,
  READ_ONLY_GCLOUD_COMMANDS,
  REQUIRED_PERMISSIONS,
  ReadError,
  assertReadOnlyGcloud,
  classifyFailure,
  createReader,
  isResumableState,
  renderReport,
  runPreflight
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`[Firestore preflight] ${error.message}`);
    process.exitCode = 1;
  }
}
