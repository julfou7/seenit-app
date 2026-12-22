/**
 * #504 : simulateur déterministe des CLI appelées par `scripts/migrate-firestore-default.sh`. Chaque commande
 * lit et modifie un état JSON ; le vrai script Bash et le vrai préflight tournent donc sans GCP ni réseau.
 */
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');

const [tool, ...args] = process.argv.slice(2);
const stateFile = process.env.SIMULATOR_STATE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const line = [tool, ...args].join(' ');

const option = name => {
  const inline = args.find(arg => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const finish = output => {
  save();
  if (output !== undefined) process.stdout.write(typeof output === 'string' ? output : JSON.stringify(output));
  process.exit(0);
};
const fail = message => {
  save();
  process.stderr.write(message);
  process.exit(1);
};
const MUTATION = / (create|delete|update|import|export|deploy|add-iam-policy-binding|remove-iam-policy-binding) /;

function digestReport(docs) {
  return {
    documentCount: docs.length,
    collectionGroupCounts: docs.length ? { users: docs.length } : {},
    digest: crypto.createHash('sha256').update(docs.join('\n')).digest('hex')
  };
}

const isPublic = () => state.invokerIamDisabled || state.allUsers;

function gcloud() {
  const database = state.databases[option('--database')];
  if (/^auth print-access-token/.test(args.join(' '))) return finish('jeton-simule');
  const command = args.join(' ');
  if (command.startsWith('firestore databases list')) {
    return finish([...Object.values(state.databases), ...state.tombstones].map(({ docs, ...metadata }) => metadata));
  }
  if (command.startsWith('firestore databases describe')) {
    if (!database) return fail('NOT_FOUND');
    const { docs, ...metadata } = database;
    return finish(metadata);
  }
  if (command.startsWith('firestore databases delete')) {
    if (!database) return fail('NOT_FOUND');
    if (database.deleteProtectionState === 'DELETE_PROTECTION_ENABLED') return fail('FAILED_PRECONDITION');
    if (database.etag !== option('--etag')) return fail('ABORTED');
    delete state.databases[option('--database')];
    return finish();
  }
  if (command.startsWith('firestore databases create')) {
    const id = option('--database');
    if (database) return fail('ALREADY_EXISTS');
    state.databases[id] = {
      name: `projects/${option('--project')}/databases/${id}`,
      locationId: option('--location'),
      databaseEdition: option('--edition').toUpperCase(),
      type: 'FIRESTORE_NATIVE',
      freeTier: !Object.values(state.databases).some(entry => entry.freeTier),
      deleteProtectionState: `DELETE_PROTECTION_${args.includes('--delete-protection') ? 'ENABLED' : 'DISABLED'}`,
      pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED',
      etag: `etag-${id}-2`,
      docs: []
    };
    return finish();
  }
  if (command.startsWith('firestore databases update')) {
    database.deleteProtectionState = `DELETE_PROTECTION_${args.includes('--delete-protection') ? 'ENABLED' : 'DISABLED'}`;
    return finish();
  }
  if (command.startsWith('firestore export')) {
    state.exports[args[2]] = database.docs;
    return finish();
  }
  if (command.startsWith('firestore import')) {
    if (!state.exports[args[2]]) return fail('NOT_FOUND');
    database.docs = state.exports[args[2]];
    return finish();
  }
  if (command.startsWith('firestore indexes composite list')) return finish(state.compositeIndexes);
  if (command.startsWith('firestore indexes fields list')) return finish(state.fieldIndexes);
  if (command.startsWith('firestore fields ttls list')) return finish(state.ttls);
  if (command.startsWith('eventarc triggers list')) return finish(state.triggers);
  if (command.startsWith('functions list')) return finish([]);
  if (command.startsWith('storage buckets list')) return finish(state.buckets);
  if (command.startsWith('storage buckets describe')) {
    const bucket = state.buckets.find(entry => `gs://${entry.name}` === args[3]);
    return bucket ? finish(bucket) : fail('NOT_FOUND');
  }
  if (command.startsWith('storage buckets create')) {
    state.buckets.push({
      name: args[3].slice('gs://'.length),
      location: option('--location').toUpperCase(),
      uniform_bucket_level_access: true,
      public_access_prevention: 'enforced',
      lifecycle_config: JSON.parse(fs.readFileSync(option('--lifecycle-file'), 'utf8'))
    });
    return finish();
  }
  if (command.startsWith('run services describe')) {
    return finish({
      metadata: { annotations: state.invokerIamDisabled ? { 'run.googleapis.com/invoker-iam-disabled': 'true' } : {} }
    });
  }
  if (command.startsWith('run services get-iam-policy')) {
    return finish({ bindings: state.allUsers ? [{ role: 'roles/run.invoker', members: ['allUsers'] }] : [] });
  }
  if (command.startsWith('run services update')) {
    state.invokerIamDisabled = args.includes('--no-invoker-iam-check');
    return finish();
  }
  if (command.startsWith('run services add-iam-policy-binding')) {
    state.allUsers = true;
    return finish();
  }
  if (command.startsWith('run services remove-iam-policy-binding')) {
    state.allUsers = false;
    return finish();
  }
  return fail(`Commande gcloud non simulée : ${command}`);
}

function curl() {
  if (args.includes('--config')) {
    const requested = JSON.parse(option('--data')).permissions;
    return finish({ permissions: requested.filter(permission => !state.missingPermissions.includes(permission)) });
  }
  const healthy = isPublic() && !state.unhealthy;
  const body = healthy ? JSON.stringify({ status: 'ok', service: 'seenit-backend', identity: 'canonical' }) : 'Forbidden';
  const status = healthy ? '200' : '403';
  if (option('--output')) {
    fs.writeFileSync(option('--output'), body);
    return finish(status);
  }
  return finish(`${body}\n${status}`);
}

function main() {
  const isDigest = tool === 'node' && args[0].endsWith('firestore-database-digest.cjs');
  if (tool === 'node' && !isDigest) {
    const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
    process.exit(result.status ?? 1);
  }
  if (tool === 'sleep') process.exit(0);
  if (tool === 'git') finish(state.head);
  state.calls.push({ line, mutation: (tool === 'gcloud' || tool === 'npx') && MUTATION.test(line) });
  // Panne injectée : `after` laisse l'opération aboutir côté GCP avant de signaler une erreur au client.
  const fault = state.faults.find(entry => entry.times > 0 && line.includes(entry.match));
  if (fault) {
    fault.times -= 1;
    if (fault.apply === 'delete-database') delete state.databases[option('--database')];
    if (fault.apply === 'unhealthy') state.unhealthy = true;
    if (fault.apply !== 'unhealthy') fail(fault.stderr || 'INTERNAL');
  }
  if (isDigest) {
    const database = state.databases[args.at(-1)];
    if (!database) fail('NOT_FOUND');
    finish(args.includes('--probe') ? { collectionCount: 1 } : digestReport(database.docs));
  }
  if (tool === 'npx') {
    state.rules = option('--config') === 'firebase.json' ? 'canonical' : 'lockdown';
    finish();
  }
  if (tool === 'curl') curl();
  gcloud();
}

main();
