import { mergePlexProgressMutation } from '../src/features/plex/plexProgressMerge.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import vm from 'node:vm';
import type { Show } from '../src/types.ts';
import { buildSeriesSeasonProgress } from '../src/features/watchlist/seriesCardPresentation.ts';

test('SEENIT-UX-014 les deux synchronisations conservent la finale avant de supprimer le cache saison', async () => {
  const bundle = await build({
    entryPoints: ['src/hooks/useDetailsSyncWorker.ts'], bundle: true, write: false, platform: 'node', format: 'cjs',
    plugins: [{ name: 'details-sync-ports', setup(builder) {
      builder.onResolve({ filter: /^(?:react|firebase\/firestore)$|\/(?:firebase|tmdb|utils|syncStore|showsStore|syncPlex|jellyfinSyncEngine|plexStorage|logStore)$/ }, args => ({ path: args.path.split('/').at(-1)!, namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ contents: `
        const p=()=>globalThis.__ports;
        export const appLogger={warn:()=>{},info:()=>{},error:()=>{}}; export const useEffect=()=>{}; export const useRef=()=>({current:null});
        export const db={};export const auth={currentUser:{uid:'fixture'}};export const sendNativeNotification=()=>{};
        export const doc=(...args)=>args;export const collection=(...args)=>args;
        export const getDoc=async()=>({exists:()=>true,id:'series',data:()=>p().show});
        export const getDocs=async()=>({empty:false,docs:[{id:'series',data:()=>p().show}]});
        export const updateDoc=async(_ref,value)=>p().writes.push(value);export const addDoc=async(_ref,value)=>{(p().news||[]).push(value);};export const setDoc=async(_ref,value)=>{(p().news||[]).push(value);};export const deleteField=()=>null;
        export const tmdb={getShowDetails:async()=>({ok:true,value:p().details}),getMediaDetails:async()=>({ok:true,value:p().details}),getSeasonDetails:async()=>p().seasonFailure?({ok:false,error:new Error("503")}):({ok:true,value:p().season})};
        export const useSyncStore={getState:()=>({setSyncStatus:()=>{},setQuotaExceeded:()=>{},resetQuotaError:()=>{},isQuotaExceeded:false})};
        export const useShowsStore={getState:()=>({shows:[p().show],updateShowOptimistic:()=>{}})};
        export const performJellyfinSync=async()=>{};
        export const performPlexSync=async()=>{}; export const getPlexLastSyncTimestamp=()=>0;export const getStoredPlexToken=()=>null;
        export const getTodayStr=()=>'2026-10-21';export const computeAutoArchiveStatus=()=>false;
        export const getNextEpisodeNumber=()=>({season:1,episode:1,episodeData:p().season.episodes[0]});
      ` }));
    } }],
  });
  const show: Show = { id: 'series', userId: 'fixture', tmdbId: 42, title: 'Finale réelle', mediaType: 'tv',
    posterPath: null, backdropPath: null, status: 'watching', isArchived: false, createdAt: 1, updatedAt: 1,
    seenEpisodes: [], episodeRecords: {}, firstAirDate: '2026-09-01' };
  const ports = { show, seasonFailure:false, writes: [] as Array<Record<string, unknown>>,
    details: { status: 'Returning Series', seasons: [{ season_number: 1, episode_count: 4 }], number_of_episodes: 4 },
    season: { season_number: 1, episodes: Array.from({ length: 4 }, (_, index) => ({ episode_number: index + 1, air_date: '2026-09-01', episode_type: index === 3 ? 'finale' : 'standard' })) },
  };
  const module = { exports: {} as { syncSingleItem: (id: string, silent: boolean) => Promise<{ success: boolean }>; performDetailsSync: (force: boolean) => Promise<{ success: boolean }> } };
  const context = vm.createContext({ module, __ports: ports, console: { log() {}, warn() {}, error() {} }, setTimeout: (callback: () => void) => { callback(); return 1; }, clearTimeout() {} });
  vm.runInContext(bundle.outputFiles[0].text, context);
  for (const total of [4, 10, 0]) {
    ports.details.seasons[0].episode_count = total;
    ports.season.episodes[3].episode_type = total === 4 ? 'finale' : 'standard';
    for (const invoke of [() => module.exports.syncSingleItem('series', true), () => module.exports.performDetailsSync(true)]) {
      ports.writes.length = 0;
      assert.equal((await invoke()).success, true);
      const payload = ports.writes.find(value => value.seasonsCache === null);
      assert.ok(payload, 'la synchronisation de production a écrit les détails et supprimé le cache');
      const refreshed = { ...show, ...JSON.parse(JSON.stringify(payload)) } as Show;
      assert.equal(refreshed.seasonProgress?.['1']?.last_known_episode_type, total === 4 ? 'finale' : 'standard');
      assert.equal(refreshed.seasonProgress?.['1']?.episode_count, total || null);
      assert.equal(refreshed.nextEpisodeToWatch?.season_total_unknown, total === 0);
      const watch = buildSeriesSeasonProgress(refreshed, refreshed.nextEpisodeToWatch, 'watch', '2026-10-21');
      const history = buildSeriesSeasonProgress({ ...refreshed, nextEpisodeToWatch: null }, { season_number: 1, episode_number: 2 }, 'history', '2026-10-21');
      assert.equal(watch.unknownTail, total === 0);
      assert.equal(history.totalUnknown, total === 0);
      assert.equal(watch.label, `S1 · 0/${total || '?'}`);
      assert.equal(history.label, watch.label, 'le total survit au nettoyage du cache et à l’absence de reprise');
    }
  }
  // Le compte positif d'une liste partielle TMDB ne confirme pas sa taille finale.
  ports.details.seasons[0].episode_count = 4;
  ports.season.episodes[3].episode_type = 'standard';
  ports.season.episodes[3].air_date = '';
  for (const invoke of [() => module.exports.syncSingleItem('series', true), () => module.exports.performDetailsSync(true)]) {
    ports.writes.length = 0;
    await invoke();
    const partial = ports.writes.find(value => value.seasonProgress);
    assert.ok(partial);
    const refreshed = { ...show, ...JSON.parse(JSON.stringify(partial)) } as Show;
    assert.equal(refreshed.seasonProgress?.['1'].episode_count, 4);
    assert.equal(buildSeriesSeasonProgress(refreshed, { ...refreshed.nextEpisodeToWatch, episode_count: 4, season_total_unknown: false }, 'watch', '2026-10-23').unknownTail, false, 'la synchronisation garde un total TMDB explicite malgré une date manquante');
  }
  const originalEpisodes = ports.season.episodes;
  ports.details.seasons[0].episode_count = 1;
  ports.season.episodes = [{episode_number:1,air_date:'2026-12-26',episode_type:'standard'}];
  for (const invoke of [() => module.exports.syncSingleItem('series', true), () => module.exports.performDetailsSync(true)]) {
    ports.writes.length = 0; await invoke();
    const patch = ports.writes.find(value=>value.seasonProgress);
    const refreshed = {...show,...JSON.parse(JSON.stringify(patch))} as Show;
    assert.equal(refreshed.seasonProgress?.['1'].episode_count,null,'Harry Potter : la vraie synchronisation ne confirme pas un placeholder1');
    assert.equal(buildSeriesSeasonProgress(refreshed,{season_number:1,episode_number:1},'upcoming','2026-10-24').unknownTail,true);
  }
  ports.season.episodes = originalEpisodes;
  // Terrain221: a valid v3 unknown proof was skipped forever after a past release.
  ports.details.seasons[0].episode_count = 6;
  ports.show = { ...show, isSynced:true, lastSyncedAt:Date.now(), nextEpisodeToWatch:{season_number:1,episode_number:2,air_date:'2026-01-01'}, seasonProgress:{'1':{
    total_evidence_version:3,season_number:1,episode_count:null,known_episodes_in_season:6,season_total_unknown:true,last_season_number:1,last_known_episode_type:'standard',last_known_episode_air_date:null,
  }} } as Show;
  ports.writes.length=0;
  await module.exports.performDetailsSync(false);
  const terrainRepair=ports.writes.find(value=>value.seasonProgress);
  assert.ok(terrainRepair,'Knight: la vraie synchronisation automatique doit revisiter une preuve v3 inconnue figée');
  const terrainShow={...ports.show,...JSON.parse(JSON.stringify(terrainRepair))};
  assert.equal(buildSeriesSeasonProgress(terrainShow,terrainShow.nextEpisodeToWatch,'watch','2026-10-24').totalUnknown,false);
  ports.show=terrainShow;ports.writes.length=0;
  await module.exports.performDetailsSync(false);
  assert.equal(ports.writes.length,0,'aucune boucle après réparation');
  // Terrain222 : Plex démarre AVANT le worker, mais sa transaction termine APRÈS.
  for (const title of ['A Knight of the Seven Kingdoms', 'The Madison', 'Série voisine']) {
    const baseline = { ...show, title, seasonProgress: { '1': { total_evidence_version: 3, total_checked_at: Date.now(), season_number: 1, episode_count: null, known_episodes_in_season: 6, season_total_unknown: true, last_season_number: 1, last_known_episode_type: 'standard', last_known_episode_air_date: null } } } as Show;
    ports.show = baseline; ports.writes.length = 0;
    await module.exports.performDetailsSync(false);
    const payload = ports.writes.find(value => value.seasonProgress);
    assert.ok(payload, 'une preuve v3 inconnue potentiellement écrasée est relue une seule fois');
    const committed = { ...baseline, ...JSON.parse(JSON.stringify(payload)) } as Show;
    const plexCandidate = { ...baseline, seenEpisodes: ['1x1'], episodeRecords: { '1x1': { watchedAt: Date.now(), plexImported: true } } };
    const afterPlexTransaction = mergePlexProgressMutation(committed, baseline, plexCandidate);
    assert.equal(afterPlexTransaction.seasonProgress?.['1'].episode_count, 6);
    assert.equal(afterPlexTransaction.seasonsCache, null);
    assert.deepEqual(afterPlexTransaction.seenEpisodes, ['1x1']);
    assert.equal(buildSeriesSeasonProgress(afterPlexTransaction, { season_number: 1, episode_number: 2 }, 'watch', '2026-10-24').unknownTail, false);
    ports.show = afterPlexTransaction; ports.writes.length = 0;
    await module.exports.performDetailsSync(false);
    assert.equal(ports.writes.length, 0, 'aucune répétition ni migration en boucle après la transaction Plex');
  }
  // Une installation existante doit être réparée sans pull-to-refresh, puis s'arrêter.
  for (const providerStatus of ['Returning Series', 'Ended', 'Canceled']) for (const oldFlag of [true, false]) {
  ports.details.status = providerStatus;
  ports.show = { ...show, status: oldFlag ? 'watching' : 'completed', isArchived: !oldFlag, seriesEnded: !oldFlag, isSynced: true, lastSyncedAt: Date.now(), seasonProgress: { '1': {
    season_number: 1, known_episodes_in_season: 10, season_total_unknown: oldFlag,
    last_season_number: 1, last_known_episode_type: 'standard', last_known_episode_air_date: null,
  } }, nextEpisodeToWatch: { season_number: 1, episode_number: 1, air_date: '2099-01-01' } };
  ports.details.seasons[0].episode_count = 10;
  ports.writes.length = 0;
  await module.exports.syncSingleItem('series', true);
  // SEENIT-DATA-008 (#333) : le statut utilisateur est conservé, sauf `completed` devant un épisode déjà diffusé et
  // non vu (ici la fiche n'a vu aucun des épisodes diffusés le 2026-09-01) : la série redevient `watching`.
  assert.equal(ports.writes.find(value => value.seasonProgress)?.status, oldFlag ? undefined : 'watching', 'la synchronisation manuelle conserve le statut utilisateur, sauf série terminée revenue à l’antenne');
  ports.writes.length = 0;
  await module.exports.performDetailsSync(false);
  const repaired = ports.writes.find(value => value.seasonProgress);
  assert.ok(repaired, 'l’ancienne preuve déclenche la réparation même avec une date future et un cache récent');
  assert.equal(repaired.status, oldFlag ? undefined : 'watching', 'le statut fournisseur ne remplace jamais le statut de suivi utilisateur ; seul un épisode diffusé non vu réactive `completed`');
  assert.equal(repaired.tmdbStatus, providerStatus);
  ports.show = { ...ports.show, ...JSON.parse(JSON.stringify(repaired)) };
  ports.writes.length = 0;
  await module.exports.performDetailsSync(false);
  assert.equal(ports.writes.length, 0, 'la réparation ne se répète pas');
  }
  // SEENIT-DATA-008 : la revérification périodique d'une série déjà annulée n'annonce pas l'annulation une seconde fois.
  const news: Array<Record<string, unknown>> = [];
  Object.assign(ports, { news });
  ports.details.status = 'Canceled';
  for (const [tmdbStatus, expected] of [['Canceled', 0], ['Returning Series', 1]] as const) {
    news.length = 0;
    ports.show = { ...show, status: 'watching', tmdbStatus } as Show;
    await module.exports.performDetailsSync(true);
    assert.equal(news.filter(value => value.type === 'CANCELED').length, expected, `annonce d'annulation avec tmdbStatus=${tmdbStatus}`);
  }
  ports.seasonFailure=true; ports.writes.length=0;
  const manualFailure=await module.exports.syncSingleItem('series',true);
  assert.equal(manualFailure.success,false,'une saison non reçue ne fabrique pas un total diffusé');
  assert.equal(ports.writes.length,0,'preuve précédente conservée sur panne fournisseur');
  ports.writes.length=0; await module.exports.performDetailsSync(true);
  assert.equal(ports.writes.length,0,'le worker automatique conserve aussi les preuves sur panne');

});
