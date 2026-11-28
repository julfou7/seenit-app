import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { buildC411TopParams, c411TmdbIdentity, parseC411TopRelease, rankC411TopMedia } from '../src/features/downloads/c411Top.ts';
import { C411TopError, fetchC411TopPage } from '../src/features/downloads/c411Backend.ts';

// #900 — décision du propriétaire du 08/11 : « Un filtre dans Explorer, car au final c'est presque plus pertinent
// que TMDB parfois. »
const read = (path: string) => readFileSync(path, 'utf8');
const hash = (index: number) => index.toString(16).padStart(40, '0');
const release = (index: number, seeders: number, tmdb?: { id: number; type?: string }, subcat?: number) => ({
  id: index, infoHash: hash(index), name: `Release.${index}.1080p`, seeders,
  ...(tmdb ? { metadata: { tmdbData: tmdb } } : {}), ...(subcat ? { subcategory: { id: subcat } } : {}),
});

test('SEENIT-C411-004 identité TMDB exacte lue dans les métadonnées C411, jamais le titre', () => {
  assert.deepEqual(c411TmdbIdentity(release(1, 5, { id: 550, type: 'movie' })), { mediaType: 'movie', tmdbId: 550 });
  assert.deepEqual(c411TmdbIdentity(release(2, 5, { id: 1399 }, 7)), { mediaType: 'tv', tmdbId: 1399 }, 'type par la sous-catégorie explicite');
  assert.equal(c411TmdbIdentity(release(3, 5, { id: 550, type: 'movie' }, 7)), null, 'désaccord type/sous-catégorie : écartée');
  assert.equal(c411TmdbIdentity(release(4, 5, { id: 550 })), null, 'type inconnu : écartée');
  assert.equal(c411TmdbIdentity({ name: 'Dune.Part.Two.2024.1080p', seeders: 900 }), null, 'un nom de release seul ne rattache jamais une fiche');
  assert.equal(c411TmdbIdentity(release(5, 5, { id: -3, type: 'movie' })), null);
  const params = buildC411TopParams('tv', 2);
  assert.equal(params.toString(), 'category=1&sortBy=seeders&sortOrder=desc&page=2&perPage=25&viewMode=flat&subcat=7');
  assert.equal(buildC411TopParams('videos', 1).has('subcat'), false);
});

test('SEENIT-C411-004 un titre par identité exacte, au rang de sa release la plus partagée', () => {
  const releases = [release(1, 40, { id: 1, type: 'movie' }), release(2, 900, { id: 2, type: 'tv' }), release(3, 300, { id: 1, type: 'movie' }), release(4, 700), release(5, 300, { id: 3, type: 'movie' })]
    .map(item => parseC411TopRelease(item)!);
  const { entries, unresolved } = rankC411TopMedia(releases);
  assert.deepEqual(entries, [
    { mediaType: 'tv', tmdbId: 2, rank: 1, seeders: 900, releases: 1 },
    { mediaType: 'movie', tmdbId: 1, rank: 2, seeders: 300, releases: 2 },
    { mediaType: 'movie', tmdbId: 3, rank: 3, seeders: 300, releases: 1 },
  ], 'ex æquo : ordre de C411 ; plusieurs versions d’un titre comptées une fois');
  assert.equal(unresolved, 1);
  assert.equal(parseC411TopRelease({ name: 'X', seeders: -1, infoHash: hash(9) }), null, 'seeders invalides');
});

test('SEENIT-C411-004 serveur : pages de C411, détail des releases sans identité (cache), pannes distinctes', async () => {
  // Retour terrain du 08/11 (v1.4.279 : 27 résultats d'un coup après 10 s) : une page de 25 releases par appel.
  const calls: string[] = [];
  const page = (offset: number) => Array.from({ length: 25 }, (_, index) => release(offset + index, 1000 - offset - index, (offset + index) % 2 ? { id: offset + index, type: 'movie' } : undefined));
  const fetcher = (async (url: string) => {
    calls.push(url);
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body }) as unknown as Response;
    if (url.includes('/api/torrents/')) return json({ data: { metadata: { tmdbData: { id: 777, type: 'tv' } } } });
    const number = Number(new URL(url).searchParams.get('page'));
    return json({ data: page((number - 1) * 25), meta: { perPage: 25, totalPages: 3 } });
  }) as typeof fetch;
  const cache = new Map();
  const signal = () => new AbortController().signal;
  const first = await fetchC411TopPage({ apiKey: 'k', scope: 'videos', page: 1, signal, fetcher, identityCache: cache });
  assert.equal(first.scanned, 25);
  assert.equal(first.hasMore, true);
  assert.equal(calls.filter(url => url.includes('/api/torrents?')).length, 1, 'une seule page C411 par appel');
  assert.match(calls[0], /page=1&perPage=25/);
  assert.equal(calls.filter(url => url.includes('/api/torrents/')).length, 10, 'détail des 10 premières sans identité, pas plus');
  assert.ok(first.entries.some(entry => entry.mediaType === 'tv' && entry.tmdbId === 777));
  calls.length = 0;
  await fetchC411TopPage({ apiKey: 'k', scope: 'videos', page: 1, signal, fetcher, identityCache: cache });
  assert.equal(calls.filter(url => url.includes('/api/torrents/')).length, 0, 'identité d’une release en cache : pas relue');
  assert.equal((await fetchC411TopPage({ apiKey: 'k', scope: 'videos', page: 3, signal, fetcher, identityCache: cache })).hasMore, false, 'dernière page annoncée par C411');

  const failing = (status: number, body: unknown = {}) => (async () => ({ ok: status < 400, status, headers: new Headers({ 'retry-after': '30' }), json: async () => body })) as unknown as typeof fetch;
  for (const [status, body, code] of [[401, {}, 'C411_AUTH_REJECTED'], [429, {}, 'C411_RATE_LIMITED'], [503, {}, 'C411_UNAVAILABLE'], [200, { error: 'x' }, 'C411_INVALID_RESPONSE']] as const) {
    await assert.rejects(fetchC411TopPage({ apiKey: 'k', scope: 'movie', page: 1, signal, fetcher: failing(status, body) }), (error: unknown) => error instanceof C411TopError && error.code === code, code);
  }
  // #916 : un délai dépassé ou une limitation pendant le détail d'une release remonte à la route, jamais une page vide.
  const detailFailing = (failure: () => unknown) => (async (url: string) => {
    if (url.includes('/api/torrents/')) return failure();
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [release(1, 50)] }) };
  }) as unknown as typeof fetch;
  await assert.rejects(fetchC411TopPage({ apiKey: 'k', scope: 'videos', page: 1, signal, fetcher: detailFailing(() => { throw new DOMException('délai', 'TimeoutError'); }) }), (error: unknown) => error instanceof Error && error.name === 'TimeoutError');
  await assert.rejects(fetchC411TopPage({ apiKey: 'k', scope: 'videos', page: 1, signal, fetcher: detailFailing(() => ({ ok: false, status: 429, headers: new Headers({ 'retry-after': '30' }), json: async () => ({}) })) }), (error: unknown) => error instanceof C411TopError && error.code === 'C411_RATE_LIMITED');
  const missingDetail = await fetchC411TopPage({ apiKey: 'k', scope: 'videos', page: 1, signal, fetcher: detailFailing(() => ({ ok: false, status: 404, headers: new Headers(), json: async () => ({}) })) });
  assert.deepEqual([missingDetail.entries.length, missingDetail.unresolved], [0, 1], 'un détail absent laisse seulement cette release sans fiche');

  const route = read('server.ts');
  assert.match(route, /app\.post\('\/api\/c411\/top', requireAuth, rateLimit\('c411-top', 20, 60_000\)/);
  assert.match(route, /configSnapshot\.get\('downloadsEnabled'\) !== true\) return res\.status\(403\)\.json\(\{ code: 'DOWNLOADS_DISABLED'/);
  assert.match(route, /if \(!apiKey\) return res\.status\(409\)\.json\(\{ code: 'C411_NOT_CONFIGURED'/);
  assert.match(route, /const cacheKey = `\$\{createHash\('sha256'\)\.update\(apiKey\)\.digest\('hex'\)\.slice\(0, 16\)\}:\$\{scope\}:\$\{page\}`;/, 'cache par empreinte de clé, jamais la clé');
  assert.match(route, /return res\.json\(\{ scope, page, items: top\.entries, unresolved: top\.unresolved, scanned: top\.scanned, hasMore: top\.hasMore \}\);/, 'jamais la clé ni les releases brutes');
});

test('SEENIT-C411-004 Explorer : catégorie sous le réglage Téléchargements, fiches TMDB exactes, panne dite', async () => {
  const bundle = await build({ entryPoints: ['src/features/discover/c411TopMedia.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{ name: 'top-ports', setup(builder) {
      builder.onResolve({ filter: /shows\/tmdb$|services\/c411$|lib\/firebase$/ }, args => ({ path: args.path, namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, args => ({ contents: args.path.endsWith('tmdb')
        ? `export const tmdb={getMediaDetails:async(id,type)=>id===404?{ok:false}:{ok:true,value:{id,title:type==='movie'?'Film '+id:undefined,name:type==='tv'?'Série '+id:undefined,poster_path:'/p'+id+'.jpg',genres:[{id:18}],vote_average:7}}};`
        : args.path.endsWith('firebase') ? 'export const auth={currentUser:{uid:"u1"}};' : 'export const getC411Top=async()=>{throw new Error("unused")};' }));
    } }] });
  const module = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`) as { loadC411TopMedia: (page: number, isCurrent: () => boolean, load: () => Promise<unknown>) => Promise<{ media: Array<Record<string, unknown>>; notice: string | null; hasMore: boolean }> };
  const top = await module.loadC411TopMedia(1, () => true, async () => ({ unresolved: 2, hasMore: true, items: [
    { mediaType: 'tv', tmdbId: 1399, rank: 1, seeders: 2400, releases: 3 }, { mediaType: 'movie', tmdbId: 404, rank: 2, seeders: 900, releases: 1 }, { mediaType: 'movie', tmdbId: 550, rank: 3, seeders: 500, releases: 1 }] }));
  assert.deepEqual(top.media.map(item => [item.media_type, item.id, item.name || item.title, (item.seenitC411 as { rank: number }).rank]), [['tv', 1399, 'Série 1399', 1], ['movie', 550, 'Film 550', 3]], 'fiche introuvable écartée sans décaler les rangs');
  assert.deepEqual(top.media[0].genre_ids, [18], 'genres disponibles pour les filtres d’Explorer');
  assert.equal(top.notice, null);
  assert.equal(top.hasMore, true, 'la page suivante se charge au défilement');
  const failed = await module.loadC411TopMedia(2, () => true, async () => { throw new Error('Clé C411 refusée.'); });
  assert.equal(failed.notice, 'Clé C411 refusée.', 'une panne est dite, jamais une grille vide muette');
  assert.equal((failed as { failed?: boolean }).failed, true, 'revue Codex #917 : une page en échec n’est pas la fin du classement');
  assert.equal((await module.loadC411TopMedia(2, () => true, async () => ({ unresolved: 0, hasMore: false, items: [{ mediaType: 'movie', tmdbId: 550, rank: 1, seeders: 9, releases: 1 }] }))).media.length, 1, 'page en échec non mise en cache : Réessayer la relit');

  const screen = read('src/screens/DiscoverScreen.tsx');
  assert.match(screen, /const c411Available = useDownloadConfigStore\(state => isDownloadFeatureEnabled\(state\) && Boolean\(state\.c411ApiKey\?\.trim\(\)\)\);/);
  assert.match(screen, /if \(activeCategory === 'Top C411'\) return true;/, 'sans les seuils de popularité ni de date');
  assert.match(read('src/screens/DiscoverViewCore.tsx'), /CATEGORIES\.filter\(category => category\.id !== 'Top C411' \|\| model\.c411Available\)/);
  assert.match(read('src/features/discover/explorerHomePages.ts'), /if \(activeCategory === 'Top C411'\) \{[\s\S]{0,300}loadC411TopMedia\(page, isCurrent\)[\s\S]{0,900}hasMore: top\.hasMore, notice: page === 1 \? top\.notice : null, pageError: page > 1 && top\.failed \? top\.notice : null/);
  assert.match(screen, /const hasMore = !debouncedQuery\.trim\(\) && homeHasMore && !homePageError;/, 'pas de page suivante sautée tant que l’échec est affiché');
  assert.match(screen, /setHomePageError\(result\.pageError \?\? null\);/);
  assert.match(screen, /const retryHomePage = useCallback\(\(\) => \{\n\s+setHomePageError\(null\);\n\s+setIsLoadingMore\(true\);\n\s+setHomeRetry\(count => count \+ 1\);/, 'Réessayer relit la même page');
  assert.match(read('src/screens/DiscoverViewCore.tsx'), /model\.homePageError \? <p role="alert" className="explorer-page-error">\{model\.homePageError\}<button type="button" className="explorer-page-retry" onClick=\{model\.retryHomePage\}>Réessayer<\/button><\/p> : !hasMore/, 'jamais « Fin des résultats » après une page en échec');
  assert.match(screen, /if \(activeCategory === 'Top C411' && !qClean\) \{\n\s+list = list\.map\(\(item, index\) => item\.seenitC411 \? \{ \.\.\.item, seenitC411: \{ \.\.\.item\.seenitC411, rank: index \+ 1 \} \} : item\);/, 'rangs continus parmi les cartes affichées');
  assert.match(read('src/components/GridMediaCard.tsx'), /media\.seenitC411 \? \(/, 'rang et seeders sur la carte');
});

test('issue #915 les filtres actifs d’âge, de plateformes et de note s’appliquent au Top C411', async () => {
  const { filterRemoteSearch } = await import('../src/features/discover/searchRemoteFilters.ts');
  const top = [{ id: 1, media_type: 'movie', title: 'Adulte' }, { id: 2, media_type: 'movie', title: 'Famille' }, { id: 3, media_type: 'tv', name: 'Ailleurs' }];
  const ports = {
    ratings: async () => new Map<string, unknown>([['movie:1', { results: [{ iso_3166_1: 'FR', release_dates: [{ certification: '18' }] }] }], ['movie:2', { results: [{ iso_3166_1: 'FR', release_dates: [{ certification: 'U' }] }] }]]),
    providerIds: async (item: { id: number | string }) => Number(item.id) === 3 ? [99999] : [8],
  };
  const kept = await filterRemoteSearch(top as never, 'Tous', ['netflix'], ports);
  assert.deepEqual(kept.map(item => item.id), [1, 2], 'une plateforme non choisie est écartée');

  const pages = read('src/features/discover/explorerHomePages.ts');
  const branch = pages.slice(pages.indexOf("if (activeCategory === 'Top C411') {"), pages.indexOf("if (activeCategory === 'Personnes') {"));
  assert.match(branch, /parseMaxAgeFilter\(pegi \|\| 'Tous'\) === null && selectedPlatforms\.length === 0 \? top\.media/);
  assert.match(branch, /await filterRemoteSearch\(top\.media, pegi, selectedPlatforms, \(await import\('\.\/explorerRemoteFilterPorts'\)\)\.explorerRemoteFilterPorts\)/);
  assert.match(branch, /return \{ popular: media, trending: page === 1 \? media\.slice\(0, 10\) : \[\]/, 'les cartes et le héros affichent la liste filtrée');
  assert.match(read('src/screens/DiscoverScreen.tsx'), /if \(minRating !== 'Toutes' && \(qClean \|\| activeCategory === 'Top C411'\) && activeCategory !== 'Personnes'\)/, 'note minimale appliquée hors recherche pour le Top C411');
});
