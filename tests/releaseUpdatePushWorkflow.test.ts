import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const workflow = readFileSync('.github/workflows/release-update-push.yml', 'utf8');
const releaseWorkflow = readFileSync('.github/workflows/build-apk.yml', 'utf8');
const notifyScript = readFileSync('scripts/notify-release-update.cjs', 'utf8');
const server = readFileSync('server.ts', 'utf8');
const app = readFileSync('src/App.tsx', 'utf8');
const firebase = readFileSync('src/lib/firebase.ts', 'utf8');
const updateStore = readFileSync('src/store/updateStore.ts', 'utf8');
const require = createRequire(import.meta.url);
const {
  EVENT_TYPE,
  buildRepositoryDispatchRequest,
  validateReleaseDispatchInput
} = require('../scripts/dispatch-release-update.cjs') as {
  EVENT_TYPE: string;
  buildRepositoryDispatchRequest: (input: { runId: number; headSha: string }) => any;
  validateReleaseDispatchInput: (input: {
    repository: string;
    runId: number;
    headSha: string;
    token: string;
  }) => void;
};
const { validateSourceRun, waitForSuccessfulSourceRun } = require('../scripts/notify-release-update.cjs') as {
  validateSourceRun: (run: any, expected: { repository: string; headSha: string }) => boolean;
  waitForSuccessfulSourceRun: (options: {
    fetchImpl: (url: string) => Promise<any>;
    sleepImpl: (delay: number) => Promise<void>;
    repositoryName: string;
    sourceRunId: number;
    sourceHeadSha: string;
    token: string;
    pollLimit: number;
    pollDelayMs: number;
  }) => Promise<void>;
};

test('SEENIT-UPDATE-003 déclenche l’alerte seulement après un workflow de release réussi', () => {
  assert.doesNotMatch(workflow, /workflow_run:/);
  assert.match(workflow, /repository_dispatch:/);
  assert.match(workflow, /types: \[seenit_apk_release_published\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /release_run_id:/);
  assert.match(workflow, /release_head_sha:/);
  assert.match(workflow, /Checkout trusted notification workflow revision/);
  assert.doesNotMatch(workflow, /ref:.*release_head_sha/);
  assert.match(releaseWorkflow, /Publish GitHub Release[\s\S]*Queue Android Update Notification/);
  assert.match(releaseWorkflow, /continue-on-error: true/);
  assert.match(releaseWorkflow, /RELEASE_RUN_ID: \$\{\{ github\.run_id \}\}/);
  assert.match(releaseWorkflow, /RELEASE_HEAD_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /RELEASE_WAIT_FOR_COMPLETION: 'true'/);
  assert.match(notifyScript, /const maxAttempts = retryDelaysMs\.length \+ 1/);
  assert.match(notifyScript, /runPollLimit = 30/);
  assert.match(notifyScript, /https:\/\/seenit\.ai\.studio\/api\/releases\/notify/);
  assert.match(server, /app\.post\('\/api\/releases\/notify'/);
  assert.match(server, /processReleaseUpdateNotificationRequest/);

  const headSha = 'a'.repeat(40);
  assert.equal(EVENT_TYPE, 'seenit_apk_release_published');
  assert.deepEqual(buildRepositoryDispatchRequest({ runId: 123, headSha }), {
    event_type: EVENT_TYPE,
    client_payload: { release_run_id: 123, release_head_sha: headSha }
  });
  assert.doesNotThrow(() => validateReleaseDispatchInput({
    repository: 'julfou7/seenit-app', runId: 123, headSha, token: 'token'
  }));
  assert.throws(() => validateReleaseDispatchInput({
    repository: 'fork/seenit-app', runId: 123, headSha, token: 'token'
  }), /non canonique/);

  const canonicalRun = {
    repository: { full_name: 'julfou7/seenit-app' },
    path: '.github/workflows/build-apk.yml',
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: headSha,
    status: 'completed',
    conclusion: 'success'
  };
  assert.equal(validateSourceRun(canonicalRun, {
    repository: 'julfou7/seenit-app', headSha
  }), true);
  assert.throws(() => validateSourceRun({ ...canonicalRun, conclusion: 'failure' }, {
    repository: 'julfou7/seenit-app', headSha
  }), /failure/);
});

test('SEENIT-UPDATE-003 attend de façon bornée la réussite du run source exact', async () => {
  const headSha = 'b'.repeat(40);
  const baseRun = {
    repository: { full_name: 'julfou7/seenit-app' },
    path: '.github/workflows/build-apk.yml',
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: headSha,
    conclusion: null
  };
  const sourceStates = [
    { ...baseRun, status: 'in_progress' },
    { ...baseRun, status: 'completed', conclusion: 'success' }
  ];
  const requestedUrls: string[] = [];
  const delays: number[] = [];

  await waitForSuccessfulSourceRun({
    fetchImpl: async (url: string) => {
      requestedUrls.push(url);
      const payload = sourceStates.shift();
      return { ok: true, json: async () => payload };
    },
    sleepImpl: async (delay: number) => { delays.push(delay); },
    repositoryName: 'julfou7/seenit-app',
    sourceRunId: 456,
    sourceHeadSha: headSha,
    token: 'token',
    pollLimit: 2,
    pollDelayMs: 25
  });

  assert.deepEqual(requestedUrls, [
    'https://api.github.com/repos/julfou7/seenit-app/actions/runs/456',
    'https://api.github.com/repos/julfou7/seenit-app/actions/runs/456'
  ]);
  assert.deepEqual(delays, [25]);
});

test('SEENIT-UPDATE-003 branche le clic Android sur le contrôle de mise à jour existant', () => {
  assert.match(app, /handleAppUpdateAvailablePush/);
  assert.match(app, /isAppUpdateAvailablePush/);
  assert.match(app, /useUpdateStore\.getState\(\)\.checkForUpdates/);
  assert.match(firebase, /queueAppUpdateAvailablePush\(payload\)/);
  assert.match(app, /consumeAppUpdateAvailablePush\(\)/);
});

test('SEENIT-UPDATE-004 conserve le tap pendant le contrôle de démarrage concurrent', () => {
  assert.match(app, /handleTabChange\('watchlist'\)/);
  assert.match(app, /requestUpdateModal\(\)/);
  assert.match(updateStore, /inFlightUpdateCheck/);
  assert.doesNotMatch(updateStore, /if \(isChecking\) return get\(\)\.hasUpdate/);
});

type NotifyResponse = { status: number; ok: boolean; json: () => Promise<Record<string, unknown>> };
const notifyModule = require('../scripts/notify-release-update.cjs') as {
  retryDelaysMs: readonly number[];
  notifyAndroidRelease: (options: {
    post: () => Promise<NotifyResponse>;
    sleepImpl: (ms: number) => Promise<void>;
    log: (message: string) => void;
  }) => Promise<{ status: string; sent: number }>;
  findFailedLatestNotification: (options: {
    request: (path: string) => Promise<unknown>;
  }) => Promise<{ runId: number; headSha: string; commentId: number | null } | null>;
  upsertFinalReleaseSummary: (options: {
    request: (path: string, options?: { method?: string }) => Promise<unknown>;
    body: string;
    sourceRunId: number;
    existingCommentId: number;
  }) => Promise<unknown>;
};

function notifyResponse(status: number, body: Record<string, unknown>): NotifyResponse {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

test('issue #1081 la notification post-release survit à plusieurs minutes de vérification GitHub en échec', async () => {
  const waits: number[] = [];
  let calls = 0;
  const result = await notifyModule.notifyAndroidRelease({
    post: async () => {
      calls += 1;
      return calls <= 4
        ? notifyResponse(502, { error: 'github_verification_failed_404' })
        : notifyResponse(200, { version: '1.4.352', sent: 2, alreadySent: 0, invalid: 0 });
    },
    sleepImpl: async ms => { waits.push(ms); },
    log: () => undefined,
  });
  assert.equal(result.sent, 2);
  assert.equal(calls, 5);
  assert.ok(waits.reduce((total, ms) => total + ms, 0) >= 60_000, 'la fenêtre de retry doit dépasser la minute');
  assert.ok(notifyModule.retryDelaysMs.reduce((total, ms) => total + ms, 0) <= 240_000, 'le job de 10 min doit garder de la marge');
});

test('issue #1081 un refus définitif (4xx) n’est pas retenté', async () => {
  let calls = 0;
  await assert.rejects(notifyModule.notifyAndroidRelease({
    post: async () => { calls += 1; return notifyResponse(403, { error: 'untrusted_workflow_run' }); },
    sleepImpl: async () => undefined,
    log: () => undefined,
  }), /403/);
  assert.equal(calls, 1);
});

test('issue #1081 le passage quotidien rattrape seulement la dernière release dont la notification a échoué', async () => {
  const sha = 'b'.repeat(40);
  const release = { tag_name: 'v1.4.352', target_commitish: sha, published_at: '2026-11-23T17:11:25Z' };
  const summary = (heading: string) => [
    '<!-- seenit-release-summary:45224466085 -->',
    heading,
    '',
    `- SHA main : \`${sha}\``,
  ].join('\n');
  const requestWith = (comments: Array<{ id?: number; body: string }>) => async (path: string) => {
    if (path === '/releases/latest') return release;
    assert.match(path, /^\/issues\/102\/comments\?per_page=100&page=1&since=/);
    return comments;
  };

  const pending = await notifyModule.findFailedLatestNotification({
    request: requestWith([{ body: summary('### ⚠️ Release v1.4.352 publiée — notification en échec') }]),
  });
  assert.deepEqual(pending && { runId: pending.runId, headSha: pending.headSha }, { runId: 45224466085, headSha: sha });

  assert.equal(await notifyModule.findFailedLatestNotification({
    request: requestWith([
      { body: summary('### ⚠️ Release v1.4.352 publiée — notification en échec') },
      { body: summary('### ✅ Release v1.4.352 finalisée') },
    ]),
  }), null, 'un checkpoint plus récent en succès clôt le rattrapage');

  assert.equal(await notifyModule.findFailedLatestNotification({ request: requestWith([]) }), null);

  const filler = Array.from({ length: 100 }, (_, index) => ({ body: `commentaire ancien ${index}` }));
  const paged = await notifyModule.findFailedLatestNotification({
    request: async (path: string) => {
      if (path === '/releases/latest') return release;
      const page = Number(/[?&]page=(\d+)/.exec(path)?.[1]);
      return page === 1 ? filler : page === 2 ? [{ id: 777, body: summary('### ⚠️ Release v1.4.352 publiée — notification en échec') }] : [];
    },
  });
  assert.equal(paged?.runId, 45224466085, 'un checkpoint sur la deuxième page doit être trouvé');
  assert.equal(paged?.commentId, 777);

  const writes: Array<{ path: string; method?: string }> = [];
  await notifyModule.upsertFinalReleaseSummary({
    request: async (path: string, options?: { method?: string }) => { writes.push({ path, method: options?.method }); return {}; },
    body: 'checkpoint',
    sourceRunId: 45224466085,
    existingCommentId: 777,
  });
  assert.deepEqual(writes, [{ path: '/issues/comments/777', method: 'PATCH' }], 'le checkpoint retrouvé est mis à jour, pas dupliqué');
  assert.match(workflow, /Catch up a failed notification of the latest release[\s\S]*if: github\.event_name == 'schedule'[\s\S]*RELEASE_CATCH_UP: 'true'/);
  assert.match(workflow, /Prune old releases and transient artifacts\n(?:\s*#.*\n)?\s*if: \$\{\{ !cancelled\(\) \}\}/,
    'un échec de notification ne doit pas bloquer la purge quotidienne');
});
