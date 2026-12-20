import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  parseActionlintVersion,
  ACTIONLINT_VERSION,
  ALLOWED_WORKFLOWS,
  containsForbiddenGitMutation,
  findWritePermissions,
  validateAgentRemoteWorkflowContract,
  validateWorkflowPolicy
} = require('../scripts/validate-workflow-policy.cjs') as {
  parseActionlintVersion: (output: string) => string | null;
  ACTIONLINT_VERSION: string;
  ALLOWED_WORKFLOWS: Set<string>;
  containsForbiddenGitMutation: (content: string) => boolean;
  findWritePermissions: (content: string) => string[];
  validateAgentRemoteWorkflowContract: (content: string) => string[];
  validateWorkflowPolicy: (workflowDir?: string) => string[];
};

const validRemoteWorkflow = `name: Agent Remote Validate
on:
  push:
    branches:
      - 'agent-staging/**'
permissions:
  contents: read
jobs:
  validate:
    name: Validate exact staging SHA
    if: startsWith(github.ref, 'refs/heads/agent-staging/')
    steps:
      - uses: actions/checkout@v6
        with:
          ref: \${{ github.sha }}
      - run: git merge-base HEAD refs/remotes/origin/main
      - run: echo SEENIT_VALIDATE_BASE_SHA=x
      - run: npm run validate:change -- --preflight
      - run: docker build --file .devcontainer/Dockerfile .
      - run: npm run validate:change -- --postinstall
`;

function createFixture(overrides: Record<string, string> = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-workflows-'));
  for (const file of ALLOWED_WORKFLOWS) {
    const defaultContent = file === 'agent-remote-validate.yml'
      ? validRemoteWorkflow
      : 'name: Test\npermissions:\n  contents: read\njobs: {}\n';
    fs.writeFileSync(
      path.join(directory, file),
      overrides[file] ?? defaultContent,
      'utf8'
    );
  }
  return directory;
}

test('SEENIT-QUALITY-008 verrouille actionlint et accepte uniquement l’allowlist canonique', () => {
  assert.equal(ACTIONLINT_VERSION, '1.7.12');
  const directory = createFixture();
  try {
    assert.equal(validateWorkflowPolicy(directory).length, ALLOWED_WORKFLOWS.size);
    fs.writeFileSync(path.join(directory, 'issue-999-hotfix.yml'), 'name: Hotfix\njobs: {}\n', 'utf8');
    assert.throws(() => validateWorkflowPolicy(directory), /workflow non autorisé/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SEENIT-QUALITY-008 interdit les mutations Git directes dans les workflows sans bloquer merge-base', () => {
  assert.equal(containsForbiddenGitMutation('git merge-base HEAD origin/main'), false);
  assert.equal(containsForbiddenGitMutation('git merge main'), true);
  assert.equal(containsForbiddenGitMutation('git push origin main'), true);

  const directory = createFixture({
    'discover-media-relations.yml': 'name: Test\njobs:\n  bad:\n    steps:\n      - run: git commit -am "hotfix" && git push\n'
  });
  try {
    assert.throws(() => validateWorkflowPolicy(directory), /ne doit pas modifier, committer ou pousser du code/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SEENIT-QUALITY-008 borne toutes les permissions write par workflow', () => {
  assert.deepEqual(findWritePermissions('permissions:\n  contents: write\n  issues: write\n'), ['contents', 'issues']);
  const directory = createFixture({
    'deploy-backend.yml': 'name: Test\npermissions:\n  contents: write\n  id-token: write\njobs: {}\n'
  });
  try {
    assert.throws(() => validateWorkflowPolicy(directory), /permission contents: write non autorisée/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SEENIT-QUALITY-008 autorise uniquement les écritures canoniques nécessaires', () => {
  const directory = createFixture({
    'audit-structured-logs.yml': 'name: Test\npermissions:\n  contents: read\n  id-token: write\n  issues: write\njobs: {}\n',
    'build-apk.yml': 'name: Test\npermissions:\n  contents: write\njobs: {}\n',
    'codex-review-triage.yml': 'name: Test\npermissions:\n  contents: read\n  issues: write\n  pull-requests: read\njobs: {}\n',
    'deploy-backend.yml': 'name: Test\npermissions:\n  contents: read\n  id-token: write\njobs: {}\n',
    'firestore-default-migration.yml': 'name: Test\npermissions:\n  contents: read\n  id-token: write\n  issues: write\njobs: {}\n',
    'release-control.yml': 'name: Test\npermissions:\n  contents: write\n  actions: write\n  issues: write\n  pull-requests: write\njobs: {}\n',
    'release-update-push.yml': 'name: Test\npermissions:\n  contents: read\n  issues: write\njobs: {}\n',
    'runtime-control.yml': 'name: Test\npermissions:\n  contents: read\n  actions: write\n  issues: write\njobs: {}\n'
  });
  try {
    assert.equal(validateWorkflowPolicy(directory).length, ALLOWED_WORKFLOWS.size);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SEENIT-QUALITY-004 verrouille la quarantaine distante sur le SHA exact et le merge-base de main', () => {
  assert.deepEqual(validateAgentRemoteWorkflowContract(validRemoteWorkflow), []);
  assert.match(validRemoteWorkflow, /agent-staging\/\*\*/);
  assert.match(validRemoteWorkflow, /github\.sha/);
  assert.match(validRemoteWorkflow, /merge-base HEAD refs\/remotes\/origin\/main/);

  const unsafe = validRemoteWorkflow
    .replace("      - 'agent-staging/**'", '      - main')
    .replace('git merge-base HEAD refs/remotes/origin/main', 'git rev-parse HEAD^');
  const errors = validateAgentRemoteWorkflowContract(unsafe).join('\n');
  assert.match(errors, /agent-staging/);
  assert.match(errors, /merge-base/);
});

test('SEENIT-QUALITY-008 #869 accepte actionlint 1.7.12 compilé depuis les sources (« v1.7.12 »), refuse toute autre version', () => {
  assert.equal(parseActionlintVersion('1.7.12\ninstalled by downloading from release page\nbuilt with go1.24.2 compiler for linux/amd64'), ACTIONLINT_VERSION);
  assert.equal(parseActionlintVersion('v1.7.12\ninstalled by building from source\nbuilt with go1.22.5 compiler for linux/amd64'), ACTIONLINT_VERSION);
  assert.equal(parseActionlintVersion('v1.7.11'), '1.7.11', 'une autre version reste lue telle quelle, donc refusée');
  assert.equal(parseActionlintVersion('v1.7.120'), '1.7.120');
  assert.equal(parseActionlintVersion('built with go1.24.2'), null, 'la version de Go n’est jamais prise pour celle d’actionlint');
  assert.equal(parseActionlintVersion(''), null);
});

test('SEENIT-QUALITY-014 #511 toute suppression GCS est précédée du préflight testIamPermissions storage.objects.delete', () => {
  const { validateDestructiveStoragePreflight } = require('../scripts/validate-workflow-policy.cjs') as {
    validateDestructiveStoragePreflight: (content: string) => string[];
  };
  const probe = 'curl "https://storage.googleapis.com/storage/v1/b/$B/iam/testPermissions?permissions=storage.objects.list&permissions=storage.objects.delete"';
  assert.deepEqual(validateDestructiveStoragePreflight('run: gcloud storage ls gs://b/'), [], 'lecture seule : rien exigé');
  assert.equal(validateDestructiveStoragePreflight('run: gcloud storage rm --recursive gs://b/p/').length, 1, 'suppression sans préflight refusée');
  assert.equal(validateDestructiveStoragePreflight(`run: gcloud storage rm gs://b/p/\nrun: ${probe}`).length, 1, 'préflight après la suppression refusé');
  assert.equal(validateDestructiveStoragePreflight(`run: ${probe.replace('&permissions=storage.objects.delete', '')}\nrun: gcloud storage rm gs://b/p/`).length, 1, 'sans storage.objects.delete refusé');
  assert.deepEqual(validateDestructiveStoragePreflight(`run: ${probe}\nrun: gcloud storage rm --recursive gs://b/p/`), []);

  // Le vrai contrôleur : préflight avant la suppression, refus explicite, aucune extension de périmètre.
  const cleanup = fs.readFileSync('.github/workflows/cleanup-tv-track-offline.yml', 'utf8');
  assert.deepEqual(validateDestructiveStoragePreflight(cleanup), []);
  assert.ok(cleanup.indexOf('Preflight effective delete permission') < cleanup.indexOf('Delete exact orphan prefix'));
  assert.match(cleanup, /Nettoyage refusé avant toute suppression : permission\(s\) absente\(s\)/);
  assert.match(cleanup, /echo "::add-mask::\$\{token\}"/, 'jeton d’accès masqué dans le journal');
  assert.match(cleanup, /\[\[ "\$target" == 'gs:\/\/ai-studio-bucket-799043440232-us-west1\/services\/tv-track-offline\/' \]\]/);
});

test('#832 un commentaire du dépôt crée au plus un run : seul comment-control.yml écoute issue_comment', () => {
  const directory = createFixture({ 'release-control.yml': 'name: Test\non:\n  issue_comment:\n    types: [created]\npermissions:\n  contents: read\njobs: {}\n' });
  try {
    assert.throws(() => validateWorkflowPolicy(directory), /release-control\.yml : seul comment-control\.yml peut s’abonner à issue_comment/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }

  // Revue Codex #1160 : les formes courtes d’abonnement sont aussi refusées.
  for (const shorthand of ['on: issue_comment\n', 'on: [push, issue_comment]\n', 'on:\n  - push\n  - issue_comment\n']) {
    const shortDir = createFixture({ 'release-control.yml': `name: Test\n${shorthand}permissions:\n  contents: read\njobs: {}\n` });
    try {
      assert.throws(() => validateWorkflowPolicy(shortDir), /seul comment-control\.yml peut s’abonner à issue_comment/, shorthand);
    } finally {
      fs.rmSync(shortDir, { recursive: true, force: true });
    }
  }

  const read = (file: string) => fs.readFileSync(path.join('.github/workflows', file), 'utf8');
  const subscribers = fs.readdirSync('.github/workflows').filter(file => /^\s*issue_comment\s*:/m.test(read(file)));
  assert.deepEqual(subscribers, ['comment-control.yml']);
  const dispatcher = read('comment-control.yml');
  // Chaque contrôleur n’est appelé que pour sa propre issue et sa commande ; il rejoue ses gardes (défense en profondeur).
  for (const [file, issue, command] of [
    ['release-control.yml', 102, "'/prepare-release-apk'"],
    ['runtime-control.yml', 57, "'/deploy-pwa'"],
    ['firestore-default-migration.yml', 23, "'/migrate-firestore-default '"],
    ['cleanup-tv-track-offline.yml', 23, "'/cleanup-tv-track-offline '"]
  ] as const) {
    const job = dispatcher.split(/\n  [a-z_]+:\n/).find(block => block.includes(`uses: ./.github/workflows/${file}`));
    assert.ok(job, `${file} appelé par le dispatcher`);
    assert.match(job, new RegExp(`github\\.event\\.issue\\.number == ${issue}`));
    assert.match(job, /author_association == 'OWNER'/);
    assert.ok(job.includes(command), `${file} : commande ${command}`);
    const controller = read(file);
    assert.match(controller, /^on:\n {2}workflow_call:/m, `${file} n’écoute plus issue_comment directement`);
    assert.match(controller, new RegExp(`github\\.event\\.issue\\.number == ${issue}`), `${file} garde sa propre garde d’issue`);
    assert.ok(controller.includes(command), `${file} garde sa commande exacte`);
  }
  assert.doesNotMatch(dispatcher, /^\s+runs-on:/m, 'le dispatcher n’exécute aucun job lui-même');
});
