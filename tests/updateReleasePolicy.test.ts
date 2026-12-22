import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemanticVersions,
  getUpdateMetadataEndpoints,
  isTrustedSeenItApkUrl,
  normalizeSha256Digest,
  parseSeenItRelease,
  resolveSeenItCompleteReleaseHistory,
  resolveSeenItReleaseHistory,
  selectSeenItCompleteReleaseHistory,
  selectSeenItReleaseHistory
} from '../src/features/release/releasePolicy.ts';

const validPayload = {
  tag_name: 'v1.4.81',
  name: 'SeenIt v1.4.81',
  body: 'Correctifs Android',
  published_at: '2026-08-31T16:00:00Z',
  html_url: 'https://github.com/julfou7/seenit-app/releases/tag/v1.4.81',
  assets: [{
    name: 'SeenIt-v1.4.81.apk',
    browser_download_url: 'https://github.com/julfou7/seenit-app/releases/download/v1.4.81/SeenIt-v1.4.81.apk',
    digest: `sha256:${'a'.repeat(64)}`
  }]
};

function releasePayload(version: string, body = `Nouveautés ${version}`) {
  return {
    ...validPayload,
    tag_name: `v${version}`,
    name: `SeenIt v${version}`,
    body,
    html_url: `https://github.com/julfou7/seenit-app/releases/tag/v${version}`,
    assets: [{
      ...validPayload.assets[0],
      name: `SeenIt-v${version}.apk`,
      browser_download_url: `https://github.com/julfou7/seenit-app/releases/download/v${version}/SeenIt-v${version}.apk`
    }]
  };
}

test('SEENIT-UPDATE-001 l’APK retente toujours le backend SeenIt de production', () => {
  assert.deepEqual(getUpdateMetadataEndpoints(true), [
    { url: 'https://api.github.com/repos/julfou7/seenit-app/releases/latest', kind: 'github' },
    { url: 'https://seenit.cloud.run/api/update', kind: 'seenit' }
  ]);
  assert.equal(getUpdateMetadataEndpoints(false)[1].url, '/api/update');
});

test('SEENIT-UPDATE-001 refuse une release ou un APK qui ne vient pas du dépôt SeenIt exact', () => {
  assert.equal(parseSeenItRelease({ ...validPayload, tag_name: 'latest' }), null);
  assert.equal(parseSeenItRelease({
    ...validPayload,
    assets: [{ ...validPayload.assets[0], browser_download_url: 'https://evil.example/SeenIt-v1.4.81.apk' }]
  }), null);
  assert.equal(isTrustedSeenItApkUrl(`${validPayload.assets[0].browser_download_url}?token=secret`, '1.4.81'), false);
});

test('SEENIT-UPDATE-002 conserve l’empreinte SHA-256 officielle de la release', () => {
  const parsed = parseSeenItRelease(validPayload);
  assert.ok(parsed);
  assert.equal(parsed.apkSha256, 'a'.repeat(64));
  assert.equal(normalizeSha256Digest('SHA256:not-a-digest'), null);
});

test('SEENIT-RELEASE-001 compare uniquement des versions sémantiques SeenIt valides', () => {
  assert.equal(compareSemanticVersions('1.4.81', '1.4.80'), 1);
  assert.equal(compareSemanticVersions('1.4.80', '1.4.80'), 0);
  assert.equal(compareSemanticVersions('1.4', '1.4.80'), 0);
});

test('SEENIT-UPDATE-004 agrège les releases officielles entre la version installée et la cible', () => {
  const history = selectSeenItReleaseHistory([
    releasePayload('1.4.118'),
    releasePayload('1.4.115'),
    releasePayload('1.4.117'),
    { ...releasePayload('1.4.116'), assets: [] },
    releasePayload('1.4.116'),
    releasePayload('1.4.119')
  ], '1.4.115', '1.4.118');

  assert.deepEqual(history.map(entry => entry.version), ['1.4.116', '1.4.117', '1.4.118']);
  assert.equal(history[0].releaseNotes, 'Nouveautés 1.4.116');
});

test('SEENIT-UPDATE-004 retombe sur la cible si l’historique paginé échoue', async () => {
  const target = parseSeenItRelease(releasePayload('1.4.118'));
  assert.ok(target);
  let page = 0;
  const fetchImpl = async () => {
    page += 1;
    if (page === 1) {
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => Array.from({ length: 100 }, () => releasePayload('1.4.118'))
      } as unknown as Response;
    }
    throw new Error('pagination indisponible');
  };

  const history = await resolveSeenItReleaseHistory(
    '1.4.115',
    target,
    fetchImpl as typeof fetch,
    2
  );
  assert.deepEqual(history.map(entry => entry.version), ['1.4.118']);
  assert.equal(page, 3, 'la page 2 est demandée à GitHub puis au backend avant le repli');
});

test("SEENIT-UPDATE-005 trie tout l'historique officiel du plus récent au plus ancien", () => {
  const history = selectSeenItCompleteReleaseHistory([
    releasePayload('1.4.145'),
    releasePayload('1.4.147'),
    { ...releasePayload('1.4.146'), assets: [] },
    releasePayload('1.4.146'),
    releasePayload('1.4.147', 'doublon remplacé'),
  ]);

  assert.deepEqual(history.map(entry => entry.version), ['1.4.147', '1.4.146', '1.4.145']);
  assert.equal(history[0].releaseNotes, 'doublon remplacé');
});

test('SEENIT-UPDATE-005 #312 l’historique lit les notes des releases dont l’APK a été purgé', () => {
  const notesOnly = { ...releasePayload('1.4.300', 'Notes sans APK'), assets: [] };
  assert.equal(parseSeenItRelease(notesOnly), null, 'une release sans APK reste non installable');
  const history = selectSeenItCompleteReleaseHistory([
    releasePayload('1.4.301'),
    notesOnly,
    { ...releasePayload('1.4.302'), draft: true },
    { ...releasePayload('1.4.303'), prerelease: true },
    { ...releasePayload('1.4.299'), tag_name: 'latest' },
  ]);
  assert.deepEqual(history.map(entry => entry.version), ['1.4.301', '1.4.300']);
  assert.equal(history[1].releaseNotes, 'Notes sans APK');
  assert.equal(history[1].htmlUrl, 'https://github.com/julfou7/seenit-app/releases/tag/v1.4.300');

  const between = selectSeenItReleaseHistory([notesOnly, releasePayload('1.4.301')], '1.4.299', '1.4.301');
  assert.deepEqual(between.map(entry => entry.version), ['1.4.300', '1.4.301'], 'la fenêtre de mise à jour agrège aussi les notes sans APK');
});

test("SEENIT-UPDATE-005 conserve les pages d'historique valides en cas de panne tardive", async () => {
  let page = 0;
  const fetchImpl = async () => {
    page += 1;
    if (page === 1) {
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => Array.from({ length: 100 }, (_, index) =>
          releasePayload(`1.4.${147 - (index % 3)}`))
      } as unknown as Response;
    }
    throw new Error('page suivante indisponible');
  };

  const history = await resolveSeenItCompleteReleaseHistory(fetchImpl as typeof fetch, 3);
  assert.deepEqual(history.map(entry => entry.version), ['1.4.147', '1.4.146', '1.4.145']);
  assert.equal(page, 3, 'la page 2 est demandée à GitHub puis au backend avant le repli');
});

test('SEENIT-UPDATE-005 dépôt privé : GitHub refuse la liste, le backend sert l’historique des releases', async () => {
  const urls: string[] = [];
  const fetchImpl = async (input: string) => {
    urls.push(input);
    if (input.startsWith('https://api.github.com/')) return new Response('not found', { status: 404 });
    return Response.json([releasePayload('1.4.359'), releasePayload('1.4.358')]);
  };
  const history = await resolveSeenItCompleteReleaseHistory(fetchImpl as unknown as typeof fetch, 3);
  assert.deepEqual(history.map(entry => entry.version), ['1.4.359', '1.4.358']);
  assert.deepEqual(urls, [
    'https://api.github.com/repos/julfou7/seenit-app/releases?per_page=100&page=1',
    '/api/update/releases?page=1'
  ]);
});

test('SEENIT-UPDATE-005 une page filtrée par le backend mais pleine côté GitHub n’arrête pas la pagination', async () => {
  const urls: string[] = [];
  const fetchImpl = async (input: string) => {
    urls.push(input);
    if (input.startsWith('https://api.github.com/')) return new Response('not found', { status: 404 });
    if (input.endsWith('page=1')) {
      // 99 releases officielles + 1 brouillon filtré : la page GitHub était pleine.
      return Response.json(Array.from({ length: 99 }, (_, index) => releasePayload(`1.4.${300 - index}`)),
        { headers: { 'x-seenit-releases-page-full': '1' } });
    }
    return Response.json([releasePayload('1.4.150')], { headers: { 'x-seenit-releases-page-full': '0' } });
  };
  const history = await resolveSeenItCompleteReleaseHistory(fetchImpl as unknown as typeof fetch, 3);
  assert.ok(history.some(entry => entry.version === '1.4.150'), 'la page 2 est bien lue');
  assert.ok(urls.includes('/api/update/releases?page=2'));
  assert.ok(!urls.includes('/api/update/releases?page=3'), 'le backend signale la dernière page');
});
