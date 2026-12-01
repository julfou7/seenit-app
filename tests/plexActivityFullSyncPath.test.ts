import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import {
  buildPlexActivityDatingItems,
  buildPlexLibraryIdentity,
  collectPlexActivityDates,
  collectPlexActivityEvents,
  type PlexActivityDate,
  type PlexActivityEvent
} from '../src/features/plex/plexAccountHistory.ts';
import {
  buildPlexAccountActivityEntries,
  createPlexHistoryEnricher,
  normalizePlexHistoryEntry,
  reconcilePlexFullSyncSources,
  type PlexNormalizedHistoryItem,
  type PlexRawItem,
  type PlexSyncEntry
} from '../src/features/runtime/plexHistoryPipeline.ts';

/**
 * #977 (revue Codex #976, AGENTS.md « terrain KO ») : après la synchro terrain KO de la v1.4.304, un TNR traverse le
 * raccordement réel collecte → réconciliation → enrichissement → normalisation → `performPlexSync`, avec des fournisseurs
 * simulés. Il vérifie la datation d'un Vu SeenIt existant, l'absence d'appel provider pour le fil Activité seul et la
 * validation du curseur.
 */

const POI_DATE = Date.parse('2019-03-02T21:04:05.000Z'); // Person of Interest 1x2, lu sur le serveur d'un ami.
const COCO_DATE = Date.parse('2018-07-15T00:13:16.000Z'); // Coco, présent non vu sur ce serveur.
const GONE_DATE = Date.parse('2020-07-01T20:00:00.000Z'); // Épisode absent de toute bibliothèque : écarté.
const CURSOR = Date.parse('2026-11-30T19:00:00.000Z');

/** Pages du fil Activité telles que renvoyées par la GraphQL Plex (fournisseur simulé). */
const ACTIVITY_PAGES = [
  { data: { activityFeed: { nodes: [
    { __typename: 'ActivityWatchHistory', date: new Date(POI_DATE).toISOString(), metadataItem: { guid: 'plex://episode/poi-1x2', type: 'episode' } },
    { __typename: 'ActivityWatchHistory', date: new Date(GONE_DATE).toISOString(), metadataItem: { guid: 'plex://episode/gone', type: 'episode' } }
  ], pageInfo: { hasNextPage: true, endCursor: 'p2' } } } },
  { data: { activityFeed: { nodes: [
    { __typename: 'ActivityWatchHistory', date: new Date(COCO_DATE).toISOString(), metadataItem: { guid: 'plex://movie/coco', type: 'movie' } }
  ], pageInfo: { hasNextPage: false, endCursor: null } } } }
];

/** Films et épisodes lus par le scan des bibliothèques (non vus sur ce serveur : `viewCount` 0). */
const LIBRARY_EPISODE = { type: 'episode', guid: 'plex://episode/poi-1x2', Guid: [{ id: 'tvdb://4242' }], title: 'Ghosts', parentIndex: 1, index: 2,
  grandparentTitle: 'Person of Interest', grandparentGuid: 'plex://show/poi', viewCount: 0, lastViewedAt: 1 };
const LIBRARY_MOVIE = { type: 'movie', guid: 'plex://movie/coco', Guid: [{ id: 'tmdb://354912' }], title: 'Coco', year: 2017, viewCount: 0, lastViewedAt: 1 };

/** Partie backend : les mêmes fonctions que la route `/api/plex/history`, dans le même ordre, avec un provider espion. */
async function collectFullSyncHistory() {
  const dates = new Map<string, PlexActivityDate>();
  const events: PlexActivityEvent[] = [];
  for (const page of ACTIVITY_PAGES) { collectPlexActivityDates(dates, page); collectPlexActivityEvents(events, page); }
  const watchHistoryItems: PlexRawItem[] = []; // Le Watch History ne connaît aucune de ces lectures anciennes.
  const activityItems = buildPlexActivityDatingItems(watchHistoryItems, dates) as PlexRawItem[];

  const libraryGuids = new Set<string>([LIBRARY_EPISODE.guid, LIBRARY_MOVIE.guid]);
  const libraryIdentityByGuid = new Map<string, PlexRawItem>([
    [LIBRARY_EPISODE.guid, buildPlexLibraryIdentity(LIBRARY_EPISODE, 'episode', 1411)],
    [LIBRARY_MOVIE.guid, buildPlexLibraryIdentity(LIBRARY_MOVIE, 'movie')]
  ]);
  const reconciled = reconcilePlexFullSyncSources(buildPlexAccountActivityEntries(activityItems), { libraryGuids, libraryIdentityByGuid, activityEvents: events });

  const providerCalls: unknown[] = [];
  const enrich = createPlexHistoryEnricher({
    fetchProviderMetadata: async guid => { providerCalls.push(guid); return { guid, viewCount: 1, lastViewedAt: Date.now() / 1000 }; },
    fetchProviderUserState: async guid => { providerCalls.push(guid); return { viewCount: 1 }; },
    fetchServerMetadata: async (_entry, key) => { providerCalls.push(key); return null; }
  });
  const enriched: PlexSyncEntry[] = [];
  for (const entry of reconciled.entries) enriched.push(await enrich(entry));
  const history = enriched.map(entry => normalizePlexHistoryEntry(entry, { delta: false })).filter((item): item is PlexNormalizedHistoryItem => item !== null);
  return { reconciled, enrich, providerCalls, history, events };
}

test('SEENIT-PLEX-005 #977 backend : le fil Activité seul traverse la réconciliation et la normalisation sans aucun appel provider', async () => {
  const { reconciled, enrich, providerCalls, history } = await collectFullSyncHistory();
  assert.equal(reconciled.activityDropped, 1, 'sans identité de bibliothèque, l’entrée est écartée');
  assert.equal(reconciled.datingOnly, 2, 'présentes non vues : datation seule');
  assert.deepEqual(providerCalls, [], 'aucun appel provider ni serveur pour le fil Activité seul');

  const poi = history.find(item => item.guid === 'plex://episode/poi-1x2');
  assert.ok(poi, 'l’épisode est normalisé pour l’app');
  assert.equal(poi.type, 'episode');
  assert.equal(poi.parentIndex, 1); assert.equal(poi.index, 2);
  assert.deepEqual(poi.grandparentGuids, ['tmdb://1411'], 'TMDB de la série repris de la bibliothèque');
  assert.equal(poi.viewedAt, POI_DATE, 'la date du fil, jamais le lastViewedAt de la bibliothèque');
  assert.equal(poi.viewedAtKnown, true);
  assert.equal(poi.datingOnly, true);
  assert.equal(poi.sourceKind, 'account-history');
  const coco = history.find(item => item.guid === 'plex://movie/coco');
  assert.equal(coco?.viewedAt, COCO_DATE);
  assert.equal(coco?.datingOnly, true);
  assert.equal(history.length, 2);

  // Cas voisin : une entrée du Watch History (pas du fil seul) passe bien par le provider espion.
  await enrich({ raw: { guid: 'plex://movie/recent', type: 'movie', viewedAt: CURSOR }, source: 'Plex Account Watch History', sourceKind: 'account-history' });
  assert.ok(providerCalls.includes('plex://movie/recent'), 'le provider espion voit bien les autres entrées du compte');
});

test('SEENIT-PLEX-005 #977 la route de production appelle ces mêmes fonctions, dans cet ordre', () => {
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const steps = [
    'allRawItems.push(...buildPlexAccountActivityEntries(accountHistory.activityItems));',
    'const reconciled = reconcilePlexFullSyncSources(allRawItems, { libraryGuids: currentLibraryGuids, libraryIdentityByGuid, activityEvents: accountActivityEvents });',
    'const enrichEntry = createPlexHistoryEnricher({ fetchProviderMetadata, fetchProviderUserState, fetchServerMetadata });',
    'const enriched = await enrichEntry(entry);',
    'const normalized = normalizePlexHistoryEntry(entry, { delta, since });'
  ];
  const positions = steps.map(step => server.indexOf(step));
  positions.forEach((position, index) => assert.ok(position > 0, `raccordement absent : ${steps[index]}`));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'ordre collecte → réconciliation → enrichissement → normalisation');
  assert.equal((server.match(/libraryIdentityByGuid\.set\(/g) || []).length, 2, 'films et épisodes de bibliothèque alimentent l’identité');
});

type Show = { id: string; tmdbId: number; mediaType: string; title: string; seenEpisodes: string[]; episodeRecords: Record<string, { watchedAt: number; source?: string; watchedTimeKnown?: boolean }> };

/** Partie app : le vrai `performPlexSync` (résolution, datation, commit, curseur), Firestore et TMDB simulés. */
async function runClientSync(history: PlexNormalizedHistoryItem[], shows: Show[]) {
  const compiled = await build({ entryPoints: ['src/features/plex/plexSyncEngine.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent',
    plugins: [{ name: 'full-sync-ports', setup(builder) {
      builder.onResolve({ filter: /^(?:firebase\/firestore|@capacitor\/(?:core|app))$|\/(?:firebase|tmdb|showsStore|syncStore|toastStore|logStore|updateStore|utils|plex|apiAuth|seenitApi|plexHistoryTransport|plexStorage|plexAvailability)(?:\.ts)?$/ }, () => ({ path: 'ports', namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ contents: `
        const p=()=>globalThis.__ports;
        export const App={addListener:async()=>({remove:async()=>{}})};
        export const Capacitor={isNativePlatform:()=>false};export const CapacitorHttp={post:async()=>{throw new Error('réseau interdit')}};export const registerPlugin=()=>({});
        export const auth={get currentUser(){return p().user}};export const db={};
        export const collection=(...args)=>({path:args.slice(1).join('/')});export const doc=(...args)=>({path:args.slice(1).join('/'),id:String(args[args.length-1])});
        export const onSnapshot=()=>()=>{};export const getDocs=async()=>({docs:[]});export const writeBatch=()=>{throw new Error('écriture par lot inattendue')};export const deleteField=()=>undefined;
        export const getDocFromServer=async()=>({exists:()=>true,data:()=>({authToken:'opaque-plex',lastSyncTimestamp:0})});
        export const setDoc=async()=>{};export const updateDoc=async()=>{};
        export const runTransaction=async(_db,fn)=>fn({
          get:async ref=>{const show=p().shows.find(s=>ref.path.endsWith('/shows/'+s.id));return {exists:()=>Boolean(show),data:()=>show&&JSON.parse(JSON.stringify(show))}},
          set:(ref,data)=>{p().writes.push({path:ref.path,data})},update:(ref,data)=>{p().writes.push({path:ref.path,data})},delete:ref=>{p().deletes.push(ref.path)}});
        export const tmdb=new Proxy({},{get:()=>async()=>{p().tmdbCalls++;return null}});
        export const fetchAuthoritativeShowsForUser=async()=>JSON.parse(JSON.stringify(p().shows));
        export const useShowsStore={getState:()=>({setShows:()=>{},fetchShows:async()=>{},shows:[]})};
        export const useSyncStore={getState:()=>({plexSyncStatus:null,plexPauseUid:null,setPlexSyncStatus:()=>{}})};
        export const useToastStore={getState:()=>({showToast:()=>{}})};
        export const appLogger={info:(_s,m)=>p().logs.push(m),warn:(_s,m)=>p().logs.push(m),error:(_s,m)=>p().logs.push(m),success:(_s,m)=>p().logs.push(m)};
        export const CURRENT_APP_VERSION='1.4.400';export const openExternalUrl=()=>{};export const getPlexClientId=()=>'client';
        export const authenticatedFetch=async()=>{throw new Error('réseau interdit')};export const getAuthenticatedHeaders=async()=>({});
        export const resolveSeenItApiCandidates=()=>[];export const resolveSeenItApiUrl=value=>value;export const isSeenItApiRequest=()=>true;
        export const fetchPlexHistoryData=async(_uid,_token,_client,delta)=>{p().collects.push(delta);return p().plexData};
        export const getStoredPlexToken=()=>'opaque-plex';export const getStoredPlexUsername=()=>'';export const storePlexCredentials=()=>{};
        export const getPlexLastSyncTimestamp=()=>0;export const setPlexLastSyncTimestamp=(_uid,value)=>{p().cursorWrites.push(value)};
        export const getPlexResolutionCache=()=>({});export const setPlexResolutionCache=()=>{};export const getPlexUserStorageKey=()=>'k';
        export const mergePlexResolutionCaches=(a,b)=>({...a,...b});export const compactPlexResolutionCache=value=>value;
        export const getPlexMediaKey=(id,type)=>type+':'+id;export const usePlexAvailabilityStore={getState:()=>({replaceUserCache:()=>{}})};
      ` }));
    } }]
  });
  const ports = {
    user: { uid: 'julian' }, shows, writes: [] as Array<{ path: string; data: Show }>, deletes: [] as string[], cursorWrites: [] as number[],
    collects: [] as boolean[], logs: [] as string[], tmdbCalls: 0,
    plexData: { history, watchlist: [], libraryAvailability: [], libraryWatchStates: [], visitedSources: [], cursor: CURSOR,
      integrity: { collectionComplete: true, watchlistCollectionComplete: false, libraryInventoryScanSucceeded: false, syncedServers: [], skippedServers: [] },
      stats: { plexAccountHistoryItems: 0, plexAccountActivityItems: 3, plexAccountHistoryDatingOnly: 2, plexAccountHistoryMode: 'dated' } }
  };
  const module = { exports: {} as { performPlexSync: (options: { delta: boolean; silent: boolean; ignoreCooldown: boolean }) => Promise<{ success: boolean; error?: string }> } };
  const memory = new Map<string, string>();
  // Horloge qui dépasse toujours le budget de frame : chaque boucle cède le fil, comme sur une CI lente, sans dépendre du temps réel.
  const clock = { now: (() => { let t = 0; return () => (t += 10); })() };
  vm.runInContext(compiled.outputFiles[0].text, vm.createContext({ module, __ports: ports, console, performance: clock,
    localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); }, removeItem: (key: string) => { memory.delete(key); } },
    // Un délai nul (cession de frame, yieldToFrame) s'exécute ; les délais d'affichage (effacement du statut) sont ignorés.
    setTimeout: (callback: () => void, delay?: number) => (delay ? 0 : setTimeout(callback, 0)), clearTimeout() {}, requestAnimationFrame: (callback: () => void) => { callback(); return 0; }
  }));
  const result = await module.exports.performPlexSync({ delta: false, silent: true, ignoreCooldown: true });
  return { result, ports };
}

test('SEENIT-PLEX-005 #977 de bout en bout : le fil Activité date le Vu SeenIt existant et la synchro complète valide le curseur', async () => {
  const { history } = await collectFullSyncHistory();
  const shows: Show[] = [
    { id: 'poi', tmdbId: 1411, mediaType: 'tv', title: 'Person of Interest', seenEpisodes: ['1x2'], episodeRecords: { '1x2': { watchedAt: 1, source: 'tvtime' } } },
    { id: 'coco', tmdbId: 354912, mediaType: 'movie', title: 'Coco', seenEpisodes: ['movie'], episodeRecords: { movie: { watchedAt: 9, watchedTimeKnown: true, source: 'seenit' } } }
  ];
  const { result, ports } = await runClientSync(history, shows);

  assert.equal(result.success, true, result.error);
  assert.deepEqual(ports.collects, [false], 'une seule collecte complète');
  assert.deepEqual(ports.cursorWrites, [CURSOR], 'curseur validé : aucune identité à retenter');
  assert.ok(!ports.logs.some(line => /nouvel essai|Curseur conservé|Non résolu|Série inconnue/.test(line)), ports.logs.join('\n'));
  assert.equal(ports.tmdbCalls, 0, 'TMDB du GUID trouvé dans la bibliothèque locale, sans résolution');

  const poi = ports.writes.find(write => write.path.endsWith('/shows/poi'))?.data;
  assert.equal(poi?.episodeRecords['1x2'].watchedAt, POI_DATE, 'le Vu importé de TV Time reçoit la date réelle du fil');
  assert.equal(poi?.episodeRecords['1x2'].watchedTimeKnown, true);
  assert.deepEqual([...(poi?.seenEpisodes || [])], ['1x2'], 'aucun Vu créé ou retiré');
  assert.equal(ports.writes.some(write => write.path.endsWith('/shows/coco')), false, 'un Vu SeenIt à l’heure prouvée ne bouge pas');
  assert.deepEqual(ports.deletes, []);
  assert.ok(ports.logs.some(line => /1 Vu daté\(s\) par Plex/.test(line)), ports.logs.join('\n'));
});

test('SEENIT-PLEX-005 #977 de bout en bout : une datation seule sans Vu SeenIt ne crée rien et ne bloque pas le curseur', async () => {
  const { history } = await collectFullSyncHistory();
  const { result, ports } = await runClientSync(history, []);
  assert.equal(result.success, true, result.error);
  assert.deepEqual(ports.cursorWrites, [CURSOR], 'la datation seule n’est jamais une identité à retenter');
  assert.deepEqual(ports.writes.filter(write => write.path.includes('/shows/')), [], 'aucun média créé par le fil Activité');
  assert.equal(ports.tmdbCalls, 0, 'sans Vu local, pas de résolution TMDB');
  assert.ok(ports.logs.some(line => /2 datation\(s\) seule\(s\) sans Vu SeenIt à dater/.test(line)), ports.logs.join('\n'));
});
