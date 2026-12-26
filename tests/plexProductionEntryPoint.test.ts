import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

/**
 * #977 (finding Codex P1 sur PR #976) : TNR par le point d'entrée de production après la synchro terrain KO v1.4.304.
 * Le vrai `server.ts` démarre en mémoire (Firebase Admin, Vite et cron simulés), Plex est simulé au niveau HTTP, puis la
 * réponse réelle de `POST /api/plex/history` traverse le vrai transport et le vrai `performPlexSync` (résolution,
 * datation, intégrité et transactions réelles ; seuls Firestore, TMDB et les stores sont des ports).
 */
const root = process.cwd();
const realFetch = globalThis.fetch;
const DAY = 86_400_000;
const EPISODE_VIEWED_AT = Date.parse('2019-03-15T20:30:00Z');
const MOVIE_VIEWED_AT = Date.parse('2018-07-15T19:00:00Z');
const IMPORTED_AT = Date.parse('2024-01-02T10:00:00Z');
const PMS = 'https://203-0-113-7.abc.plex.direct:32400';

type Call = { url: string; method: string };
const plexCalls: Call[] = [];
const unknownCalls: string[] = [];

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
const container = (metadata: unknown[], extra: Record<string, unknown> = {}) => json({ MediaContainer: { size: metadata.length, totalSize: metadata.length, Metadata: metadata, ...extra } });
const page = (url: URL, items: unknown[]) => container(Number(url.searchParams.get('X-Plex-Container-Start') || 0) > 0 ? [] : items);

// Bibliothèque du serveur : épisode et film présents mais non vus sur ce serveur (lus ailleurs, connus du seul fil Activité).
const show = { ratingKey: '10', guid: 'plex://show/got', title: 'Game of Thrones', type: 'show', Guid: [{ id: 'tmdb://1399' }] };
const episode = { ratingKey: '11', guid: 'plex://episode/got-2x3', type: 'episode', title: 'Ce que l’on doit', grandparentTitle: 'Game of Thrones', grandparentGuid: 'plex://show/got', grandparentRatingKey: '10', parentIndex: 2, index: 3, viewCount: 0, Guid: [{ id: 'tvdb://4161693' }] };
const otherShow = { ratingKey: '20', guid: 'plex://show/dark', title: 'Dark', type: 'show', Guid: [{ id: 'tmdb://70523' }] };
const otherEpisode = { ratingKey: '21', guid: 'plex://episode/dark-1x1', type: 'episode', title: 'Secrets', grandparentTitle: 'Dark', grandparentGuid: 'plex://show/dark', grandparentRatingKey: '20', parentIndex: 1, index: 1, viewCount: 0 };
const movie = { ratingKey: '30', guid: 'plex://movie/matrix', type: 'movie', title: 'Matrix', year: 1999, viewCount: 0, Guid: [{ id: 'tmdb://603' }] };

function plexRouter(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  const method = String(init?.method || 'GET').toUpperCase();
  plexCalls.push({ url: url.href, method });
  if (url.href.startsWith('https://plex.tv/api/v2/user')) return Promise.resolve(json({ uuid: 'account-uuid' }));
  if (url.href.startsWith('https://plex.tv/api/v2/resources')) {
    return Promise.resolve(json([{ name: 'Salon', clientIdentifier: 'srv-1', provides: 'server', owned: true, accessToken: 'srv-token', connections: [{ uri: PMS, local: false, relay: false }] }]));
  }
  if (url.href === 'https://community.plex.tv/api') {
    const body = JSON.parse(String(init?.body || '{}')) as { operationName?: string };
    if (body.operationName === 'GetActivityFeed') {
      return Promise.resolve(json({ data: { activityFeed: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
        { __typename: 'ActivityWatchHistory', id: 'a1', date: new Date(EPISODE_VIEWED_AT).toISOString(), metadataItem: { id: 'm1', guid: episode.guid, type: 'episode' } },
        { __typename: 'ActivityWatchHistory', id: 'a2', date: new Date(MOVIE_VIEWED_AT).toISOString(), metadataItem: { id: 'm2', guid: movie.guid, type: 'movie' } },
        { __typename: 'ActivityWatchHistory', id: 'a3', date: new Date(MOVIE_VIEWED_AT - DAY).toISOString(), metadataItem: { id: 'm3', guid: otherEpisode.guid, type: 'episode' } },
        { __typename: 'ActivityWatchHistory', id: 'a4', date: new Date(MOVIE_VIEWED_AT - 2 * DAY).toISOString(), metadataItem: { id: 'm4', guid: 'plex://episode/absent-de-toute-bibliotheque', type: 'episode' } }
      ] } } }));
    }
    // Watch History du compte disponible mais vide : tout vient du seul fil Activité.
    return Promise.resolve(json({ data: { user: { watchHistory: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } }));
  }
  if (/^https:\/\/(?:discover|metadata)\.provider\.plex\.tv\/(?:library\/sections\/watchlist|activities|library\/metadata\/userState)/.test(url.href)) return Promise.resolve(page(url, []));
  if (url.origin === PMS) {
    if (url.pathname === '/identity') return Promise.resolve(json({ MediaContainer: { machineIdentifier: 'srv-1' } }));
    if (url.pathname === '/status/sessions/history/all') return Promise.resolve(page(url, []));
    if (url.pathname === '/library/sections') return Promise.resolve(json({ MediaContainer: { Directory: [{ key: '1', type: 'show', title: 'Séries' }, { key: '2', type: 'movie', title: 'Films' }] } }));
    if (url.pathname === '/library/sections/1/all') return Promise.resolve(url.searchParams.get('X-Plex-Container-Size') === '0' ? container([], { totalSize: 2 }) : page(url, [show, otherShow]));
    if (url.pathname === '/library/sections/1/allLeaves') return Promise.resolve(url.searchParams.get('X-Plex-Container-Size') === '0' ? container([], { totalSize: 2 }) : page(url, [episode, otherEpisode]));
    if (url.pathname === '/library/sections/2/all') return Promise.resolve(url.searchParams.get('X-Plex-Container-Size') === '0' ? container([], { totalSize: 1 }) : page(url, [movie]));
  }
  unknownCalls.push(`${method} ${url.href}`);
  return Promise.resolve(new Response('not found', { status: 404 }));
}

async function startProductionServer(): Promise<{ port: number; close: () => void }> {
  const req = createRequire(path.join(root, 'package.json'));
  const out = await build({ entryPoints: [path.join(root, 'server.ts')], bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
    plugins: [{ name: 'server-ports', setup(builder) {
      builder.onResolve({ filter: /^express$/ }, args => args.importer.endsWith('server.ts') ? { path: 'express-shim', namespace: 'p' } : undefined);
      // `dist/` n'existe pas encore quand les tests unitaires tournent en CI : la coquille PWA est hors du périmètre.
      builder.onResolve({ filter: /\/firebase-admin(\.ts)?$|^firebase-admin\/messaging$|^vite$|^node-cron$|\/staticFrontend\.ts$/ }, args => ({ path: args.path, namespace: 'p' }));
      builder.onLoad({ filter: /.*/, namespace: 'p' }, args => {
        // app.listen(3000) écoute sur un port libre local : le vrai pipeline Express (auth, JSON, gzip, CORS) est servi.
        if (args.path === 'express-shim') return { resolveDir: root, loader: 'js', contents: `const real=require('express');function w(...x){const app=real(...x);const listen=app.listen.bind(app);app.listen=(_p,_h,cb)=>{const s=listen(0,'127.0.0.1',()=>{globalThis.__seenitServer=s;if(typeof cb==='function')cb();else if(typeof _h==='function')_h()});return s};return app}Object.assign(w,real);module.exports=w;module.exports.default=w;` };
        if (args.path === 'vite') return { contents: 'export const createServer=async()=>{throw new Error("vite interdit en production")};' };
        if (args.path === 'node-cron') return { contents: 'export default {schedule:()=>({stop(){}})};' };
        if (args.path.endsWith('staticFrontend.ts')) return { contents: 'export const createSeenItFrontendRouter=()=>(_req,_res,next)=>next();' };
        if (args.path.includes('messaging')) return { contents: 'export const getMessaging=()=>({send:async()=>{}});' };
        return { contents: `const docRef=path=>({path,set:async()=>{},update:async()=>{},get:async()=>({exists:false,data:()=>undefined}),collection:c=>colRef(path+'/'+c)});
          const colRef=path=>({doc:id=>docRef(path+'/'+id),get:async()=>({docs:[],empty:true}),where(){return this},limit(){return this},orderBy(){return this}});
          export const adminAuth={verifyIdToken:async token=>{if(token!=='id-token-user-a')throw new Error('jeton invalide');return {uid:'user-a'}}};
          export const adminDb={doc:docRef,collection:colRef,batch:()=>({set(){},delete(){},update(){},commit:async()=>{}}),runTransaction:async f=>f({get:async r=>r.get(),set(){},update(){},delete(){}})};
          export const adminMessaging={send:async()=>{}};` };
      });
    } }] });
  process.env.NODE_ENV = 'production';
  process.env.TMDB_API_KEY ||= 'tmdb-test';
  process.env.TVDB_API_KEY ||= 'tvdb-test';
  const globals = globalThis as typeof globalThis & { __seenitServer?: { address: () => { port: number }; close: () => void } };
  globals.__seenitServer = undefined;
  const fn = vm.compileFunction(out.outputFiles[0].text, ['require', 'module', 'exports', '__filename', '__dirname'], { filename: path.join(root, 'server.bundle.cjs') });
  const mod = { exports: {} };
  fn(req, mod, mod.exports, path.join(root, 'server.bundle.cjs'), root);
  for (let i = 0; i < 400 && !globals.__seenitServer; i++) await new Promise(resolve => setTimeout(resolve, 25));
  const server = globals.__seenitServer;
  assert.ok(server, 'le vrai server.ts écoute');
  return { port: server.address().port, close: () => server.close() };
}

async function engineHarness(apiUrl: string) {
  const mocked = /^(?:firebase\/firestore|@capacitor\/(?:core|app))$|\/(?:lib\/firebase|shows\/tmdb|store\/(?:showsStore|syncStore|toastStore|logStore|updateStore)|lib\/(?:utils|apiAuth|seenitApi)|services\/plex|plexStorage|plexAvailability|serverConfirmedLibrary)(?:\.ts)?$/;
  const compiled = await build({ entryPoints: ['src/features/plex/plexSyncEngine.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'error',
    plugins: [{ name: 'engine-ports', setup(builder) {
      builder.onResolve({ filter: mocked }, () => ({ path: 'ports', namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ resolveDir: root, contents: `
        const p=()=>globalThis.__ports;
        export const App={addListener:async()=>({remove:async()=>{}})};
        export const auth={get currentUser(){return p().user}}; export const db={};
        export const Capacitor={isNativePlatform:()=>false,getPlatform:()=>'web'}; export const CapacitorHttp={post:async()=>{throw new Error('natif interdit')},get:async()=>{throw new Error('natif interdit')}}; export const registerPlugin=()=>({});
        export const getAuthenticatedHeaders=async h=>({...h,Authorization:'Bearer id-token-user-a'});
        export const authenticatedFetch=(url,init)=>p().fetch(url,{...init,headers:{...(init.headers||{}),Authorization:'Bearer id-token-user-a'}});
        export const resolveSeenItApiCandidates=()=>[p().apiUrl]; export const resolveSeenItApiUrl=v=>v;
        export const appLogger={info:(_s,m)=>p().logs.push(m),warn:(_s,m)=>p().logs.push(m),error:(_s,m)=>p().logs.push(m),success:(_s,m)=>p().logs.push(m)};
        export const tmdb=new Proxy({},{get:(_t,k)=>async()=>{p().tmdbCalls.push(String(k));throw new Error('TMDB interdit pour une datation seule')}});
        export const CURRENT_APP_VERSION='test';
        const path=a=>a.filter(x=>typeof x==='string').join('/');
        export const collection=(...a)=>({path:path(a)}); export const doc=(...a)=>{const s=path(a);return {path:s,id:s.split('/').pop()||'nouveau'}};
        export const onSnapshot=()=>()=>{};
        export const getDocFromServer=async r=>{const d=p().docs[r.path];return {exists:()=>!!d,data:()=>d}};
        export const runTransaction=async(_db,f)=>{const pending=[];const r=await f({get:async ref=>{const d=p().docs[ref.path];return {exists:()=>!!d,data:()=>d}},set:(ref,v,o)=>pending.push([ref.path,v,o]),update:(ref,v)=>pending.push([ref.path,v,{merge:true}]),delete:ref=>pending.push([ref.path,null])});
          for(const [k,v,o] of pending){if(v===null)delete p().docs[k];else p().docs[k]=o&&o.merge?{...(p().docs[k]||{}),...v}:v;p().committed.push(k)}return r};
        export const setDoc=async()=>{}; export const updateDoc=async()=>{}; export const getDocs=async()=>({docs:[]}); export const writeBatch=()=>({set(){},delete(){},update(){},commit:async()=>{}}); export const deleteField=()=>undefined;
        export const fetchAuthoritativeShowsForUser=async uid=>Object.entries(p().docs).filter(([k])=>k.startsWith('users/'+uid+'/shows/')).map(([,v])=>JSON.parse(JSON.stringify(v)));
        export const useShowsStore={getState:()=>({setShows(){},fetchShows:async()=>{}})};
        export const getServerConfirmedLibrary=()=>[];
        export const useSyncStore={getState:()=>({plexSyncStatus:null,plexPauseUid:null,setPlexSyncStatus(){}})};
        export const useToastStore={getState:()=>({showToast:(message,tone)=>p().toasts.push({message,tone})})}; export const openExternalUrl=()=>{};
        export const getPlexClientId=()=>'client-test';
        export const getPlexLastSyncTimestamp=()=>0; export const setPlexLastSyncTimestamp=(_u,v)=>{p().localCursor=v};
        export const getPlexResolutionCache=()=>({}); export const setPlexResolutionCache=()=>{}; export const mergePlexResolutionCaches=(a,b)=>({...a,...b}); export const compactPlexResolutionCache=v=>v;
        export const PLEX_CREDENTIALS_CLEARED_EVENT='seenit:plex-credentials-cleared'; export const getPlexUserStorageKey=()=>''; export const reconcilePlexTokenWithCloud=(_u,state)=>state.authToken||null; export const getStoredPlexToken=()=>'plex-token';
        export const getPlexMediaKey=(id,type)=>type+':'+id; export const usePlexAvailabilityStore={getState:()=>({clearCache(){},replaceUserCache:(_u,c)=>{p().availability=c}})};
      ` }));
    } }] });
  const showDoc = { id: 'got', userId: 'user-a', tmdbId: 1399, mediaType: 'tv', title: 'Game of Thrones', status: 'watching', seenEpisodes: ['2x3'], episodeRecords: { '2x3': { watchedAt: IMPORTED_AT, source: 'tvtime' } }, updatedAt: IMPORTED_AT };
  const movieDoc = { id: 'matrix', userId: 'user-a', tmdbId: 603, mediaType: 'movie', title: 'Matrix', status: 'completed', seenEpisodes: ['movie'], episodeRecords: { movie: { watchedAt: IMPORTED_AT } }, updatedAt: IMPORTED_AT };
  const ports = {
    user: { uid: 'user-a' }, apiUrl, fetch: realFetch, logs: [] as string[], toasts: [] as Array<{ message: string; tone: string }>, tmdbCalls: [] as string[], clientFetches: [] as string[],
    committed: [] as string[], localCursor: 0, availability: null as unknown,
    docs: {
      'users/user-a/settings/plex': { authToken: 'plex-token', lastSyncTimestamp: 0 },
      'users/user-a/shows/got': showDoc,
      'users/user-a/shows/matrix': movieDoc
    } as Record<string, Record<string, unknown>>
  };
  const module = { exports: {} as { performPlexSync: (options: { delta: boolean; ignoreCooldown: boolean; silent: boolean }) => Promise<{ success: boolean; error?: string }> } };
  const storage = new Map<string, string>();
  const localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, String(v)); }, removeItem: (k: string) => { storage.delete(k); }, clear: () => storage.clear(), key: () => null, length: 0 };
  vm.runInContext(compiled.outputFiles[0].text, vm.createContext({ module, __ports: ports, localStorage, console, URL, Headers, Response, AbortController, AbortSignal, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone, performance,
    fetch: async (url: string) => { ports.clientFetches.push(String(url)); throw new Error('appel Plex côté client interdit'); } }));
  return { ports, module };
}

test('SEENIT-PLEX-005 #977 une synchro complète par la vraie route de collecte date le Vu existant depuis le fil Activité, sans enrichissement provider, et valide le curseur', async () => {
  globalThis.fetch = plexRouter as typeof fetch;
  const server = await startProductionServer();
  try {
    const apiUrl = `http://127.0.0.1:${server.port}/api/plex/history`;
    const { ports, module } = await engineHarness(apiUrl);
    const result = await module.exports.performPlexSync({ delta: false, ignoreCooldown: true, silent: true });

    assert.deepEqual(unknownCalls, [], 'chaque appel Plex de la collecte est simulé');
    assert.equal(result.success, true, `synchro complète réussie : ${result.error || ''} ${ports.logs.join(' | ')}`);

    // Le fil Activité a bien été lu par la route de production, et aucune entrée n'a été enrichie par le provider.
    assert.ok(plexCalls.some(call => call.url === 'https://community.plex.tv/api' && call.method === 'POST'), 'fil Activité lu par la route');
    assert.ok(plexCalls.some(call => call.url.startsWith(`${PMS}/library/sections/1/allLeaves`)), 'bibliothèque lue par la route');
    const providerLookups = plexCalls.filter(call => /^https:\/\/(?:discover|metadata)\.provider\.plex\.tv\/library\/metadata\/(?!userState)/.test(call.url));
    assert.deepEqual(providerLookups, [], 'aucun enrichissement provider pour le fil seul');
    assert.deepEqual(plexCalls.filter(call => /\/library\/metadata\//.test(call.url) && call.url.startsWith(PMS)), [], 'aucune métadonnée PMS par entrée');
    assert.deepEqual(ports.tmdbCalls, [], 'aucune résolution TMDB : identités reprises de la bibliothèque');
    assert.deepEqual(ports.clientFetches, [], 'aucun appel Plex côté client');

    // Datation des Vus existants par la date du fil, sans propriété Plex ni nouvelle fiche.
    const got = ports.docs['users/user-a/shows/got'] as { episodeRecords: Record<string, Record<string, unknown>>; seenEpisodes: string[] };
    assert.equal(got.episodeRecords['2x3'].watchedAt, EPISODE_VIEWED_AT, 'épisode importé TV Time daté par le fil Activité');
    assert.equal(got.episodeRecords['2x3'].watchedTimeKnown, true);
    assert.equal(got.episodeRecords['2x3'].source, 'plex');
    assert.notEqual(got.episodeRecords['2x3'].plexImported, true, 'la datation ne donne pas la progression à Plex');
    assert.deepEqual(got.seenEpisodes, ['2x3'], 'aucun épisode ajouté');
    const matrix = ports.docs['users/user-a/shows/matrix'] as { episodeRecords: Record<string, Record<string, unknown>> };
    assert.equal(matrix.episodeRecords.movie.watchedAt, MOVIE_VIEWED_AT, 'film sans heure prouvée daté par le fil Activité');
    assert.equal(matrix.episodeRecords.movie.watchedTimeKnown, true);
    const showDocs = Object.keys(ports.docs).filter(key => key.startsWith('users/user-a/shows/'));
    assert.deepEqual(showDocs.sort(), ['users/user-a/shows/got', 'users/user-a/shows/matrix'], 'Dark (sans Vu SeenIt) n’est jamais créé par une datation seule');

    // Curseur validé : collecte complète, aucune identité à retenter.
    const plexSettings = ports.docs['users/user-a/settings/plex'] as { lastSyncTimestamp?: number };
    assert.ok(Number(plexSettings.lastSyncTimestamp) > 0, 'curseur cloud validé');
    assert.equal(ports.localCursor, plexSettings.lastSyncTimestamp, 'curseur local identique au curseur cloud');
    assert.doesNotMatch(ports.logs.join('\n'), /Curseur conservé|Série inconnue|Non résolu/);
    assert.ok(!ports.toasts.some(toast => /incompl/i.test(toast.message)));
  } finally {
    server.close();
    globalThis.fetch = realFetch;
  }
});

test('SEENIT-PLEX-004 #1158 la demande d’arrêt du compte ferme la collecte Plex en cours côté serveur', async () => {
  const pending: Array<{ url: string; signal?: AbortSignal | null }> = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
    // Plex ne répond jamais : seule l'annulation de la collecte libère la requête.
    pending.push({ url, signal: init?.signal });
    return new Promise<Response>((_resolve, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (init?.signal?.aborted) abort();
      else init?.signal?.addEventListener('abort', abort, { once: true });
    });
  }) as typeof fetch;
  const server = await startProductionServer();
  try {
    const base = `http://127.0.0.1:${server.port}/api/plex/history`;
    const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer id-token-user-a' };
    const cancel = async (syncId: string) => (await (await realFetch(`${base}/cancel`, { method: 'POST', headers: auth, body: JSON.stringify({ syncId }) })).json()) as { cancelled: boolean };
    // Revue Codex #1160 : un arrêt arrivé avant l'enregistrement de la collecte l'arrête dès son départ (état serveur vierge).
    assert.equal((await cancel('sync-1158-early')).cancelled, false);
    const earlyCollect = realFetch(base, { method: 'POST', headers: { ...auth, 'X-Plex-Token': 'plex-token' }, body: JSON.stringify({ clientId: 'c', delta: true, syncId: 'sync-1158-early' }) }).then(response => response.text());
    const earlyOutcome = await Promise.race([earlyCollect.then(() => 'terminée'), new Promise(resolve => setTimeout(() => resolve('toujours en cours'), 2_000))]);
    assert.equal(earlyOutcome, 'terminée', 'la collecte annulée d’avance ne tourne pas jusqu’à son délai');
    assert.ok(pending.every(call => call.signal?.aborted), 'la collecte annulée d’avance ne garde aucun appel Plex ouvert');
    pending.length = 0;

    const collect = realFetch(base, { method: 'POST', headers: { ...auth, 'X-Plex-Token': 'plex-token' }, body: JSON.stringify({ clientId: 'c', delta: true, syncId: 'sync-1158-server' }) });
    for (let i = 0; i < 200 && pending.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(pending.length > 0, 'la collecte interroge Plex');

    assert.equal((await cancel('sync-autre-collecte')).cancelled, false, 'un autre syncId ne coupe rien');
    assert.ok(pending.every(call => !call.signal?.aborted), 'la collecte continue tant que son syncId n’est pas visé');
    assert.equal((await cancel('sync-1158-server')).cancelled, true);
    await collect;
    assert.ok(pending.every(call => call.signal?.aborted), 'chaque appel Plex en cours est fermé');
    const callsAfterCancel = pending.length;
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(pending.length, callsAfterCancel, 'aucun nouvel appel Plex après l’arrêt');
    assert.equal((await cancel('sync-1158-server')).cancelled, false, 'la collecte terminée n’est plus référencée');

  } finally {
    server.close();
    globalThis.fetch = realFetch;
  }
});

test('SEENIT-PLEX-012 #1220 une rapide n’attend un serveur éteint qu’une fois, lit l’état vu en parallèle et n’enrichit pas les lectures déjà connues', async () => {
  const OFF = ['https://203-0-113-8.off.plex.direct:32400', 'https://203-0-113-9.off.plex.direct:32400'];
  const SINCE = Date.parse('2026-12-20T10:00:00Z');
  const seconds = (ms: number) => Math.floor(ms / 1000);
  const calls: Array<{ url: string; beforeTimeout: boolean }> = [];
  let timedOut = false;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    calls.push({ url: url.href, beforeTimeout: !timedOut });
    if (OFF.includes(url.origin)) {
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => { timedOut = true; reject(new Error('timeout')); }, { once: true }));
    }
    if (url.href.startsWith('https://plex.tv/api/v2/resources')) return Promise.resolve(json([
      { name: 'Éteint', clientIdentifier: 'srv-off', provides: 'server', owned: false, presence: false, accessToken: 't', connections: OFF.map(uri => ({ uri, local: false, relay: false })) },
      { name: 'Salon', clientIdentifier: 'srv-1', provides: 'server', owned: true, presence: true, accessToken: 'srv-token', connections: [{ uri: PMS, local: false, relay: false }] }
    ]));
    if (url.origin === PMS && url.pathname === '/status/sessions/history/all') return Promise.resolve(page(url, [
      { type: 'movie', title: 'Nouveau', ratingKey: '90', viewedAt: seconds(SINCE) + 60, accountID: 1 },
      { type: 'movie', title: 'Déjà connu', ratingKey: '91', viewedAt: seconds(SINCE) - 60, accountID: 1 }
    ]));
    if (url.origin === PMS && url.pathname.startsWith('/library/metadata/')) return Promise.resolve(container([{ type: 'movie', ratingKey: '90', title: 'Nouveau', Guid: [{ id: 'tmdb://603' }] }]));
    return plexRouter(input, init);
  }) as typeof fetch;
  const server = await startProductionServer();
  try {
    const response = await realFetch(`http://127.0.0.1:${server.port}/api/plex/history`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer id-token-user-a', 'X-Plex-Token': 'plex-token' }, body: JSON.stringify({ clientId: 'c', delta: true, since: SINCE }) });
    const body = await response.json() as { history: Array<{ title: string }>; integrity: { collectionComplete: boolean; skippedServers: Array<{ name: string; reason: string }> } };

    assert.deepEqual(body.history.map(item => item.title), ['Nouveau']);
    assert.equal(body.integrity.collectionComplete, true);
    assert.deepEqual(body.integrity.skippedServers.map(entry => [entry.name, entry.reason]), [['Éteint', 'hors ligne ou délai dépassé']]);
    const offCalls = calls.filter(call => OFF.some(uri => call.url.startsWith(uri)));
    assert.ok(offCalls.length > 0 && offCalls.every(call => call.url.endsWith('/identity')), 'rien d’autre qu’une sonde vers le serveur éteint');
    assert.ok(offCalls.every(call => call.beforeTimeout), 'un seul délai : aucune sonde ne part après la première expiration');
    const metadata = calls.filter(call => call.url.startsWith(`${PMS}/library/metadata/`)).map(call => new URL(call.url).pathname);
    assert.deepEqual(metadata, ['/library/metadata/90'], 'la lecture antérieure au curseur n’est jamais enrichie');
    // La liste des serveurs est demandée deux fois dès le départ : par la collecte et par la lecture de l'état vu.
    const resources = calls.filter(call => call.url.startsWith('https://plex.tv/api/v2/resources'));
    assert.equal(resources.length, 2);
    assert.ok(resources.every(call => call.beforeTimeout), 'l’état vu part avec la collecte, pas après elle');
  } finally {
    server.close();
    globalThis.fetch = realFetch;
  }
});

test('SEENIT-PROFILE-008 #1234 chaque lecture de l’historique Plex d’un film déjà vu devient un visionnage, une seule fois', async () => {
  const seconds = (ms: number) => Math.floor(ms / 1000);
  const FIRST = Date.parse('2025-02-01T20:00:00Z'), SECOND = Date.parse('2026-03-10T21:00:00Z'), THIRD = Date.parse('2026-12-25T21:30:00Z');
  const play = (at: number) => ({ type: 'movie', title: 'Matrix', ratingKey: '30', guid: movie.guid, Guid: movie.Guid, viewedAt: seconds(at), accountID: 1 });
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === PMS && url.pathname === '/status/sessions/history/all') return Promise.resolve(page(url, [play(THIRD), play(SECOND), play(FIRST)]));
    // `lastViewedAt` d'une bibliothèque : l'instant d'un marquage, jamais un revisionnage.
    if (url.origin === PMS && url.pathname === '/library/sections/2/all' && url.searchParams.get('X-Plex-Container-Size') !== '0') return Promise.resolve(page(url, [{ ...movie, viewCount: 3, lastViewedAt: seconds(THIRD + 3 * DAY) }]));
    return plexRouter(input, init);
  }) as typeof fetch;
  const server = await startProductionServer();
  try {
    const { ports, module } = await engineHarness(`http://127.0.0.1:${server.port}/api/plex/history`);
    const path = 'users/user-a/shows/matrix';
    ports.docs[path] = { ...ports.docs[path], episodeRecords: { movie: { watchedAt: SECOND, watchedTimeKnown: true, source: 'plex', plexImported: true, rating: 9 } } };
    const run = async () => {
      ports.docs['users/user-a/settings/plex'] = { authToken: 'plex-token', lastSyncTimestamp: 0 };
      const result = await module.exports.performPlexSync({ delta: false, ignoreCooldown: true, silent: true });
      assert.equal(result.success, true, `${result.error || ''} ${ports.logs.join(' | ')}`);
      return JSON.parse(JSON.stringify(ports.docs[path])) as { status: string; seenEpisodes: string[]; lastWatchedAt: number; episodeRecords: Record<string, unknown>; pastViewings: Record<string, Array<{ watchedAt: number }>> };
    };
    const after = await run();
    assert.deepEqual(after.episodeRecords.movie, { watchedAt: THIRD, watchedTimeKnown: true, source: 'plex', plexImported: true, rating: 9 }, 'le plus récent devient le visionnage courant');
    assert.deepEqual(after.pastViewings.movie.map(viewing => viewing.watchedAt), [SECOND, FIRST]);
    assert.deepEqual([after.seenEpisodes, after.status, after.lastWatchedAt], [['movie'], 'completed', THIRD]);
    assert.deepEqual((await run()).pastViewings, after.pastViewings, 'une seconde synchro complète n’ajoute rien');
  } finally {
    server.close();
    globalThis.fetch = realFetch;
  }
});
