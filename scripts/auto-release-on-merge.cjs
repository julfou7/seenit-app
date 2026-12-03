#!/usr/bin/env node
/**
 * Sortie APK automatique à la fusion (décision du propriétaire, 3/12/2026) : quand un push sur main porte
 * une version préparée et non publiée (prochain patch de la dernière release) et que « Validate Change »
 * de ce même run est vert, ce job déclenche lui-même la release terrain rapide, exactement comme
 * `/release-terrain` sur #102 : mêmes contrôles (main exacte, version attendue, immuabilité, aucun run actif).
 * Une version préparée pour une release complète (signature, identité, mise à jour) porte `Release: complète`
 * dans un de ses commits : rien n'est déclenché et l'opérateur lance `/release-apk`.
 */
const fs = require('node:fs');
const {
  MAIN_BRANCH,
  RELEASE_WORKFLOW,
  createGitHubRequester,
  dispatchReleaseWorkflow,
  findActiveDuplicateRun,
  validateReleasePreflight,
} = require('./release-control.cjs');
const { nextPatch, parseSemver } = require('./release-status.cjs');

const FULL_RELEASE_MARKER = /^Release:\s*compl[eè]te\s*$/im;

function wantsFullRelease(commits) {
  return (commits || []).some(commit => FULL_RELEASE_MARKER.test(String(commit?.message || '')));
}

/** Décide sans effet de bord : `dispatch` ou `skip` avec la raison affichée dans le log du job. */
function decideAutoRelease({ pushedSha, mainSha, mainVersion, latestReleaseTag, tagExists, releaseExists, activeDuplicate, commits }) {
  if (!pushedSha || pushedSha !== mainSha) {
    return { action: 'skip', reason: `main a avancé (${String(mainSha || '').slice(0, 12)}) : le push suivant décide` };
  }
  const latest = String(latestReleaseTag || '').replace(/^v/, '');
  if (!parseSemver(latest) || !parseSemver(mainVersion)) {
    return { action: 'skip', reason: `version illisible (main ${mainVersion || '?'}, release ${latestReleaseTag || '?'})`, warning: true };
  }
  if (mainVersion === latest) return { action: 'skip', reason: `aucune version préparée (main = ${latestReleaseTag})` };
  if (mainVersion !== nextPatch(latest)) {
    return { action: 'skip', reason: `version ${mainVersion} différente du prochain patch ${nextPatch(latest)}`, warning: true };
  }
  if (tagExists || releaseExists) return { action: 'skip', reason: `v${mainVersion} existe déjà` };
  if (activeDuplicate) return { action: 'skip', reason: `une release est déjà active pour ${mainSha.slice(0, 12)}` };
  if (wantsFullRelease(commits)) {
    return { action: 'skip', reason: `« Release: complète » demandé : lancer /release-apk sur #102 pour v${mainVersion}` };
  }
  return { action: 'dispatch', reason: `v${mainVersion} préparée sur ${mainSha.slice(0, 12)} : release terrain` };
}

async function runAutoRelease({ event, repository, pushedSha, token, readVersion }) {
  const request = createGitHubRequester({ repository, token });
  const mainVersion = readVersion();
  const versionTag = `v${mainVersion}`;
  const [branch, latestRelease, existingRelease, existingTag, runs] = await Promise.all([
    request(`/branches/${MAIN_BRANCH}`),
    request('/releases/latest'),
    request(`/releases/tags/${versionTag}`, { allow404: true }),
    request(`/git/ref/tags/${versionTag}`, { allow404: true }),
    request(`/actions/workflows/${RELEASE_WORKFLOW}/runs?event=workflow_dispatch&branch=${MAIN_BRANCH}&per_page=100`),
  ]);
  const mainSha = branch?.commit?.sha;
  const decision = decideAutoRelease({
    pushedSha,
    mainSha,
    mainVersion,
    latestReleaseTag: latestRelease?.tag_name,
    tagExists: Boolean(existingTag),
    releaseExists: Boolean(existingRelease),
    activeDuplicate: Boolean(findActiveDuplicateRun(runs?.workflow_runs, mainSha)),
    commits: event?.commits,
  });
  if (decision.action !== 'dispatch') return decision;
  // Mêmes garde-fous que le contrôleur #102 : une incohérence lève une erreur visible.
  validateReleasePreflight({
    defaultBranch: event?.repository?.default_branch || MAIN_BRANCH,
    checkoutSha: pushedSha,
    mainSha,
    mainVersion,
    latestReleaseTag: latestRelease?.tag_name,
    fastTerrain: true,
  });
  const run = await dispatchReleaseWorkflow({
    request,
    mainSha,
    android12Smoke: false,
    fastTerrain: true,
    previousRunIds: (runs?.workflow_runs || []).map(item => item.id),
  });
  if (!run) throw new Error(`Dispatch de ${versionTag} accepté mais run non retrouvé dans les 30 s : ne pas relancer à l'aveugle.`);
  return { ...decision, runUrl: run.html_url || null, runId: run.id };
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const event = eventPath ? JSON.parse(fs.readFileSync(eventPath, 'utf8')) : {};
  const result = await runAutoRelease({
    event,
    repository: process.env.GITHUB_REPOSITORY,
    pushedSha: process.env.GITHUB_SHA,
    token: process.env.GITHUB_TOKEN,
    readVersion: () => JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
  });
  if (result.warning) console.log(`::warning title=Sortie APK automatique::${result.reason}`);
  console.log(`[Sortie auto] ${result.action === 'dispatch' ? '🚀' : '⏭️'} ${result.reason}${result.runUrl ? ` : ${result.runUrl}` : ''}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Sortie APK automatique\n\n${result.reason}${result.runUrl ? ` — ${result.runUrl}` : ''}\n`, 'utf8');
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[Sortie auto] ❌ ${error.message}`);
    console.log(`::error title=Sortie APK automatique::${error.message}`);
    process.exit(1);
  });
}

module.exports = { FULL_RELEASE_MARKER, decideAutoRelease, runAutoRelease, wantsFullRelease };
