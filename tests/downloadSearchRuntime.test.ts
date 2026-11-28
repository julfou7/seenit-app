import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// Seuls les transports/configurations sont remplacés ; les services et le fallback
// de production sont exécutés avec leurs branches réelles.
const bundle = await build({
  stdin: { contents: `export { searchAndDownloadInSonarr, searchAndDownloadInRadarr } from './src/services/sonarrRadarrSearch.ts'; export { downloadEpisodeWithSeasonPackFallback } from './src/features/downloads/episodeSeasonPackFallback.ts';`, resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
  bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{ name: 'download-fixture-ports', setup(builder) {
    builder.onResolve({ filter: /(?:^|\/)(?:sonarrRadarrTransport|apiAuth|firebase|tmdb|sonarrRadarr|episodeSeasonPackCleanup)$/ }, args => ({ path: args.path.split('/').at(-1) || '', namespace: 'fixture' }));
    builder.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: 'capacitor', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => {
      if (args.path === 'tmdb') return { contents: `export const tmdb={getShowDetails:async()=>({ok:true,value:{id:11,external_ids:{tvdb_id:123}}})};` };
      if (args.path === 'firebase') return { contents: `export const auth={get currentUser(){return {uid:globalThis.__seenitDownloadFixture?.scopeUid}}};` };
      if (args.path === 'apiAuth') return { contents: `export const authenticatedFetch=()=>{throw new Error('transport inattendu')};` };
      if (args.path === 'capacitor') return { contents: `export const Capacitor={isNativePlatform:()=>false};export const CapacitorHttp={};` };
      if (args.path === 'episodeSeasonPackCleanup') return { contents: `export const registerTrackedSeasonPack=entry=>globalThis.__seenitDownloadFixture?.track?.(entry);` };
      return { contents: `const ports=()=>globalThis.__seenitDownloadFixture;
        export const cleanUrl=url=>url.endsWith('/')?url.slice(0,-1):url;
        export const executeGet=(...args)=>ports().get(...args);
        export const executeArrInteractiveGet=executeGet;
        export const executePost=(...args)=>ports().post(...args);
        export const executeArrInteractivePost=executePost;
        export const executePut=async()=>({});export const executeDelete=async()=>({});
        export const loginQBittorrent=async()=>({success:true});
        export const resolveQualityProfileId=()=>1;export const isLocalNetworkUrl=()=>true;
        export const searchAndDownloadInSonarr=(...args)=>ports().searchSonarr(...args);` };
    });
  } }]
});
const runtime = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

let fixtureScope = 0;
function fixture(extra: (path: string) => unknown = () => undefined) {
  const calls: string[] = [];
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
  const episode = { id: 2, seasonNumber: 1, episodeNumber: 1, monitored: true, hasFile: false, airDateUtc: '2020-01-01' };
  const ports = {
    // Chaque scénario représente un compte isolé ; le garde de double appui
    // n'est pas neutralisé pour contourner son cache de lancement réel.
    scopeUid: `fixture-${++fixtureScope}`,
    get: async (url: string) => {
      const path = url.split('/api/v3/')[1]; calls.push(path);
      const value = extra(path);
      if (value instanceof Error) throw value;
      if (value !== undefined) return value;
      if (path === 'series') return [{ id: 1, title: 'Titre Sonarr', tvdbId: 123, qualityProfileId: 1 }];
      if (path.startsWith('episode?')) return [episode];
      if (path === 'movie') return [{ id: 3, title: 'Titre Radarr', tmdbId: 11, qualityProfileId: 1, hasFile: false }];
      if (path === 'indexer') return [{ enableAutomaticSearch: true, enableInteractiveSearch: true }];
      return [];
    },
    post: async (url: string, body: Record<string, unknown>) => { posts.push({ path: url.split('/api/v3/')[1], body }); return { id: 3 }; },
    searchSonarr: runtime.searchAndDownloadInSonarr
  };
  (globalThis as Record<string, unknown>).__seenitDownloadFixture = ports;
  return { calls, posts };
}

const params = { url: 'https://arr.example', apiKey: 'fixture', title: 'Titre SeenIt', tmdbId: 11, qualityProfileId: 1, qualityPreference: '1080p' };

test('les services réels distinguent zéro release, panne et lancement confirmé pour film/saison/série', async () => {
  for (const run of [() => runtime.searchAndDownloadInRadarr(params), () => runtime.searchAndDownloadInSonarr({ ...params, season: 1 }), () => runtime.searchAndDownloadInSonarr(params)]) {
    const empty = fixture();
    assert.equal((await run()).failureCode, 'no_release');
    assert.equal(empty.posts.length, 0);
    const failed = fixture(path => path.startsWith('release?') ? new Error('HTTP 503') : undefined);
    assert.equal((await run()).failureCode, undefined);
    assert.equal(failed.posts.length, 0);
    const successful = fixture(path => path.startsWith('release?') ? [{ approved: true, fullSeason: true, quality: { quality: { resolution: 1080 } } }] : undefined);
    assert.equal((await run()).success, true);
    assert.equal(successful.posts.at(-1)?.path, 'release');
    assert.equal(successful.posts.filter(post => post.path === 'command').length, 0);
  }
});

test('un nouveau film est ajouté sans recherche concurrente avant la preuve zéro release', async () => {
  const state = fixture(path => path === 'movie' ? [] : path.startsWith('movie/lookup?') ? [{ tmdbId: 11, title: 'Titre Radarr' }] : path === 'rootfolder' ? [{ path: '/media', accessible: true }] : undefined);
  const result = await runtime.searchAndDownloadInRadarr(params);
  assert.equal(result.failureCode, 'no_release');
  assert.equal(state.posts.length, 1);
  assert.deepEqual(state.posts[0].body.addOptions, { searchForMovie: false });
});

test('SEENIT-DOWNLOAD-014 un ajout Radarr ou Sonarr relit la portée juste avant le POST et n’écrit rien si elle a changé', async () => {
  // Les lectures (liste, lookup, dossiers racines) se font, puis la garde de l'appelant refuse l'écriture.
  const movie = fixture(path => path === 'movie' ? [] : path.startsWith('movie/lookup?') ? [{ tmdbId: 11, title: 'Titre Radarr' }] : path === 'rootfolder' ? [{ path: '/media', accessible: true }] : undefined);
  const refusedMovie = await runtime.searchAndDownloadInRadarr({ ...params, ensureOnly: true, canWrite: () => false });
  assert.equal(refusedMovie.success, false);
  assert.equal(movie.posts.length, 0);
  assert.ok(movie.calls.includes('rootfolder'), 'la garde est relue après les lectures, juste avant l’ajout');
  const series = fixture(path => path === 'series' ? [] : path.startsWith('series/lookup?') ? [{ tvdbId: 123, title: 'Titre Sonarr', seasons: [{ seasonNumber: 1 }] }] : path === 'rootfolder' ? [{ path: '/media', accessible: true }] : undefined);
  const refusedSeries = await runtime.searchAndDownloadInSonarr({ ...params, season: 1, episode: 1, ensureOnly: true, canWrite: () => false });
  assert.equal(refusedSeries.success, false);
  assert.equal(series.posts.length, 0);
  // Garde vraie : l'ajout a bien lieu (le comportement nominal reste inchangé).
  const allowed = fixture(path => path === 'movie' ? [] : path.startsWith('movie/lookup?') ? [{ tmdbId: 11, title: 'Titre Radarr' }] : path === 'rootfolder' ? [{ path: '/media', accessible: true }] : undefined);
  await runtime.searchAndDownloadInRadarr({ ...params, ensureOnly: true, canWrite: () => true });
  assert.equal(allowed.posts.filter(post => post.path === 'movie').length, 1);
});

test('SEENIT-DOWNLOAD-013 une demande normale ne remplace jamais un fichier existant', async () => {
  const movie = fixture(path => path === 'movie' ? [{ id: 3, tmdbId: 11, hasFile: true, qualityProfileId: 1 }] : undefined);
  assert.equal((await runtime.searchAndDownloadInRadarr(params)).success, false);
  assert.equal(movie.posts.length, 0);
  const episode = fixture(path => path.startsWith('episode?') ? [{ id: 2, seasonNumber: 1, episodeNumber: 1, hasFile: true, monitored: true }] : undefined);
  assert.equal((await runtime.searchAndDownloadInSonarr({ ...params, season: 1, episode: 1 })).success, false);
  assert.equal(episode.posts.length, 0);
});

test('SEENIT-DOWNLOAD-013 utilise la release vérifiée sans relancer de recherche automatique', async () => {
  const release = { approved: true, guid: 'exact-guid', indexerId: 7, title: 'Titre.1080p', quality: { quality: { resolution: 1080 } } };
  const state = fixture(path => path.startsWith('release?') ? [release] : undefined);
  assert.equal((await runtime.searchAndDownloadInRadarr(params)).success, true);
  assert.deepEqual(state.posts, [{ path: 'release', body: { ...release, movieId: 3 } }]);
});

test('SEENIT-DOWNLOAD-013 le remplacement 4K est explicite sans repli 1080p', async () => {
  const state = fixture(path => path === 'movie' ? [{ id: 3, tmdbId: 11, hasFile: true, qualityProfileId: 1 }]
    : path.startsWith('release?') ? [{ approved: true, guid: '4k', quality: { quality: { resolution: 2160 } } }] : undefined);
  assert.equal((await runtime.searchAndDownloadInRadarr({ ...params, replaceExisting: true, qualityPreference: '4k' })).success, true);
  assert.equal(state.posts.length, 1);
  assert.equal(state.posts[0].body.guid, '4k');
  assert.equal(state.calls.filter(path => path.startsWith('release?')).length, 1);
});

test('SEENIT-DOWNLOAD-013 le parcours épisode réutilise sa première réponse sans recherche concurrente', async () => {
  const state = fixture(path => path.startsWith('release?') ? [{ approved: true, guid: 'episode', episodeNumbers: [1], quality: { quality: { resolution: 1080 } } }] : undefined);
  const result = await runtime.downloadEpisodeWithSeasonPackFallback({ ...params, season: 1, episode: 1 });
  assert.equal(result.success, true);
  assert.deepEqual(state.calls.filter(path => path.startsWith('release?')), ['release?episodeId=2']);
  assert.equal(state.posts.length, 1);
  assert.equal(state.posts[0].path, 'release');
  assert.equal(state.posts[0].body.episodeId, 2);
});

test('issue #864 un pack de saison approuvé listé avant l’épisode n’est jamais envoyé pour un seul épisode', async () => {
  const state = fixture(path => path.startsWith('release?episodeId=') ? [
    { approved: true, guid: 'pack', fullSeason: true, episodeNumbers: [], quality: { quality: { resolution: 1080 } } },
    { approved: true, guid: 'episode', episodeNumbers: [1], quality: { quality: { resolution: 1080 } } },
  ] : undefined);
  const result = await runtime.downloadEpisodeWithSeasonPackFallback({ ...params, season: 1, episode: 1 });
  assert.equal(result.success, true);
  assert.equal(state.posts.length, 1);
  assert.equal(state.posts[0].body.guid, 'episode', 'la release individuelle est envoyée, pas le pack');
});

test('le fallback réel attend le pack et refuse les réponses invalides ou les pannes', async () => {
  const empty = fixture();
  const result = await runtime.downloadEpisodeWithSeasonPackFallback({ ...params, season: 1, episode: 1 });
  assert.equal(result.failureCode, 'no_release');
  assert.deepEqual(empty.calls.filter(path => path.startsWith('release?')), ['release?episodeId=2', 'release?seriesId=1&seasonNumber=1']);
  for (const failed of [new Error('timeout pack'), '<html>']) {
    fixture(path => path.includes('seasonNumber=1') ? failed : undefined);
    assert.equal((await runtime.downloadEpisodeWithSeasonPackFallback({ ...params, season: 1, episode: 1 })).failureCode, undefined);
  }
});

test('SEENIT-DOWNLOAD-014 #879 un pack de saison sert tout le lot : les épisodes demandés sont sélectionnés ensemble dans le transfert exact', async () => {
  const hash = 'a'.repeat(40);
  const names = ['Serie.S01E01.1080p.mkv', 'Serie.S01E02.1080p.mkv', 'Serie.S01E03.1080p.mkv', 'Serie.S01E04.1080p.mkv', 'Serie.S01E05.1080p.mkv', 'Sample/serie.sample.mkv'];
  const priorities = names.map(() => 1);
  const episodes = [1, 2, 3, 4, 5].map(number => ({ id: 100 + number, seasonNumber: 1, episodeNumber: number, monitored: true, hasFile: number === 4, airDateUtc: '2020-01-01' }));
  let grabbed = false;
  const tracked: Array<Record<string, unknown>> = [];
  const filePrio: string[] = [];
  const previousFetch = globalThis.fetch;
  // Transport qBittorrent / Sonarr en POST (réseau local) : le pack n'apparaît qu'après son lancement.
  globalThis.fetch = (async (url: string, init: { body?: string }) => {
    const body = String(init?.body || '');
    if (url.endsWith('/api/v3/release')) grabbed = true;
    if (url.endsWith('/api/v2/torrents/filePrio')) {
      filePrio.push(decodeURIComponent(body));
      const params = new URLSearchParams(body);
      for (const index of String(params.get('id')).split('|')) priorities[Number(index)] = Number(params.get('priority'));
    }
    return { ok: true, status: 200, text: async () => '{}' };
  }) as unknown as typeof fetch;
  (globalThis as Record<string, unknown>).__seenitDownloadFixture = {
    scopeUid: `fixture-${++fixtureScope}`,
    track: (entry: Record<string, unknown>) => tracked.push(entry),
    get: async (url: string) => {
      if (url.includes('/api/v2/torrents/info')) return grabbed ? [{ hash }] : [{ hash: 'b'.repeat(40) }];
      if (url.includes('/api/v2/torrents/files')) return names.map((name, index) => ({ index, name, size: 1, priority: priorities[index] }));
      const path = url.split('/api/v3/')[1];
      if (path === 'series') return [{ id: 1, title: 'Titre Sonarr', tvdbId: 123, qualityProfileId: 1 }];
      if (path.startsWith('episode?')) return episodes;
      if (path.startsWith('release?episodeId=')) return [];
      if (path.startsWith('release?seriesId=1&seasonNumber=1')) return [{ guid: 'pack', title: 'Serie.S01.1080p', fullSeason: true, approved: true, infoHash: hash, quality: { quality: { name: 'WEBDL-1080p', resolution: 1080 } } }];
      if (path.startsWith('queue?')) return grabbed ? [{ id: 50, seriesId: 1, seasonNumber: 1, downloadId: hash.toUpperCase() }] : [];
      return [];
    },
    post: async () => ({}),
    searchSonarr: runtime.searchAndDownloadInSonarr
  };
  try {
    // L'épisode 4 a déjà son fichier : il n'est jamais réactivé ; le doublon et l'épisode principal sont ignorés.
    const result = await runtime.downloadEpisodeWithSeasonPackFallback({ ...params, tvdbId: 123, season: 1, episode: 1, packEpisodes: [2, 3, 4, 2, 1], qbittorrentUrl: 'http://qbit.local' });
    assert.equal(result.success, true, result.message);
    assert.equal(result.fallbackUsed, true);
    assert.deepEqual(result.packEpisodes, [2, 3]);
    assert.match(result.message, /seuls S01E01, S01E02, S01E03 seront téléchargés/);
    // Seuls les fichiers des épisodes demandés restent actifs dans le pack exact.
    assert.deepEqual(priorities, [1, 1, 1, 0, 0, 0]);
    assert.deepEqual(filePrio, [`hash=${hash}&id=3|4|5&priority=0`, `hash=${hash}&id=0|1|2&priority=1`]);
    assert.equal(tracked.length, 1);
    assert.equal(tracked[0].episodeNumber, 1);
    assert.deepEqual(tracked[0].extraEpisodes, [{ episodeNumber: 2, episodeId: 102 }, { episodeNumber: 3, episodeId: 103 }]);

    // Sans lot, le parcours d'un épisode reste inchangé : seul son fichier est sélectionné.
    grabbed = false; priorities.fill(1); filePrio.length = 0; tracked.length = 0;
    const single = await runtime.downloadEpisodeWithSeasonPackFallback({ ...params, tvdbId: 123, season: 1, episode: 2, qbittorrentUrl: 'http://qbit.local' });
    assert.equal(single.success, true, single.message);
    assert.deepEqual(single.packEpisodes, []);
    assert.match(single.message, /seul S01E02 sera téléchargé/);
    assert.deepEqual(priorities, [0, 1, 0, 0, 0, 0]);
    assert.deepEqual(tracked[0].extraEpisodes, []);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
