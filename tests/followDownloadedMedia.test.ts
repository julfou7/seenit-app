import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { bundleDownloadRuntime } from './helpers/downloadRuntime.ts';

type Tracked = Record<string, unknown> & { id: string; tmdbId: number; mediaType: string; status: string };
type SendResult = { success: boolean; message: string; failureCode?: string };
let sequence = 0;

/** Vrais lancement, cycle de vie et suivi ; seuls Sonarr/Radarr, TMDB, Firestore et les stores sont remplacés. */
async function fixture() {
  const key = `__followRuntime${++sequence}`;
  const state = {
    uid: 'owner', initialized: true, shows: [] as Tracked[], written: [] as Tracked[], updated: [] as unknown[], downloads: [] as Array<Record<string, unknown>>,
    tmdbCalls: [] as string[], tmdbGate: null as Promise<void> | null, tmdbOk: true, refuse: false, dismissed: 0, fetched: 0,
    send: async (): Promise<SendResult> => ({ success: true, message: 'Recherche en cours' })
  };
  (globalThis as Record<string, unknown>)[key] = state;
  const port = `const s=globalThis.${key};`;
  const runtime = await bundleDownloadRuntime(`
    export { launchArrDownload, launchArrEpisodeBatch } from './src/features/downloads/downloadLaunch.ts';
    export { followDownloadedMedia } from './src/features/shows/followDownloadedMedia.ts';`, {
    firebase: `${port}export const auth={get currentUser(){return s.uid?{uid:s.uid}:null;}};export const db={};`,
    'firebase/firestore': `${port}let n=0;export const collection=(...path)=>path;export const doc=(...path)=>({id:path.length>1?path.at(-1):'new'+(++n)});
      export const setDoc=async(ref,data)=>{if(s.refuse)throw Error('refus');s.written.push({id:ref.id,...data});};
      export const updateDoc=async(ref,data)=>{if(s.refuse)throw Error('refus');s.updated.push({id:ref.id,...data});};`,
    firebaseErrors: `export const OperationType={CREATE:'create',UPDATE:'update'};export const handleFirestoreError=()=>{};`,
    tmdb: `${port}const read=kind=>async id=>{s.tmdbCalls.push(kind+id);await s.tmdbGate;return s.tmdbOk?{ok:true,value:kind==='movie'
      ?{title:'Le Film',poster_path:'/film.jpg',backdrop_path:'/fond.jpg',release_date:'2026-01-02'}:{name:'La Série',poster_path:'/serie.jpg',first_air_date:'2025-01-02',external_ids:{}}}:{ok:false};};
      export const tmdb={getMovieDetails:read('movie'),getShowDetails:read('tv')};`,
    showsStore: `${port}const api={get shows(){return s.shows},get initialized(){return s.initialized},fetchShows:async()=>{s.fetched++;s.initialized=true;},
      addShowOptimistic:show=>{s.shows=[...s.shows,show]},removeShowOptimistic:id=>{s.shows=s.shows.filter(x=>x.id!==id)},
      updateShowOptimistic:(id,data)=>{s.shows=s.shows.map(x=>x.id===id?{...x,...data}:x)}};export const useShowsStore={getState:()=>api};`,
    liveDownloadStore: `${port}let n=0;const api={get downloads(){return s.downloads},addOptimisticDownload:item=>{const id='opt'+(++n);s.downloads.push({...item,id});return id;},
      updateDownloadRequest:(id,patch)=>{s.downloads=s.downloads.map(x=>x.id===id?{...x,...patch}:x)},fetchDownloads:async()=>{},removeDownload:async()=>{s.dismissed++}};
      export const useLiveDownloadStore={getState:()=>api};`,
    sonarrRadarr: `${port}export const fetchQualityProfiles=async()=>[];export const searchAndDownloadInRadarr=()=>s.send();export const searchAndDownloadInSonarr=()=>s.send();`,
    episodeSeasonPackFallback: `${port}export const downloadEpisodeWithSeasonPackFallback=()=>s.send();`,
    downloadFailureNotificationClient: `export const enqueueDownloadFailureNotification=()=>{};`
  });
  const config = { downloadsEnabled: true, isHydrated: true, sonarrUrl: 'u', sonarrApiKey: 'k', sonarr1080pProfileId: 1, radarrUrl: 'u', radarrApiKey: 'k', radarr1080pProfileId: 1 };
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const launch = async (extra: Record<string, unknown>) => { await runtime.launchArrDownload({ config, title: 'Titre', tmdbId: 11, qualityPreference: '1080p', notify: () => {}, ...extra }); await settle(); };
  return { state, runtime, config, launch, settle };
}

test('SEENIT-DOWNLOAD-025 un film lancé entre dans le suivi, en À voir, avec sa fiche TMDB', async () => {
  const { state, launch } = await fixture();
  await launch({ mediaType: 'movie' });
  assert.equal(state.written.length, 1);
  const { title, tmdbId, mediaType, status, posterPath, isArchived } = state.written[0];
  assert.deepEqual({ title, tmdbId, mediaType, status, posterPath, isArchived }, { title: 'Le Film', tmdbId: 11, mediaType: 'movie', status: 'plan_to_watch', posterPath: '/film.jpg', isArchived: false });
  assert.deepEqual(state.shows.map(show => show.tmdbId), [11], 'visible tout de suite, sans relecture');
});

test('SEENIT-DOWNLOAD-025 série entière, saison ou épisodes : la série est suivie une seule fois', async () => {
  for (const scope of [{}, { season: 2 }, { season: 2, episode: 3 }]) {
    const { state, launch } = await fixture();
    await launch({ mediaType: 'tv', ...scope });
    assert.deepEqual(state.written.map(show => [show.title, show.mediaType]), [['La Série', 'tv']], JSON.stringify(scope));
  }
  const { state, runtime, config, settle } = await fixture();
  let open = () => {};
  state.tmdbGate = new Promise(resolve => { open = resolve; });
  const batch = runtime.launchArrEpisodeBatch({ title: 'Série', tmdbId: 11, imdbId: 'tt1', season: 1, episodes: [1, 2, 3], qualityPreference: '1080p', readConfig: () => config, readOwner: () => 'owner', skip: () => false, notify: () => {} });
  await batch; await settle(); open(); await settle();
  assert.equal(state.written.length, 1, 'trois épisodes acceptés pendant la lecture TMDB : un seul ajout');
});

test('SEENIT-DOWNLOAD-025 une demande en attente de version est suivie ; une erreur ou un titre déjà disponible ne l’est pas', async () => {
  const waiting = await fixture();
  waiting.state.send = async () => ({ success: false, message: 'Aucune version', failureCode: 'no_release' });
  await waiting.launch({ mediaType: 'movie' });
  assert.equal(waiting.state.written.length, 1);
  for (const message of ['HTTP 503', '« Film » est déjà disponible dans Radarr.']) {
    const refused = await fixture();
    refused.state.send = async () => ({ success: false, message });
    await refused.launch({ mediaType: 'movie' });
    assert.equal(refused.state.written.length, 0, message);
  }
});

test('SEENIT-DOWNLOAD-025 un titre déjà suivi garde tout ; un titre abandonné reprend ; un film et une série de même numéro restent distincts', async () => {
  const kept = await fixture();
  const seen = { id: 'a', tmdbId: 11, mediaType: 'tv', status: 'completed', isArchived: true, seenEpisodes: ['1x1'], episodeRecords: { '1x1': { rating: 5 } } };
  kept.state.shows = [structuredClone(seen)];
  await kept.launch({ mediaType: 'tv', season: 1 });
  assert.deepEqual(kept.state.shows, [seen]);
  assert.equal(kept.state.written.length + kept.state.updated.length, 0);
  await kept.launch({ mediaType: 'movie' });
  assert.deepEqual(kept.state.written.map(show => show.mediaType), ['movie']);

  const dropped = await fixture();
  dropped.state.shows = [{ ...structuredClone(seen), status: 'dropped', isArchived: false }];
  await dropped.launch({ mediaType: 'tv', season: 1 });
  assert.equal(dropped.state.shows[0].status, 'watching');
  assert.deepEqual(dropped.state.shows[0].seenEpisodes, ['1x1']);
  assert.equal(dropped.state.written.length, 0);
});

test('SEENIT-DOWNLOAD-025 ajout manuel pendant la lecture TMDB, autre compte, bibliothèque non lue, TMDB muet, écriture refusée', async () => {
  const race = await fixture();
  let open = () => {};
  race.state.tmdbGate = new Promise(resolve => { open = resolve; });
  await race.launch({ mediaType: 'movie' });
  race.state.shows = [{ id: 'm', tmdbId: 11, mediaType: 'movie', status: 'completed' }];
  open(); await race.settle();
  assert.equal(race.state.written.length, 0);
  assert.equal(race.state.shows[0].status, 'completed');

  const account = await fixture();
  account.state.tmdbGate = new Promise(resolve => { open = resolve; });
  await account.launch({ mediaType: 'movie' });
  account.state.uid = 'other'; open(); await account.settle();
  assert.equal(account.state.written.length + account.state.shows.length, 0, 'jamais écrit chez un autre compte');

  const cold = await fixture();
  cold.state.initialized = false; cold.state.tmdbOk = false;
  await cold.launch({ mediaType: 'movie', posterPath: '/lance.jpg' });
  assert.equal(cold.state.fetched, 1);
  assert.deepEqual([cold.state.written[0].title, cold.state.written[0].posterPath], ['Titre', '/lance.jpg']);

  const refused = await fixture();
  refused.state.refuse = true;
  await refused.launch({ mediaType: 'movie' });
  assert.equal(refused.state.shows.length, 0);
  assert.equal(refused.state.downloads[0].status, 'searching', 'le téléchargement n’en dépend pas');
});

test('SEENIT-DOWNLOAD-025 programmer une sortie (film, épisodes de la fiche, fiche épisode) suit aussi le titre', () => {
  const detail = readFileSync(new URL('../src/screens/ShowDetailView.tsx', import.meta.url), 'utf8');
  assert.match(detail, /if \(outcome\.programmed\) followProgrammed\('movie'\);/);
  assert.match(detail, /if \(outcome\.programmed\.length\) \{ followProgrammed\('tv'\);/);
  const card = readFileSync(new URL('../src/components/EpisodeProgramCard.tsx', import.meta.url), 'utf8');
  assert.match(card, /if \(outcome\.programmed\.length\) void import\('\.\.\/features\/shows\/followDownloadedMedia'\)/);
});
