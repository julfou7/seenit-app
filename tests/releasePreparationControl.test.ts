import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACTIONS_PR_POLICY_MESSAGE,
  PREPARE_COMMAND,
  VALIDATION_WORKFLOW,
  buildCandidateBranchName,
  dispatchCandidateValidation,
  evaluateRemoteCandidate,
  findNewCandidateValidationRun,
  isActionsPrCreationPolicyError,
  resolvePreparationTarget,
  sameReleaseFiles,
  validatePrepareControlEvent
} from '../scripts/prepare-release-control.cjs';
import { RELEASE_VERSION_FILES } from '../scripts/prepare-release.cjs';
import { CLAUDE_CODE_FOOTER, parseReleaseControlCommand } from '../scripts/release-control.cjs';
import { buildFinalReleaseSummary } from '../scripts/notify-release-update.cjs';

const workflow = readFileSync(new URL('../.github/workflows/release-control.yml', import.meta.url), 'utf8');
const notificationWorkflow = readFileSync(new URL('../.github/workflows/release-update-push.yml', import.meta.url), 'utf8');
const agents = readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8');
const bootstrapAgents = readFileSync(new URL('../.agents/AGENTS.md', import.meta.url), 'utf8');
const releaseControlSpec = readFileSync(new URL('../docs/specifications/release-control.md', import.meta.url), 'utf8');

function event(body = PREPARE_COMMAND) {
  return {
    repository: { full_name: 'julfou7/seenit-app', default_branch: 'main', owner: { login: 'julfou7' } },
    issue: { number: 102 },
    comment: { body, author_association: 'OWNER', user: { login: 'julfou7' }, created_at: '2026-09-08T10:00:00Z' }
  };
}

test('SEENIT-RELEASE-005 autorise uniquement /prepare-release-apk sur #102 par OWNER', () => {
  assert.equal(validatePrepareControlEvent(event()).command, PREPARE_COMMAND);
  assert.throws(() => validatePrepareControlEvent(event('/prepare-release-apk ')), /Commande refusée/);
  const wrongIssue = event();
  wrongIssue.issue.number = 103;
  assert.throws(() => validatePrepareControlEvent(wrongIssue), /issue de contrôle #102/);
  const wrongActor = event();
  wrongActor.comment.user.login = 'other';
  assert.throws(() => validatePrepareControlEvent(wrongActor), /Auteur non autorisé/);
});

test('SEENIT-RELEASE-005 calcule la candidate depuis la dernière release sans consommer un numéro déjà préparé', () => {
  assert.deepEqual(resolvePreparationTarget({ mainVersion: '1.4.122', latestReleaseTag: 'v1.4.122' }), {
    action: 'prepare', latestVersion: '1.4.122', targetVersion: '1.4.123'
  });
  assert.deepEqual(resolvePreparationTarget({ mainVersion: '1.4.123', latestReleaseTag: 'v1.4.122' }), {
    action: 'ready_to_release', latestVersion: '1.4.122', targetVersion: '1.4.123'
  });
  assert.throws(
    () => resolvePreparationTarget({ mainVersion: '1.4.125', latestReleaseTag: 'v1.4.122' }),
    /État de version inattendu/
  );
  assert.equal(buildCandidateBranchName('1.4.123'), 'release/v1.4.123');
});

test('SEENIT-RELEASE-005 ne réutilise qu’une candidate exactement à +1 commit et 8 surfaces', () => {
  const files = RELEASE_VERSION_FILES.map(filename => ({ filename }));
  assert.equal(sameReleaseFiles(files), true);
  assert.deepEqual(evaluateRemoteCandidate({
    mainSha: 'a'.repeat(40),
    branchSha: 'b'.repeat(40),
    branchVersion: '1.4.123',
    compare: {
      targetVersion: '1.4.123',
      merge_base_commit: { sha: 'a'.repeat(40) },
      ahead_by: 1,
      behind_by: 0,
      files
    }
  }), { reusable: true });

  assert.equal(evaluateRemoteCandidate({
    mainSha: 'a'.repeat(40),
    branchSha: 'b'.repeat(40),
    branchVersion: '1.4.123',
    compare: {
      targetVersion: '1.4.123',
      merge_base_commit: { sha: 'a'.repeat(40) },
      ahead_by: 2,
      behind_by: 0,
      files
    }
  }).reusable, false);

  assert.equal(sameReleaseFiles([...files, { filename: 'src/App.tsx' }]), false);
});

test('SEENIT-RELEASE-005 traite uniquement le 403 policy GitHub Actions comme handoff PR connector-only', () => {
  const policyError = new Error(
    `GitHub API POST /pulls -> 403: {"message":"${ACTIONS_PR_POLICY_MESSAGE}","status":"403"}`
  );
  assert.equal(isActionsPrCreationPolicyError(policyError), true);
  assert.equal(
    isActionsPrCreationPolicyError(new Error('GitHub API POST /pulls -> 403: {"message":"Resource not accessible by integration"}')),
    false
  );
  assert.equal(
    isActionsPrCreationPolicyError(new Error(`GitHub API POST /issues -> 403: {"message":"${ACTIONS_PR_POLICY_MESSAGE}"}`)),
    false
  );
  assert.equal(isActionsPrCreationPolicyError(new Error('GitHub API POST /pulls -> 500: server error')), false);
});

test('SEENIT-RELEASE-005 identifie uniquement le nouveau workflow_dispatch du SHA candidat', () => {
  const sha = 'b'.repeat(40);
  const runs = [
    { id: 1, event: 'workflow_dispatch', head_sha: sha },
    { id: 2, event: 'pull_request', head_sha: sha },
    { id: 3, event: 'workflow_dispatch', head_sha: 'c'.repeat(40) },
    { id: 4, event: 'workflow_dispatch', head_sha: sha }
  ];
  assert.equal(findNewCandidateValidationRun(runs, sha, [1])?.id, 4);
  assert.equal(findNewCandidateValidationRun(runs, sha, [1, 4]), null);
});

test('SEENIT-RELEASE-005 déclenche explicitement la validation canonique de la branche candidate', async () => {
  const sha = 'b'.repeat(40);
  const calls = [];
  let polls = 0;
  const request = async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith('/dispatches')) return null;
    polls += 1;
    return { workflow_runs: polls === 1 ? [] : [{ id: 42, event: 'workflow_dispatch', head_sha: sha, html_url: 'https://example.test/run/42' }] };
  };
  const run = await dispatchCandidateValidation({
    request,
    branchName: 'release/v1.4.157',
    branchSha: sha,
    previousRunIds: [],
    pollLimit: 2,
    sleep: async () => {}
  });
  assert.equal(run?.id, 42);
  assert.equal(VALIDATION_WORKFLOW, 'build-apk.yml');
  assert.deepEqual(calls[0], {
    path: '/actions/workflows/build-apk.yml/dispatches',
    options: {
      method: 'POST',
      body: { ref: 'release/v1.4.157', inputs: { release_apk: false, android12_smoke: false } }
    }
  });
});

test('workflow de contrôle sépare les permissions préparation et publication', () => {
  assert.match(workflow, /github\.event\.comment\.body == '\/prepare-release-apk'/);
  assert.match(workflow, /prepare_candidate:[\s\S]*?actions: write[\s\S]*?contents: write[\s\S]*?pull-requests: write/);
  assert.match(workflow, /release_control:[\s\S]*?actions: write[\s\S]*?contents: read/);
  assert.doesNotMatch(workflow.match(/release_control:[\s\S]*$/)?.[0] || '', /pull-requests: write/);
});

test('les consignes interdisent le fallback manuel tant que #102 sait préparer la candidate', () => {
  for (const source of [agents, bootstrapAgents, releaseControlSpec]) {
    assert.match(source, /\/prepare-release-apk/);
  }
  assert.match(agents, /ne justifie plus la reproduction manuelle des huit fichiers/);
  assert.match(bootstrapAgents, /n'est jamais un motif pour reproduire manuellement les huit fichiers/);
  assert.match(releaseControlSpec, /n’est pas un blocage/);
  assert.match(releaseControlSpec, /handoff connector-only/);
  assert.match(releaseControlSpec, /validation canonique explicite/);
  assert.match(releaseControlSpec, /seenit-release-summary:<runId>/);
});

test('notification post-release peut écrire le checkpoint final sur #102', () => {
  assert.match(notificationWorkflow, /issues: write/);
  const body = buildFinalReleaseSummary({
    release: {
      tag_name: 'v1.4.123',
      assets: [{
        name: 'SeenIt-v1.4.123.apk',
        browser_download_url: 'https://example.test/SeenIt-v1.4.123.apk',
        digest: `sha256:${'c'.repeat(64)}`
      }]
    },
    sourceRunId: 12345,
    sourceHeadSha: 'd'.repeat(40),
    notification: { status: 'sent', sent: 1, alreadySent: 0, invalid: 0 }
  });
  assert.match(body, /seenit-release-summary:12345/);
  assert.match(body, /Release v1\.4\.123 finalisée/);
  assert.match(body, /Smoke Android 36 : ✅/);
  assert.match(body, new RegExp('c'.repeat(64)));
  assert.match(body, /Notification Android : ✅ 1 envoyée/);
});

test('checkpoint final reste publié quand la notification échoue', () => {
  const body = buildFinalReleaseSummary({
    release: { tag_name: 'v1.4.123', assets: [] },
    sourceRunId: 12345,
    sourceHeadSha: 'd'.repeat(40),
    notification: null,
    notificationError: new Error('Backend indisponible')
  });
  assert.match(body, /notification en échec/);
  assert.match(body, /Notification Android : ❌ Backend indisponible/);
});

test('SEENIT-RELEASE-005 #798 une commande #102 publiée depuis Claude Code (pied de page connu) est acceptée, tout autre suffixe refusé', () => {
  // Pied de page réellement reçu sur #102 le 01/12/2026 (commentaire 7302847001, app GitHub claude).
  assert.equal(CLAUDE_CODE_FOOTER, '\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_');
  assert.equal(validatePrepareControlEvent(event(`/prepare-release-apk${CLAUDE_CODE_FOOTER}`)).command, PREPARE_COMMAND);
  for (const refused of [`/prepare-release-apk ${CLAUDE_CODE_FOOTER}`, `/prepare-release-apk${CLAUDE_CODE_FOOTER}${CLAUDE_CODE_FOOTER}`, `/prepare-release-apk${CLAUDE_CODE_FOOTER}\n`, '/prepare-release-apk\n\n---\n_Generated by autre chose_']) {
    assert.throws(() => validatePrepareControlEvent(event(refused)), /Commande refusée/, JSON.stringify(refused));
  }
  for (const command of ['/release-terrain', '/release-apk', '/release-apk android12_smoke=true']) {
    assert.equal(parseReleaseControlCommand(`${command}${CLAUDE_CODE_FOOTER}`)?.command, command);
    assert.equal(parseReleaseControlCommand(`${command} ${CLAUDE_CODE_FOOTER}`), null);
  }
  // Les gardes du workflow acceptent la même forme, et seulement elle, pour chaque commande.
  const footer = `format('{CMD}{0}', fromJSON('"\\n\\n---\\n_Generated by [Claude Code](https://claude.ai/code)_"'))`;
  for (const command of ['/prepare-release-apk', '/release-terrain', '/release-apk', '/release-apk android12_smoke=true']) {
    assert.ok(workflow.includes(`github.event.comment.body == '${command}'`), command);
    assert.ok(workflow.includes(`github.event.comment.body == ${footer.replace('{CMD}', command)}`), `${command} + pied de page`);
  }
  assert.equal((workflow.match(/Generated by \[Claude Code\]/g) || []).length, 4, 'aucune autre forme tolérée');
  const dispatcher = readFileSync(new URL('../.github/workflows/comment-control.yml', import.meta.url), 'utf8');
  assert.match(dispatcher, /startsWith\(github\.event\.comment\.body, '\/prepare-release-apk'\)/);
  assert.match(dispatcher, /startsWith\(github\.event\.comment\.body, '\/release-'\)/);
});
