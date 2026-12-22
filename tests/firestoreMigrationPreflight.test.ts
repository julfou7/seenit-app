import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

interface Check { id: string; status: 'PASS' | 'FAIL' | 'SKIP'; detail: string }
interface Checkpoint { status: string; failures: string[]; checks: Check[]; nextAction: string }
interface MigrationState {
  status: string;
  phase: string;
  completedPhases: string[];
  runId: string;
  defaultDeleted: boolean;
  defaultRestored: boolean;
}
interface Database { name: string; docs: string[]; deleteProtectionState: string; freeTier: boolean; [key: string]: unknown }
interface Fault { match: string; times: number; apply?: string; stderr?: string }

const require = createRequire(import.meta.url);
const preflightModule = require('../scripts/firestore-migration-preflight.cjs') as {
  PLAN: { project: string; aiDatabase: string };
  assertReadOnlyGcloud: (args: string[]) => void;
};
const { probeDatabase } = require('../scripts/firestore-database-digest.cjs') as {
  probeDatabase: (databaseId: string, options: { projectId: string; client: unknown }) => Promise<{ collectionCount: number }>;
};
const { PLAN } = preflightModule;
const SHA = 'a'.repeat(40);
const SIMULATOR = path.resolve('tests/fixtures/gcpMigrationSimulator.cjs');
const skip = process.platform === 'win32' ? 'le contrôleur exige Bash et jq' : false;

function database(id: string, overrides: Partial<Database> = {}): Database {
  return {
    name: `projects/${PLAN.project}/databases/${id}`,
    locationId: 'eur3',
    databaseEdition: 'STANDARD',
    type: 'FIRESTORE_NATIVE',
    freeTier: false,
    deleteProtectionState: 'DELETE_PROTECTION_ENABLED',
    pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED',
    etag: `etag-${id}`,
    docs: ['users/a', 'users/b'],
    ...overrides
  };
}

function initialState() {
  return {
    head: SHA,
    databases: {
      default: database('default'),
      [PLAN.aiDatabase]: database(PLAN.aiDatabase, {
        locationId: 'us-west1',
        databaseEdition: 'ENTERPRISE',
        freeTier: true,
        deleteProtectionState: 'DELETE_PROTECTION_DISABLED',
        firestoreDataAccessMode: 'DATA_ACCESS_MODE_ENABLED',
        docs: ['old/a']
      })
    } as Record<string, Database>,
    tombstones: [] as Array<Record<string, unknown>>,
    compositeIndexes: [] as unknown[],
    fieldIndexes: [{ name: 'projects/p/databases/d/collectionGroups/__default__/fields/*' }],
    ttls: [] as unknown[],
    triggers: [] as unknown[],
    buckets: [] as Array<Record<string, unknown>>,
    exports: {} as Record<string, string[]>,
    invokerIamDisabled: true,
    allUsers: false,
    unhealthy: false,
    rules: 'canonical',
    missingPermissions: [] as string[],
    faults: [] as Fault[],
    calls: [] as Array<{ line: string; mutation: boolean }>
  };
}
type SimulatedState = ReturnType<typeof initialState>;

// L'import de répétition vise une autre base : seule la restauration de default correspond.
const FINAL_IMPORT = `firestore import gs://${PLAN.project}-fs-default-100-1/default --project ${PLAN.project} --database default `;
const command = `/migrate-firestore-default project=${PLAN.project} sha=${SHA}`;

/** Lance le vrai contrôleur Bash contre l'état simulé. */
async function runController(
  mode: 'preflight-only' | 'migrate' | 'resume',
  state: SimulatedState,
  { resumeState, env = {} }: { resumeState?: MigrationState; env?: Record<string, string> } = {}
) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-migration-'));
  try {
    const bin = path.join(directory, 'bin');
    fs.mkdirSync(bin);
    for (const tool of ['gcloud', 'curl', 'npx', 'git', 'sleep', 'node']) {
      fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec "${process.execPath}" "${SIMULATOR}" ${tool} "$@"\n`, { mode: 0o755 });
    }
    const stateFile = path.join(directory, 'state.json');
    fs.writeFileSync(stateFile, JSON.stringify(state));
    const resumeFile = path.join(directory, 'resume.json');
    if (resumeState) fs.writeFileSync(resumeFile, JSON.stringify(resumeState));
    const runId = mode === 'resume' ? '200' : '100';
    const { code, output } = await new Promise<{ code: number; output: string }>(resolve => {
      execFile('bash', ['scripts/migrate-firestore-default.sh'], {
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: directory,
          RUNNER_TEMP: directory,
          SIMULATOR_STATE: stateFile,
          SEENIT_MIGRATION_MODE: mode,
          SEENIT_MIGRATION_SHA: SHA,
          SEENIT_MIGRATION_CONFIRMATION: resumeState ? `${command} resume=${resumeState.runId}` : command,
          SEENIT_MIGRATION_RESUME_STATE: resumeFile,
          GCP_PROJECT_ID: PLAN.project,
          GITHUB_REPOSITORY: 'julfou7/seenit-app',
          GITHUB_EVENT_NAME: mode === 'preflight-only' ? 'workflow_dispatch' : 'issue_comment',
          GITHUB_RUN_ID: runId,
          GITHUB_RUN_ATTEMPT: '1',
          ...env
        }
      }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, output: stdout + stderr }));
    });
    const readJson = <T>(file: string): T | null => {
      const target = path.join(directory, `seenit-firestore-migration-${runId}-1`, file);
      return fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) as T : null;
    };
    return {
      code,
      output,
      after: JSON.parse(fs.readFileSync(stateFile, 'utf8')) as SimulatedState,
      preflight: readJson<Checkpoint>('preflight.json')!,
      migration: readJson<MigrationState>('migration-state.json')
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const mutations = (state: SimulatedState) => state.calls.filter(call => call.mutation).map(call => call.line);
const isOpen = (state: SimulatedState) => state.rules === 'canonical' && (state.invokerIamDisabled || state.allUsers);

test('#504 le préflight refuse toute commande GCP qui n’est pas une lecture', () => {
  assert.doesNotThrow(() => preflightModule.assertReadOnlyGcloud(['firestore', 'databases', 'list', '--project', 'p']));
  for (const args of [
    ['firestore', 'databases', 'delete', '--database', 'default'],
    ['firestore', 'databases', 'update', '--no-delete-protection'],
    ['storage', 'buckets', 'create', 'gs://x'],
    ['run', 'services', 'update', 'seenit-app'],
    ['services', 'enable', 'eventarc.googleapis.com']
  ]) {
    assert.throws(() => preflightModule.assertReadOnlyGcloud(args), /refusée/);
  }
});

test('#504 la sonde du digest rejoue la requête réelle en lisant au plus un document', async () => {
  const requests: unknown[][] = [];
  const client = {
    listCollectionIds: async () => [['users', 'media']],
    listDocuments: async (...request: unknown[]) => {
      requests.push(request);
      return [[]];
    }
  };
  assert.equal((await probeDatabase('default', { projectId: 'p', client })).collectionCount, 2);
  assert.deepEqual(requests, [[
    { parent: 'projects/p/databases/default/documents', collectionId: 'media', pageSize: 1, showMissing: true },
    { autoPaginate: false }
  ]]);
});

test('SEENIT-DATA-006 preflight-only évalue toutes les préconditions sans aucune mutation', { skip, concurrency: true }, async t => {
  const tombstone = { name: `projects/${PLAN.project}/databases/ancienne`, deleteTime: '2026-09-21T00:00:00Z' };
  const artifact = (docs: string[]) => database('(default)', {
    locationId: 'nam5',
    deleteProtectionState: 'DELETE_PROTECTION_DISABLED',
    docs
  });
  const cases: Array<{ name: string; arrange: (state: SimulatedState) => void; failures: string[] }> = [
    { name: 'topologie à deux bases, contrôle IAM désactivé', arrange: () => {}, failures: [] },
    {
      name: 'tombstones ignorés et public par allUsers',
      arrange: state => {
        state.tombstones.push(tombstone);
        state.invokerIamDisabled = false;
        state.allUsers = true;
      },
      failures: []
    },
    {
      name: 'troisième base (default) vide laissée par un rollback',
      arrange: state => { state.databases['(default)'] = artifact([]); },
      failures: []
    },
    {
      name: 'troisième base (default) contenant des données',
      arrange: state => { state.databases['(default)'] = artifact(['users/x']); },
      failures: ['rollback-artifact-empty']
    },
    {
      name: '(default) à la place de default',
      arrange: state => {
        state.databases['(default)'] = artifact([]);
        delete state.databases.default;
      },
      failures: ['topology', 'default-metadata']
    },
    {
      name: 'métadonnées de bucket camelCase et snake_case',
      arrange: state => {
        state.buckets.push(
          { name: 'a', location: 'EU', uniform_bucket_level_access: true, public_access_prevention: 'inherited' },
          {
            name: 'b',
            location: 'EU',
            iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: 'enforced' }
          }
        );
      },
      failures: []
    },
    {
      name: 'format de bucket inconnu',
      arrange: state => { state.buckets.push({ name: 'a', location: 'EU' }); },
      failures: ['export-buckets']
    },
    {
      name: 'helper de digest refusé par l’API',
      arrange: state => { state.faults.push({ match: '--probe default', times: 1, stderr: 'INVALID_ARGUMENT collectionId' }); },
      failures: ['default-digest-contract']
    },
    {
      name: 'dernier blocage de #23 : service réellement non public',
      arrange: state => { state.invokerIamDisabled = false; },
      failures: ['cloud-run-invocation-mode', 'canonical-health']
    },
    {
      name: 'public par IAM mais endpoint canonique en panne',
      arrange: state => { state.unhealthy = true; },
      failures: ['canonical-health']
    },
    {
      name: 'plusieurs blocages indépendants rapportés ensemble',
      arrange: state => {
        state.compositeIndexes.push({ name: 'index' });
        state.ttls.push({ name: 'ttl' });
        state.triggers.push({ type: 'google.cloud.firestore.document.v1.written' });
        state.missingPermissions = ['storage.buckets.create'];
        state.invokerIamDisabled = false;
        state.faults.push({ match: 'functions list', times: 1, stderr: 'SERVICE_DISABLED pour compte@example.com' });
      },
      failures: [
        'default-indexes', 'default-ttl', 'ai-studio-indexes', 'ai-studio-ttl', 'eventarc-triggers', 'cloud-functions',
        'cloud-run-invocation-mode', 'canonical-health', 'write-permissions'
      ]
    },
    {
      name: 'migration déjà faite',
      arrange: state => {
        delete state.databases[PLAN.aiDatabase];
        state.databases.default.freeTier = true;
      },
      failures: ['topology', 'default-metadata', 'ai-studio-metadata']
    }
  ];
  await Promise.all(cases.map(({ name, arrange, failures }) => t.test(name, async () => {
    const state = initialState();
    arrange(state);
    const { code, output, after, preflight, migration } = await runController('preflight-only', state);
    assert.deepEqual(preflight.failures, failures, output);
    assert.equal(code, failures.length === 0 ? 0 : 1, output);
    assert.equal(preflight.status, failures.length === 0 ? 'PASS' : 'FAIL');
    assert.deepEqual(mutations(after), []);
    assert.equal(migration, null);
    assert.doesNotMatch(JSON.stringify(preflight) + output, /compte@example\.com|jeton-simule|users\/a/);
  })));
});

test('SEENIT-DATA-006 la migration est bloquée par le préflight avant la création du premier bucket', { skip }, async () => {
  const state = initialState();
  state.invokerIamDisabled = false;
  const { code, after, preflight } = await runController('migrate', state);
  assert.equal(code, 1);
  assert.deepEqual(preflight.failures, ['cloud-run-invocation-mode', 'canonical-health']);
  assert.deepEqual(mutations(after), []);

  const unauthorized = await runController('migrate', initialState(), { env: { SEENIT_MIGRATION_CONFIRMATION: 'autre' } });
  assert.deepEqual(unauthorized.preflight.failures, ['owner-command']);
  assert.deepEqual(mutations(unauthorized.after), []);
});

test('SEENIT-DATA-006 la migration enchaîne ses phases et rend un service vérifié', { skip }, async () => {
  const state = initialState();
  state.allUsers = true;
  const { code, output, after, migration } = await runController('migrate', state);
  assert.equal(code, 0, output);
  assert.deepEqual(Object.keys(after.databases), ['default']);
  assert.deepEqual(after.databases.default.docs, ['users/a', 'users/b']);
  assert.equal(after.databases.default.freeTier, true);
  assert.equal(after.databases.default.deleteProtectionState, 'DELETE_PROTECTION_ENABLED');
  assert.ok(after.invokerIamDisabled && after.allUsers, 'les deux modes publics d’origine sont rétablis');
  assert.equal(after.rules, 'canonical');
  assert.equal(migration?.status, 'succeeded');
  assert.deepEqual(
    migration?.completedPhases,
    ['prepare', 'lock', 'export', 'rehearsal', 'cutover', 'restore', 'reopen', 'finalize']
  );
});

test('SEENIT-DATA-006 un échec restaure default, avant comme après engagement des verrous', { skip, concurrency: true }, async t => {
  const cases: Array<{ name: string; fault: Fault; phase: string }> = [
    { name: 'avant les verrous', fault: { match: 'storage buckets create', times: 1 }, phase: 'prepare' },
    { name: 'pendant le verrou', fault: { match: 'firebase.migration-lockdown.json', times: 1 }, phase: 'lock' },
    { name: 'pendant l’export', fault: { match: 'firestore export', times: 1 }, phase: 'export' },
    { name: 'pendant la répétition', fault: { match: 'firestore import', times: 1 }, phase: 'rehearsal' },
    {
      name: 'suppression de default aboutie mais signalée en erreur',
      fault: { match: 'databases delete --project gen-lang-client-0201895414 --database default ', times: 1, apply: 'delete-database' },
      phase: 'cutover'
    },
    { name: 'pendant la restauration', fault: { match: FINAL_IMPORT, times: 1 }, phase: 'restore' }
  ];
  await Promise.all(cases.map(({ name, fault, phase }) => t.test(name, async () => {
    const state = initialState();
    state.faults.push(fault);
    const { code, output, after, migration } = await runController('migrate', state);
    assert.equal(code, 1, output);
    assert.equal(migration?.phase, phase, output);
    assert.equal(migration?.status, 'rolled_back', output);
    assert.deepEqual(after.databases.default.docs, ['users/a', 'users/b']);
    assert.equal(after.databases.default.deleteProtectionState, 'DELETE_PROTECTION_ENABLED');
    assert.ok(isOpen(after), output);
    assert.deepEqual(Object.keys(after.databases).filter(id => id.startsWith('seenit-verify')), []);
  })));
});

test('SEENIT-DATA-006 sans preuve de restauration, la maintenance est conservée puis reprise depuis le checkpoint', { skip }, async () => {
  const state = initialState();
  // La restauration et son secours échouent tous les deux.
  state.faults.push({ match: FINAL_IMPORT, times: 2 });
  const interrupted = await runController('migrate', state);
  assert.equal(interrupted.code, 1);
  assert.equal(interrupted.migration?.status, 'rollback_incomplete', interrupted.output);
  assert.equal(isOpen(interrupted.after), false, 'le trafic ne rouvre jamais sans preuve');
  assert.equal(interrupted.after.rules, 'lockdown');

  const resumed = await runController('resume', { ...interrupted.after, calls: [] }, { resumeState: interrupted.migration! });
  assert.equal(resumed.code, 0, resumed.output);
  assert.deepEqual(resumed.after.databases.default.docs, ['users/a', 'users/b']);
  assert.ok(isOpen(resumed.after));
  assert.equal(resumed.after.calls.some(call => / delete /.test(call.line)), false, 'une reprise ne supprime rien');

  // Service rouvert : réimporter l'export écraserait des écritures plus récentes.
  const replayed = await runController('resume', { ...resumed.after, calls: [] }, { resumeState: interrupted.migration! });
  assert.equal(replayed.code, 1);
  assert.deepEqual(replayed.preflight.failures, ['traffic-still-locked']);
  assert.deepEqual(mutations(replayed.after), []);
});

test('SEENIT-DATA-006 un smoke rouge après réouverture ne réimporte jamais l’export', { skip }, async () => {
  const state = initialState();
  state.faults.push({ match: '--no-invoker-iam-check', times: 1, apply: 'unhealthy' });
  const { code, output, after, migration } = await runController('migrate', state);
  assert.equal(code, 1, output);
  assert.equal(migration?.phase, 'reopen');
  assert.equal(migration?.defaultRestored, true);
  assert.equal(mutations(after).filter(line => /firestore import .* --database default /.test(line)).length, 1);
});
