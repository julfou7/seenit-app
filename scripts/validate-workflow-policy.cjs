const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const DEFAULT_WORKFLOW_DIR = path.join(root, '.github', 'workflows');
const ACTIONLINT_VERSION = '1.7.12';
const WORKFLOW_WRITE_PERMISSIONS = Object.freeze({
  'agent-remote-validate.yml': new Set([]),
  'audit-gcp-finops.yml': new Set(['id-token', 'issues']),
  'audit-structured-logs.yml': new Set(['id-token', 'issues']),
  'build-apk.yml': new Set(['actions', 'contents']),
  'cleanup-tv-track-offline.yml': new Set(['id-token', 'issues']),
  'codex-review-triage.yml': new Set(['issues']),
  // #832 : unique abonné `issue_comment`, il délègue aux contrôleurs (permissions plafonnées à leurs jobs).
  'comment-control.yml': new Set(['actions', 'contents', 'id-token', 'issues', 'pull-requests']),
  'deploy-backend.yml': new Set(['id-token']),
  'discover-media-relations.yml': new Set([]),
  'firestore-default-migration.yml': new Set(['id-token', 'issues']),
  'release-control.yml': new Set(['actions', 'contents', 'issues', 'pull-requests']),
  'release-update-push.yml': new Set(['actions', 'contents', 'issues']),
  'runtime-control.yml': new Set(['actions', 'issues'])
});
const COMMENT_DISPATCHER = 'comment-control.yml';
const ALLOWED_WORKFLOWS = new Set(Object.keys(WORKFLOW_WRITE_PERMISSIONS));
const CONTENTS_WRITE_WORKFLOWS = new Set(
  Object.entries(WORKFLOW_WRITE_PERMISSIONS).filter(([, permissions]) => permissions.has('contents')).map(([file]) => file)
);
const ACTIONS_WRITE_WORKFLOWS = new Set(
  Object.entries(WORKFLOW_WRITE_PERMISSIONS).filter(([, permissions]) => permissions.has('actions')).map(([file]) => file)
);

function listWorkflowFiles(workflowDir = DEFAULT_WORKFLOW_DIR) {
  return fs.readdirSync(workflowDir)
    .filter(file => /\.ya?ml$/i.test(file))
    .sort();
}

function findWritePermissions(content) {
  const permissions = [];
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z][A-Za-z0-9-]*):\s*write\s*(?:#.*)?$/);
    if (match) permissions.push(match[1]);
  }
  return [...new Set(permissions)].sort();
}

function containsForbiddenGitMutation(content) {
  return /\bgit\s+(?:add|commit|push|rebase|cherry-pick|am)(?=\s|$)/im.test(content)
    || /\bgit\s+merge(?=\s|$)/im.test(content);
}

function validateAgentRemoteWorkflowContract(content) {
  const requirements = [
    [/branches:\s*\n\s*-\s*['"]?agent-staging\/\*\*['"]?/m, 'le trigger doit être borné à agent-staging/**'],
    [/startsWith\(github\.ref,\s*['"]refs\/heads\/agent-staging\/['"]\)/, 'le job doit refuser toute branche hors quarantaine'],
    [/ref:\s*\$\{\{\s*github\.sha\s*\}\}/, 'le checkout doit cibler github.sha explicitement'],
    [/git\s+merge-base\s+HEAD\s+refs\/remotes\/origin\/main/, 'la baseline doit être le merge-base du main courant'],
    [/SEENIT_VALIDATE_BASE_SHA/, 'la baseline calculée doit alimenter validate:change'],
    [/npm run validate:change -- --preflight/, 'le préflight canonique doit être exécuté'],
    [/npm run validate:change -- --postinstall/, 'la validation canonique postinstall doit être exécutée'],
    [/docker build --file \.devcontainer\/Dockerfile \./, 'le devcontainer canonique doit être réellement construit'],
    [/Validate exact staging SHA/, 'le check exact-SHA doit conserver un nom stable']
  ];
  const errors = requirements
    .filter(([pattern]) => !pattern.test(content))
    .map(([, message]) => `agent-remote-validate.yml : ${message}.`);

  if (/pull_request\s*:/m.test(content)) {
    errors.push('agent-remote-validate.yml : la quarantaine ne doit pas devenir un workflow de PR général.');
  }
  if (/branches:\s*\[[^\]]*(?:main|master)/m.test(content)) {
    errors.push('agent-remote-validate.yml : le workflow distant ne doit jamais cibler main/master.');
  }
  return errors;
}

/**
 * #511 : un workflow qui supprime des objets GCS prouve d'abord, sans rien modifier, que son identité
 * possède `storage.objects.delete` (API testIamPermissions). Sinon il échoue avant la première suppression
 * au lieu de tenter chaque objet puis de laisser une preuve post-opération incomplète.
 */
function validateDestructiveStoragePreflight(content) {
  const deletion = content.search(/\bgcloud\s+storage\s+rm\b|\bgsutil\s+(?:-m\s+)?rm\b/);
  if (deletion === -1) return [];
  const preflight = content.search(/\/iam\/testPermissions\?[^\n]*permissions=storage\.objects\.delete/);
  if (preflight === -1 || preflight > deletion) {
    return ['une suppression GCS doit être précédée du préflight testIamPermissions incluant storage.objects.delete'];
  }
  return [];
}

// Revue Codex #1160 : clé `issue_comment:`, raccourci `on: issue_comment`, liste `on: [push, issue_comment]` ou `- issue_comment`.
function subscribesToIssueComment(content) {
  return /^\s*issue_comment\s*:/m.test(content)
    || /^["']?on["']?\s*:\s*["']?issue_comment["']?\s*(?:#.*)?$/m.test(content)
    || /^["']?on["']?\s*:\s*\[[^\]]*\bissue_comment\b/m.test(content)
    || /^\s*-\s*["']?issue_comment["']?\s*(?:#.*)?$/m.test(content);
}

function validateWorkflowPolicy(workflowDir = DEFAULT_WORKFLOW_DIR) {
  const files = listWorkflowFiles(workflowDir);
  const errors = [];

  for (const file of files) {
    const allowedWrites = WORKFLOW_WRITE_PERMISSIONS[file];
    if (!allowedWrites) {
      errors.push(`${file} : workflow non autorisé par l’allowlist canonique.`);
      continue;
    }

    const content = fs.readFileSync(path.join(workflowDir, file), 'utf8');
    if (containsForbiddenGitMutation(content)) {
      errors.push(`${file} : une CI ne doit pas modifier, committer ou pousser du code directement.`);
    }
    if (/stefanzweifel\/git-auto-commit-action@|peter-evans\/create-pull-request@/i.test(content)) {
      errors.push(`${file} : action de mutation Git automatique interdite.`);
    }
    for (const permission of findWritePermissions(content)) {
      if (!allowedWrites.has(permission)) {
        errors.push(`${file} : permission ${permission}: write non autorisée par le contrat canonique.`);
      }
    }
    // #832 : un seul run par commentaire du dépôt ; les contrôleurs sont appelés par `comment-control.yml`.
    if (file !== COMMENT_DISPATCHER && subscribesToIssueComment(content)) {
      errors.push(`${file} : seul ${COMMENT_DISPATCHER} peut s’abonner à issue_comment (appeler ce contrôleur via workflow_call).`);
    }
    if (file === 'agent-remote-validate.yml') {
      errors.push(...validateAgentRemoteWorkflowContract(content));
    }
    errors.push(...validateDestructiveStoragePreflight(content).map(message => `${file} : ${message}.`));
  }

  for (const expected of ALLOWED_WORKFLOWS) {
    if (!files.includes(expected)) {
      errors.push(`${expected} : workflow canonique absent.`);
    }
  }

  if (errors.length) {
    const error = new Error(`Politique workflows invalide :\n- ${errors.join('\n- ')}`);
    error.validationErrors = errors;
    throw error;
  }
  return files;
}

/**
 * #869 : le binaire de release affiche `1.7.12`, celui compilé par `go install …@v1.7.12` affiche `v1.7.12`.
 * Les deux sont la même version épinglée ; toute autre version reste refusée.
 */
function parseActionlintVersion(output) {
  const match = String(output || '').match(/(?:^|[^\w.])v?(\d+\.\d+\.\d+)(?![\w.])/);
  return match ? match[1] : null;
}

function resolveActionlint(command = process.env.SEENIT_ACTIONLINT || 'actionlint') {
  let output;
  try {
    output = execFileSync(command, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    throw new Error(`actionlint v${ACTIONLINT_VERSION} est requis avant push. Installer cette version exacte puis relancer npm run validate:change. (${error.message})`);
  }
  if (parseActionlintVersion(output) !== ACTIONLINT_VERSION) {
    throw new Error(`Version actionlint invalide : ${output || 'inconnue'} ; v${ACTIONLINT_VERSION} attendue.`);
  }
  return command;
}

function validateWorkflowSyntax(workflowDir = DEFAULT_WORKFLOW_DIR) {
  const command = resolveActionlint();
  const files = listWorkflowFiles(workflowDir).map(file => path.join(workflowDir, file));
  execFileSync(command, ['-shellcheck=', '-pyflakes=', ...files], { cwd: root, stdio: 'inherit' });
  return files;
}

function main() {
  try {
    const files = validateWorkflowPolicy();
    validateWorkflowSyntax();
    console.log(`[Workflow Policy] ✅ ${files.length} workflows canoniques validés avec actionlint v${ACTIONLINT_VERSION}.`);
  } catch (error) {
    console.error(`[Workflow Policy] ❌ ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  subscribesToIssueComment,
  ACTIONLINT_VERSION,
  ACTIONS_WRITE_WORKFLOWS,
  ALLOWED_WORKFLOWS,
  CONTENTS_WRITE_WORKFLOWS,
  WORKFLOW_WRITE_PERMISSIONS,
  containsForbiddenGitMutation,
  findWritePermissions,
  validateDestructiveStoragePreflight,
  listWorkflowFiles,
  parseActionlintVersion,
  resolveActionlint,
  validateAgentRemoteWorkflowContract,
  validateWorkflowPolicy,
  validateWorkflowSyntax
};

if (require.main === module) main();
