#!/usr/bin/env node
/**
 * Dépôt privé (2 vCPU par runner depuis le 2/12/2026) : le smoke PWA tourne dans le job parallèle
 * « PWA Browser Quality Gate » au lieu de s'ajouter après TypeScript, les tests et le build.
 * Le job requis « Validate Change » attend ici son verdict : il n'est vert que si l'étape du smoke a
 * réellement tourné et réussi dans ce même run (un smoke sauté ou un job annulé reste un échec).
 */
const BROWSER_JOB = 'PWA Browser Quality Gate';
const BROWSER_STEP = 'Run PWA Browser Quality Gate';
const POLL_DELAY_MS = 5000;
const DEADLINE_MS = 9 * 60 * 1000;

function evaluateBrowserGate(jobs) {
  const job = (jobs || []).find(item => item?.name === BROWSER_JOB);
  if (!job) return { state: 'pending', reason: 'job du smoke pas encore listé' };
  if (job.status !== 'completed') return { state: 'pending', reason: `job du smoke ${job.status || 'inconnu'}` };
  const step = (job.steps || []).find(item => item?.name === BROWSER_STEP);
  if (job.conclusion === 'success' && step?.conclusion === 'success') return { state: 'success', url: job.html_url || null };
  const detail = step ? `étape ${step.conclusion || 'inconnue'}` : 'étape absente';
  return { state: 'failure', reason: `job ${job.conclusion || 'inconnu'}, ${detail}`, url: job.html_url || null };
}

async function awaitBrowserGate({
  request,
  repository,
  runId,
  deadlineMs = DEADLINE_MS,
  pollDelayMs = POLL_DELAY_MS,
  now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const started = now();
  let last = { state: 'pending', reason: 'aucune lecture' };
  while (now() - started < deadlineMs) {
    const data = await request(`/repos/${repository}/actions/runs/${runId}/jobs?filter=latest&per_page=50`);
    last = evaluateBrowserGate(data?.jobs);
    if (last.state === 'success') return last;
    if (last.state === 'failure') {
      throw new Error(`Smoke navigateur PWA rouge (${last.reason})${last.url ? ` : ${last.url}` : ''}.`);
    }
    await sleep(pollDelayMs);
  }
  throw new Error(`Smoke navigateur PWA sans verdict après ${Math.round(deadlineMs / 1000)} s (${last.reason}).`);
}

function githubRequest({ token, apiUrl = 'https://api.github.com', fetchImpl = fetch }) {
  return async route => {
    const response = await fetchImpl(`${apiUrl}${route}`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (!response.ok) throw new Error(`GitHub ${response.status} sur ${route.split('?')[0]}`);
    return response.json();
  };
}

async function main() {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  const runId = process.env.GITHUB_RUN_ID;
  if (!token || !repository || !runId) throw new Error('GITHUB_TOKEN, GITHUB_REPOSITORY et GITHUB_RUN_ID sont requis.');
  const result = await awaitBrowserGate({
    request: githubRequest({ token, apiUrl: process.env.GITHUB_API_URL }),
    repository,
    runId,
  });
  console.log(`[PWA Browser] ✅ smoke du job parallèle vert${result.url ? ` : ${result.url}` : ''}.`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[PWA Browser] ❌ ${error.message}`);
    console.log(`::error title=PWA Browser Quality Gate::${error.message}`);
    process.exit(1);
  });
}

module.exports = { BROWSER_JOB, BROWSER_STEP, awaitBrowserGate, evaluateBrowserGate };
