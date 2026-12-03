import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const gate = require('../scripts/await-browser-gate.cjs');
const autoRelease = require('../scripts/auto-release-on-merge.cjs');
const workflow = readFileSync('.github/workflows/build-apk.yml', 'utf8');

function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} absent`);
  const next = workflow.slice(start + 1).search(/\n {2}[a-z0-9_]+:\n/);
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

const browserJob = (conclusion: string, stepConclusion: string | null) => ({
  name: 'PWA Browser Quality Gate',
  status: 'completed',
  conclusion,
  html_url: 'https://example.test/job/7',
  steps: stepConclusion ? [{ name: 'Run PWA Browser Quality Gate', conclusion: stepConclusion }] : []
});

test('SEENIT-QUALITY-008 Validate Change n’est vert que si le smoke du job parallèle a réellement tourné et réussi', async () => {
  assert.equal(gate.evaluateBrowserGate([]).state, 'pending');
  assert.equal(gate.evaluateBrowserGate([{ name: 'PWA Browser Quality Gate', status: 'in_progress' }]).state, 'pending');
  assert.equal(gate.evaluateBrowserGate([browserJob('success', 'success')]).state, 'success');
  // Un smoke sauté (décision de preuve divergente), annulé ou rouge ne vaut jamais un vert.
  assert.equal(gate.evaluateBrowserGate([browserJob('success', 'skipped')]).state, 'failure');
  assert.equal(gate.evaluateBrowserGate([browserJob('success', null)]).state, 'failure');
  assert.equal(gate.evaluateBrowserGate([browserJob('cancelled', 'cancelled')]).state, 'failure');
  assert.equal(gate.evaluateBrowserGate([browserJob('failure', 'failure')]).state, 'failure');

  const routes: string[] = [];
  let reads = 0;
  const verdict = await gate.awaitBrowserGate({
    repository: 'o/r',
    runId: '42',
    sleep: async () => undefined,
    request: async (route: string) => {
      routes.push(route);
      reads += 1;
      return { jobs: reads < 3 ? [{ name: 'PWA Browser Quality Gate', status: 'queued' }] : [browserJob('success', 'success')] };
    }
  });
  assert.equal(verdict.state, 'success');
  assert.equal(reads, 3);
  assert.equal(routes[0], '/repos/o/r/actions/runs/42/jobs?filter=latest&per_page=50');

  await assert.rejects(gate.awaitBrowserGate({
    repository: 'o/r', runId: '42', sleep: async () => undefined,
    request: async () => ({ jobs: [browserJob('failure', 'failure')] })
  }), /Smoke navigateur PWA rouge.*job failure.*example\.test\/job\/7/);

  let clock = 0;
  await assert.rejects(gate.awaitBrowserGate({
    repository: 'o/r', runId: '42', deadlineMs: 10_000, pollDelayMs: 5000,
    now: () => clock, sleep: async (ms: number) => { clock += ms; },
    request: async () => ({ jobs: [] })
  }), /sans verdict après 10 s/);
});

test('SEENIT-QUALITY-008 le smoke tourne sur un second runner avec les mêmes décisions de preuve', () => {
  const validate = workflow.slice(workflow.indexOf('  validate:'), workflow.indexOf('\n  build:'));
  const browser = job('browser');

  assert.doesNotMatch(validate, /node scripts\/pwa-browser-smoke\.cjs/, 'le smoke ne s’ajoute plus au job Validate Change');
  assert.match(validate, /- name: Await PWA Browser Quality Gate\n {8}if: steps\.proof\.outputs\.skip_browser != 'true'\n(?: {8}#.*\n)* {8}run: node scripts\/await-browser-gate\.cjs/);

  assert.match(browser, /name: PWA Browser Quality Gate\n/);
  assert.doesNotMatch(browser, /needs:/, 'le smoke démarre en même temps que Validate Change');
  assert.match(browser, /if: github\.event_name != 'workflow_dispatch' \|\| inputs\.release_apk != true/);
  assert.match(browser, /permissions:\n {6}contents: read\n {6}actions: read\n/);
  for (const step of ['Resolve Trusted Staging Proof', 'Resolve strict documentation scope', 'Restore Exact node_modules Cache', 'Resolve Validated Tree Proof']) {
    const index = browser.indexOf(`- name: ${step}`);
    assert.ok(index >= 0, `${step} absent du job smoke`);
    const ownStep = browser.slice(index, browser.indexOf('\n      - name:', index + 1));
    const twin = validate.slice(validate.indexOf(`- name: ${step}`), validate.indexOf('\n      - name:', validate.indexOf(`- name: ${step}`) + 1));
    assert.equal(ownStep.replace(/\n {8}#.*$/gm, ''), twin.replace(/\n {8}#.*$/gm, ''), `${step} identique à Validate Change`);
  }
  assert.doesNotMatch(browser, /actions\/cache\/save/, 'seul le push de main alimente le cache de référence');
  assert.match(browser, /- name: Run PWA Browser Quality Gate\n {8}if: steps\.proof\.outputs\.skip_browser != 'true'\n {8}run: node scripts\/pwa-browser-smoke\.cjs/);
  assert.ok(browser.indexOf('Build Web Assets for Browser Smoke') < browser.indexOf('Run PWA Browser Quality Gate'));
  assert.match(browser, /SeenIt-Quality-Gates-Browser-\$\{\{ github\.run_id \}\}/);
});

test('SEENIT-RELEASE-002 une version préparée part en release terrain dès que le push de main est validé', () => {
  const base = {
    pushedSha: 'a'.repeat(40),
    mainSha: 'a'.repeat(40),
    mainVersion: '1.4.365',
    latestReleaseTag: 'v1.4.364',
    tagExists: false,
    releaseExists: false,
    activeDuplicate: false,
    commits: [{ message: 'fix(amis) : x\n\nChangelog: aucun' }, { message: 'chore(release) : préparer SeenIt 1.4.365' }]
  };
  assert.equal(autoRelease.decideAutoRelease(base).action, 'dispatch');
  assert.match(autoRelease.decideAutoRelease({ ...base, mainVersion: '1.4.364' }).reason, /aucune version préparée/);
  assert.equal(autoRelease.decideAutoRelease({ ...base, mainSha: 'b'.repeat(40) }).action, 'skip', 'main a avancé : le push suivant décide');
  assert.equal(autoRelease.decideAutoRelease({ ...base, tagExists: true }).action, 'skip');
  assert.equal(autoRelease.decideAutoRelease({ ...base, releaseExists: true }).action, 'skip');
  assert.equal(autoRelease.decideAutoRelease({ ...base, activeDuplicate: true }).action, 'skip');
  const skipped = autoRelease.decideAutoRelease({ ...base, mainVersion: '1.4.367' });
  assert.equal(skipped.action, 'skip');
  assert.equal(skipped.warning, true, 'une version incohérente est signalée sans publier');
  const full = autoRelease.decideAutoRelease({ ...base, commits: [...base.commits, { message: 'chore(release) : préparer SeenIt 1.4.365\n\nRelease: complète' }] });
  assert.equal(full.action, 'skip');
  assert.match(full.reason, /\/release-apk/);
  assert.equal(autoRelease.decideAutoRelease({ ...base, commitsTruncated: true }).action, 'skip', 'un lot non lisible en entier ne part pas');
  assert.equal(autoRelease.wantsFullRelease([{ message: 'x\n\nRelease: complete' }]), true);
  assert.equal(autoRelease.wantsFullRelease([{ message: 'la release complète viendra plus tard' }]), false);

  const auto = job('auto_release');
  assert.match(auto, /needs: validate\n/);
  assert.match(auto, /github\.event_name == 'push' &&\n {6}github\.ref == 'refs\/heads\/main' &&\n {6}needs\.validate\.result == 'success'/);
  assert.match(auto, /permissions:\n {6}actions: write\n {6}contents: read\n/);
  assert.doesNotMatch(auto, /secrets\.SEENIT_ANDROID/, 'le job ne voit ni keystore ni mot de passe');
  assert.match(auto, /run: node scripts\/auto-release-on-merge\.cjs/);
});

test('SEENIT-RELEASE-002 la sortie automatique reprend les garde-fous du contrôleur #102', async () => {
  const calls: Array<{ route: string; options?: { method?: string; body?: unknown } }> = [];
  const sha = 'c'.repeat(40);
  const fakeFetch = async (url: string, init: { method?: string; body?: string }) => {
    const route = url.replace('https://api.github.com/repos/o/r', '');
    calls.push({ route, options: { method: init.method, body: init.body ? JSON.parse(init.body) : undefined } });
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => '' });
    if (route === '/branches/main') return json({ commit: { sha } });
    if (route === '/releases/latest') return json({ tag_name: 'v1.4.364' });
    if (route.startsWith('/releases/tags/') || route.startsWith('/git/ref/tags/')) return json({}, 404);
    if (route.endsWith('/dispatches')) return json(null, 204);
    if (route.startsWith('/compare/')) {
      // Revue #1132 : le marqueur posé par un push antérieur du même lot non publié compte toujours.
      return json({ total_commits: 2, commits: [{ commit: { message: 'docs : x' } }, { commit: { message: markerMessage } }] });
    }
    const listed = calls.filter(call => call.route.includes('event=workflow_dispatch')).length;
    return json({ workflow_runs: listed > 1 ? [{ id: 9, event: 'workflow_dispatch', head_sha: sha, status: 'queued', html_url: 'https://example.test/run/9' }] : [] });
  };
  let markerMessage = 'chore(release) : préparer SeenIt 1.4.365';
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch as unknown as typeof fetch;
  try {
    const result = await autoRelease.runAutoRelease({
      event: { repository: { default_branch: 'main' }, commits: [] },
      repository: 'o/r',
      pushedSha: sha,
      token: 't',
      readVersion: () => '1.4.365'
    });
    assert.equal(result.action, 'dispatch');
    assert.equal(result.runId, 9);
    assert.ok(calls.some(call => call.route === `/compare/v1.4.364...${sha}`));
    const dispatch = calls.find(call => call.route.endsWith('/dispatches'));
    assert.deepEqual(dispatch?.options?.body, { ref: 'main', inputs: { release_apk: 'true', android12_smoke: 'false', fast_terrain: 'true' } });

    markerMessage = 'chore(release) : préparer SeenIt 1.4.365\n\nRelease: complète';
    calls.length = 0;
    const full = await autoRelease.runAutoRelease({
      event: { repository: { default_branch: 'main' }, commits: [{ message: 'docs : fusion suivante sans marqueur' }] },
      repository: 'o/r',
      pushedSha: sha,
      token: 't',
      readVersion: () => '1.4.365'
    });
    assert.equal(full.action, 'skip');
    assert.equal(calls.filter(call => call.route.endsWith('/dispatches')).length, 0);
  } finally {
    globalThis.fetch = original;
  }
});
