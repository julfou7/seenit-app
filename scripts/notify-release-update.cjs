const endpoint = (process.env.RELEASE_NOTIFICATION_ENDPOINT || 'https://seenit.cloud.run/api/releases/notify').trim();
const repository = (process.env.RELEASE_REPOSITORY || '').trim();
const runId = Number(process.env.RELEASE_RUN_ID || '');
const headSha = (process.env.RELEASE_HEAD_SHA || '').trim();
const fastTerrain = String(process.env.RELEASE_FAST_TERRAIN || '').trim().toLowerCase() === 'true';
/**
 * #1081 : la vérification GitHub du backend peut échouer quelques instants juste après la publication
 * (502 `github_verification_failed` le 16/11 et le 23/11). Trois essais en 15 s ne couvraient pas ce
 * passage et la release restait non notifiée. Les essais s'étalent donc sur un peu plus de trois minutes,
 * et le passage quotidien rattrape une release dont la notification a échoué (voir `catchUpFailedNotification`).
 */
const retryDelaysMs = Object.freeze([5_000, 15_000, 30_000, 60_000, 90_000]);
const maxAttempts = retryDelaysMs.length + 1;
const FAILED_NOTIFICATION_HEADING = 'notification en échec';
const MAX_CHECKPOINT_PAGES = 10;
const runPollLimit = 30;
const runPollDelayMs = 2_000;
const CONTROL_ISSUE = 102;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function validateInputs() {
  if (endpoint !== 'https://seenit.cloud.run/api/releases/notify') {
    throw new Error('Endpoint de notification de release non canonique');
  }
  if (repository !== 'julfou7/seenit-app') {
    throw new Error('Dépôt de release non canonique');
  }
  if (!Number.isSafeInteger(runId) || runId <= 0 || !/^[0-9a-f]{40}$/i.test(headSha)) {
    throw new Error('Identité du run de release invalide');
  }
}

function validateSourceRun(run, expected = { repository, headSha }) {
  if (
    run?.repository?.full_name !== expected.repository ||
    run?.path !== '.github/workflows/build-apk.yml' ||
    run?.event !== 'workflow_dispatch' ||
    run?.head_branch !== 'main' ||
    run?.head_sha !== expected.headSha
  ) {
    throw new Error('Le run source ne correspond pas à une release SeenIt canonique');
  }
  if (run.status === 'completed' && run.conclusion !== 'success') {
    throw new Error(`Le run source est terminé avec le statut ${String(run.conclusion || 'inconnu')}`);
  }
  return run.status === 'completed' && run.conclusion === 'success';
}

async function waitForSuccessfulSourceRun({
  fetchImpl = fetch,
  sleepImpl = sleep,
  repositoryName = repository,
  sourceRunId = runId,
  sourceHeadSha = headSha,
  token = String(process.env.GITHUB_TOKEN || '').trim(),
  pollLimit = runPollLimit,
  pollDelayMs = runPollDelayMs
} = {}) {
  if (!token) throw new Error('GITHUB_TOKEN absent pour vérifier le run source');

  for (let attempt = 0; attempt < pollLimit; attempt += 1) {
    const response = await fetchImpl(`https://api.github.com/repos/${repositoryName}/actions/runs/${sourceRunId}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'SeenIt-Release-Workflow'
      }
    });
    if (!response.ok) throw new Error(`Vérification du run source refusée (${response.status})`);
    if (validateSourceRun(await response.json(), { repository: repositoryName, headSha: sourceHeadSha })) return;
    if (attempt + 1 < pollLimit) await sleepImpl(pollDelayMs);
  }

  throw new Error('Le run source n’est pas terminé dans la fenêtre bornée de 60 s');
}

async function githubRequest(path, {
  fetchImpl = fetch,
  token = String(process.env.GITHUB_TOKEN || '').trim(),
  method = 'GET',
  body,
  repositoryName = repository
} = {}) {
  if (!token) throw new Error('GITHUB_TOKEN absent pour le checkpoint de release');
  const response = await fetchImpl(`https://api.github.com/repos/${repositoryName}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'SeenIt-Release-Workflow'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`GitHub API ${method} ${path} -> ${response.status}: ${detail}`);
  }
  if (response.status === 204) return null;
  return response.json();
}

async function findOfficialReleaseForHead({ request = githubRequest, sourceHeadSha = headSha } = {}) {
  const releases = await request('/releases?per_page=30');
  const release = (Array.isArray(releases) ? releases : []).find(item => item?.target_commitish === sourceHeadSha);
  if (!release) throw new Error(`Release officielle introuvable pour le SHA ${sourceHeadSha}`);
  return release;
}

function getReleaseAssetEvidence(release) {
  const version = String(release?.tag_name || '').replace(/^v/, '');
  const apkName = version ? `SeenIt-v${version}.apk` : '';
  const apk = (release?.assets || []).find(asset => asset?.name === apkName) || null;
  return {
    version,
    apkName: apk?.name || apkName || null,
    apkUrl: apk?.browser_download_url || null,
    digest: apk?.digest || null
  };
}

function sanitizeFailure(error) {
  const message = error instanceof Error ? error.message : String(error || 'échec inconnu');
  return message.replace(/Bearer\s+\S+/gi, 'Bearer ***').replace(/\s+/g, ' ').slice(0, 240);
}

function buildFinalReleaseSummary({
  release,
  sourceRunId,
  sourceHeadSha,
  notification,
  notificationError = null,
  fastTerrain: isFastTerrain = false
}) {
  const evidence = getReleaseAssetEvidence(release);
  const marker = `<!-- seenit-release-summary:${sourceRunId} -->`;
  const notificationLine = notificationError
    ? `- Notification Android : ❌ ${sanitizeFailure(notificationError)}`
    : notification?.status === 'none'
      ? '- Notification Android : ⚠️ aucune alerte envoyée (backend sans release correspondante).'
      : `- Notification Android : ✅ ${Number(notification?.sent || 0)} envoyée(s), ${Number(notification?.alreadySent || 0)} déjà traitée(s), ${Number(notification?.invalid || 0)} token(s) invalide(s).`;
  const heading = notificationError
    ? `### ⚠️ Release v${evidence.version || '?'} publiée — notification en échec`
    : `### ✅ Release v${evidence.version || '?'} finalisée`;

  return [
    marker,
    heading,
    '',
    `- SHA main : \`${sourceHeadSha}\``,
    `- Run release : https://github.com/${repository || 'julfou7/seenit-app'}/actions/runs/${sourceRunId}`,
    `- Mode : ${isFastTerrain ? '⚡ terrain rapide' : 'release complète'}`,
    isFastTerrain ? '- Smoke Android 36 : ⏭️ non bloquant — sauté pour le terrain rapide' : '- Smoke Android 36 : ✅',
    evidence.apkUrl ? `- APK : ${evidence.apkUrl}` : `- APK : ${evidence.apkName || 'introuvable'}`,
    evidence.digest ? `- SHA-256 APK : \`${String(evidence.digest).replace(/^sha256:/, '')}\`` : '- SHA-256 APK : ⚠️ indisponible',
    notificationLine
  ].join('\n');
}

async function upsertFinalReleaseSummary({ request = githubRequest, body, sourceRunId = runId, existingCommentId = null } = {}) {
  // #1081 : le rattrapage connaît déjà le checkpoint (parfois au-delà de la première page de #102) ; il le
  // met à jour en place au lieu d'en créer un doublon à chaque passage quotidien.
  if (existingCommentId) {
    return request(`/issues/comments/${existingCommentId}`, { method: 'PATCH', body: { body } });
  }
  const marker = `<!-- seenit-release-summary:${sourceRunId} -->`;
  const comments = await request(`/issues/${CONTROL_ISSUE}/comments?per_page=100`);
  const existing = (Array.isArray(comments) ? comments : []).find(comment => String(comment?.body || '').includes(marker));
  if (existing?.id) {
    return request(`/issues/comments/${existing.id}`, { method: 'PATCH', body: { body } });
  }
  return request(`/issues/${CONTROL_ISSUE}/comments`, { method: 'POST', body: { body } });
}

async function postAttempt({ sourceRunId = runId, sourceHeadSha = headSha } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    return await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'SeenIt-Release-Workflow'
      },
      body: JSON.stringify({ repository, runId: sourceRunId, headSha: sourceHeadSha }),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function notifyAndroidRelease({
  post = postAttempt,
  sleepImpl = sleep,
  delaysMs = retryDelaysMs,
  log = message => console.log(message)
} = {}) {
  const attempts = delaysMs.length + 1;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await post();
      if (response.status === 204) {
        log('Aucune release APK officielle ne correspond à ce run ; aucune alerte envoyée.');
        return { status: 'none', sent: 0, alreadySent: 0, invalid: 0 };
      }

      let body = {};
      try { body = await response.json(); } catch { body = {}; }

      if (response.ok) {
        const result = {
          status: 'sent',
          version: String(body.version || ''),
          sent: Number(body.sent || 0),
          alreadySent: Number(body.alreadySent || 0),
          invalid: Number(body.invalid || 0)
        };
        log(
          `Alerte APK v${result.version || '?'}: ${result.sent} envoyée(s), ` +
          `${result.alreadySent} déjà traitée(s), ${result.invalid} token(s) invalide(s).`
        );
        return result;
      }

      const retryable = response.status === 429 || response.status >= 500;
      lastError = new Error(`Backend de notification refusé (${response.status}, ${String(body.error || 'unknown')})`);
      if (!retryable) {
        lastError.permanent = true;
        throw lastError;
      }
    } catch (error) {
      lastError = error;
      if (error?.permanent || attempt === attempts) throw error;
    }
    await sleepImpl(delaysMs[attempt - 1]);
  }
  throw lastError || new Error('Échec de notification Android');
}

/**
 * #1081 : rattrapage quotidien. Si le checkpoint #102 de la dernière release officielle dit que sa
 * notification a échoué, la notification est rejouée pour ce run. Le backend reste seul juge (il ne
 * notifie que `releases/latest`, avec la preuve du run) et ne renvoie rien aux installations déjà
 * prévenues : rejouer est donc sans risque de doublon.
 */
async function findFailedLatestNotification({ request = githubRequest } = {}) {
  const release = await request('/releases/latest');
  const releaseSha = String(release?.target_commitish || '');
  if (!/^[0-9a-f]{40}$/i.test(releaseSha) || !release?.published_at) return null;
  // `since` filtre sur la date de mise à jour : d'anciens commentaires édités peuvent remplir plusieurs pages,
  // donc toutes les pages (bornées) sont lues avant de conclure qu'aucun checkpoint n'est en échec.
  const comments = [];
  for (let page = 1; page <= MAX_CHECKPOINT_PAGES; page += 1) {
    const batch = await request(
      `/issues/${CONTROL_ISSUE}/comments?per_page=100&page=${page}&since=${encodeURIComponent(release.published_at)}`
    );
    const items = Array.isArray(batch) ? batch : [];
    comments.push(...items);
    if (items.length < 100) break;
  }
  for (const comment of comments.slice().reverse()) {
    const body = String(comment?.body || '');
    const marker = /<!-- seenit-release-summary:(\d+) -->/.exec(body);
    if (!marker || !body.includes(`SHA main : \`${releaseSha}\``)) continue;
    if (!body.includes(FAILED_NOTIFICATION_HEADING)) return null;
    return {
      release,
      runId: Number(marker[1]),
      headSha: releaseSha,
      fastTerrain: body.includes('terrain rapide'),
      commentId: comment?.id ?? null
    };
  }
  return null;
}

async function notifyAndCheckpoint({ release, sourceRunId, sourceHeadSha, isFastTerrain, checkpointCommentId = null }) {
  let notification = null;
  let notificationError = null;
  try {
    notification = await notifyAndroidRelease({ post: () => postAttempt({ sourceRunId, sourceHeadSha }) });
  } catch (error) {
    notificationError = error;
  }
  const summary = buildFinalReleaseSummary({
    release,
    sourceRunId,
    sourceHeadSha,
    notification,
    notificationError,
    fastTerrain: isFastTerrain
  });
  await upsertFinalReleaseSummary({ body: summary, sourceRunId, existingCommentId: checkpointCommentId });
  if (notificationError) throw notificationError;
}

async function catchUpFailedNotification() {
  if (repository !== 'julfou7/seenit-app') throw new Error('Dépôt de release non canonique');
  const pending = await findFailedLatestNotification();
  if (!pending) {
    console.log('Rattrapage : la dernière release n’a pas de notification en échec.');
    return;
  }
  console.log(`Rattrapage : nouvelle notification de v${String(pending.release.tag_name || '?').replace(/^v/, '')}.`);
  await notifyAndCheckpoint({
    release: pending.release,
    sourceRunId: pending.runId,
    sourceHeadSha: pending.headSha,
    isFastTerrain: pending.fastTerrain,
    checkpointCommentId: pending.commentId
  });
}

async function main() {
  if (process.env.RELEASE_CATCH_UP === 'true') {
    await catchUpFailedNotification();
    return;
  }
  validateInputs();
  if (process.env.RELEASE_WAIT_FOR_COMPLETION === 'true') await waitForSuccessfulSourceRun();

  const release = await findOfficialReleaseForHead();
  await notifyAndCheckpoint({ release, sourceRunId: runId, sourceHeadSha: headSha, isFastTerrain: fastTerrain });
}

module.exports = {
  CONTROL_ISSUE,
  buildFinalReleaseSummary,
  findFailedLatestNotification,
  findOfficialReleaseForHead,
  getReleaseAssetEvidence,
  maxAttempts,
  notifyAndroidRelease,
  retryDelaysMs,
  runPollDelayMs,
  runPollLimit,
  sanitizeFailure,
  upsertFinalReleaseSummary,
  validateSourceRun,
  waitForSuccessfulSourceRun
};

if (require.main === module) {
  main().catch(error => {
    console.error('Échec de la notification Android post-release:', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
