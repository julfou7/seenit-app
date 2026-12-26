import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isJellyfinAutoSyncDue } from '../src/features/jellyfin/jellyfinAutoSync.ts';
import { readJellyfinDate, readJellyfinIds } from '../src/features/jellyfin/jellyfinCollect.ts';
import { describeJellyfinShortcut } from '../src/features/jellyfin/jellyfinSyncPresentation.ts';
import { isLocalJellyfinHost, jellyfinServerCandidates } from '../src/features/jellyfin/jellyfinServerUrl.ts';
import { parseJellyfinAccountInput } from '../src/features/runtime/jellyfinAccountInput.ts';
import { jellyfinHarness, type JellyfinPorts } from './helpers/jellyfinHarness.ts';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const HOUR = 3_600_000;
const SERVER = 'http://192.168.1.10:8096';
const SETTINGS = 'users/user-a/settings/jellyfin';
const SHOWS = 'users/user-a/shows/';
const NOW = Date.now();
const iso = (time: number) => new Date(time).toISOString().replace('Z', '0000Z');

type Media = { Id: string; Type: 'Movie' | 'Episode' | 'Series'; Name: string; ProviderIds?: Record<string, string>; SeriesId?: string; SeriesName?: string; ParentIndexNumber?: number; IndexNumber?: number; IndexNumberEnd?: number; UserData?: Record<string, unknown> };
const played = (at: number | null) => ({ Played: true, PlayCount: 1, PlaybackPositionTicks: 0, ...(at ? { LastPlayedDate: iso(at) } : {}) });
const untouched = () => ({ Played: false, PlayCount: 0, PlaybackPositionTicks: 0 });
const movie = (id: string, name: string, ids: Record<string, string>, data: Record<string, unknown>): Media => ({ Id: id, Type: 'Movie', Name: name, ProviderIds: ids, UserData: data });
const episode = (id: string, season: number | undefined, number: number | undefined, data: Record<string, unknown>, extra: Partial<Media> = {}): Media => ({ Id: id, Type: 'Episode', Name: `Épisode ${number}`, SeriesId: 'dark', SeriesName: 'Dark', ParentIndexNumber: season, IndexNumber: number, ProviderIds: { Tmdb: '999999' }, UserData: data, ...extra });
const darkSeries: Media = { Id: 'dark', Type: 'Series', Name: 'Dark', ProviderIds: { Tmdb: '70523' } };

/** Même forme de réponses qu'un serveur Jellyfin 12.4 réel, tri par date de lecture et pagination compris. */
function fakeServer(library: Media[]) {
  const requests: Array<{ url: URL; init: RequestInit }> = [];
  const state = { library, status: 200 };
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    requests.push({ url, init });
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (url.origin !== SERVER && url.origin !== 'https://jellyfin.exemple.fr') throw new TypeError('fetch failed');
    if (url.pathname === '/System/Info/Public') return reply({ ServerName: 'Salon', ProductName: 'Jellyfin Server', Id: 'abc123' });
    if (state.status !== 200) return reply({}, state.status);
    if (url.pathname === '/Users/AuthenticateByName') return JSON.parse(String(init.body)).Pw === 'bon' ? reply({ AccessToken: 'jeton', User: { Id: 'def456', Name: 'julian' } }) : reply({}, 401);
    if (url.pathname === '/Sessions/Logout') return new Response(null, { status: 204 });
    if (url.pathname !== '/Items') return reply({}, 404);
    const query = url.searchParams, ids = query.get('ids')?.split(',');
    const time = (item: Media) => Date.parse(String(item.UserData?.LastPlayedDate || 0)) || 0;
    const rows = state.library.filter(item => ids ? ids.includes(item.Id) : item.Type !== 'Series' && (query.get('filters') === 'IsPlayed' ? item.UserData?.Played === true : item.UserData?.Played === false));
    if (query.get('sortBy')?.startsWith('DatePlayed')) rows.sort((a, b) => time(b) - time(a));
    const start = Number(query.get('startIndex') || 0), limit = Number(query.get('limit') || 1000);
    return reply({ Items: rows.slice(start, start + limit), TotalRecordCount: rows.length });
  }) as typeof fetch;
  return { fetchImpl, requests, state };
}

const connected = (extra: Record<string, unknown> = {}) => ({ accessToken: 'enc:v1:x', plainToken: 'jeton', accessTokenId: 'sha256:1', serverUrl: SERVER, serverId: 'abc123', serverName: 'Salon', userId: 'def456', username: 'julian', ...extra });
/** Marque écrite jusqu'à la 1.4.397 : empreinte du serveur et du compte. */
const OWNER = createHash('sha256').update('abc123:def456').digest('hex').slice(0, 8);
const TMDB: JellyfinPorts['tmdb'] = {
  details: { 'tv:70523': { id: 70523, name: 'Dark', poster_path: '/dark.jpg' }, 'movie:603': { id: 603, title: 'Matrix' } },
  external: { 'movie:imdb_id:tt1375666': { id: 27205, title: 'Inception' } },
};
type Doc = { title: string; status: string; tmdbId: number; seenEpisodes: string[]; episodeRecords: Record<string, Record<string, unknown>> };
const showsOf = (ports: JellyfinPorts) => Object.entries(ports.docs).filter(([key]) => key.startsWith(SHOWS)).map(([, value]) => JSON.parse(JSON.stringify(value)) as Doc);
const showOf = (ports: JellyfinPorts, title: string) => showsOf(ports).find(show => show.title === title);

test('SEENIT-JELLYFIN-001 l’adresse saisie devient une base sûre : jamais de HTTP implicite sur Internet', () => {
  assert.deepEqual(jellyfinServerCandidates('192.168.1.10'), ['http://192.168.1.10:8096', 'http://192.168.1.10', 'https://192.168.1.10']);
  assert.deepEqual(jellyfinServerCandidates(' nas.local:9000 '), ['http://nas.local:9000', 'https://nas.local:9000']);
  assert.deepEqual(jellyfinServerCandidates('jellyfin.exemple.fr'), ['https://jellyfin.exemple.fr']);
  assert.deepEqual(jellyfinServerCandidates('jellyfin.exemple.fr:8920'), ['https://jellyfin.exemple.fr:8920']);
  assert.deepEqual(jellyfinServerCandidates('http://exemple.fr:8096/web/#/home.html'), ['http://exemple.fr:8096'], 'copiée depuis le navigateur');
  assert.deepEqual(jellyfinServerCandidates('https://exemple.fr/jellyfin/'), ['https://exemple.fr/jellyfin'], 'sous-chemin de reverse proxy');
  for (const invalid of ['', 'ftp://x', 'javascript:alert(1)', 'https://user:pw@exemple.fr', 'a b']) assert.deepEqual(jellyfinServerCandidates(invalid), [], invalid);
  for (const host of ['10.0.0.2', '172.16.0.1', '100.100.1.1', 'localhost', 'nas', '[fd00::1]']) assert.equal(isLocalJellyfinHost(host), true, host);
  for (const host of ['172.32.0.1', '8.8.8.8', '192.168.1.10.exemple.fr', 'exemple.fr']) assert.equal(isLocalJellyfinHost(host), false, host);
});

test('SEENIT-JELLYFIN-001 la connexion n’envoie le mot de passe qu’au serveur reconnu, sans suivre de redirection', async () => {
  const { fetchImpl, requests } = fakeServer([]);
  const { jellyfin } = await jellyfinHarness({ fetch: fetchImpl });
  const server = await jellyfin.findJellyfinServer('192.168.1.10', 'user-a');
  assert.deepEqual({ ...server }, { url: SERVER, id: 'abc123', name: 'Salon' });
  assert.equal(requests.some(request => String(request.init.body || '').includes('bon')), false);
  assert.equal((await jellyfin.signInToJellyfin(server, 'julian', 'bon', 'user-a')).accessToken, 'jeton');
  await assert.rejects(jellyfin.signInToJellyfin(server, 'julian', 'faux', 'user-a'), { code: 'credentials' });
  await assert.rejects(jellyfin.findJellyfinServer('10.0.0.9', 'user-a'), { code: 'unreachable' });
  assert.ok(requests.every(request => request.init.redirect === 'manual'));
  assert.ok(requests.every(request => !JSON.stringify(request.init.headers).includes('user-a')), 'l’UID SeenIt n’est pas exposé');

  const web = fakeServer([]);
  const browser = await jellyfinHarness({ fetch: web.fetchImpl, native: false });
  await assert.rejects(browser.jellyfin.findJellyfinServer('http://192.168.1.10:8096', 'user-a'), { code: 'insecure_web' });
  assert.equal(web.requests.length, 0);
  const mute = await jellyfinHarness({ fetch: async () => { throw new TypeError('Failed to fetch'); }, native: false });
  await assert.rejects(mute.jellyfin.findJellyfinServer('192.168.1.10', 'user-a'), { code: 'insecure_web' });
  assert.equal((await browser.jellyfin.findJellyfinServer('jellyfin.exemple.fr', 'user-a')).url, 'https://jellyfin.exemple.fr');
  assert.equal(web.requests[0].init.redirect, 'error');
  assert.equal(web.requests[0].init.credentials, 'omit');
});

test('SEENIT-JELLYFIN-001 la vérification du compte finit toujours : absence confirmée, ou échec après un délai', async () => {
  const { ports, jellyfin } = await jellyfinHarness();
  const absent = (fromCache: boolean) => ({ exists: () => false, data: () => undefined, metadata: { fromCache } });
  const seen: unknown[] = [];
  const watch = (timeoutMs?: number) => jellyfin.watchJellyfinAccount('user-a', account => seen.push(account), () => seen.push('indisponible'), timeoutMs);
  // Réouverture de la page : Firestore rend l'absence depuis son cache, puis ne change que sa provenance.
  const stop = watch();
  const listener = ports.listeners[0];
  listener.next(absent(true));
  assert.deepEqual(seen, [], 'un cache vide ne vaut pas déconnexion');
  if (listener.meta) listener.next(absent(false));
  assert.deepEqual(seen, [null], 'l’absence confirmée ouvre le formulaire de connexion');
  stop();
  assert.equal(listener.open, false);

  // Hors ligne : la page le dit, puis se répare seule si la réponse arrive.
  seen.length = 0;
  const stopSlow = watch(5);
  ports.listeners[1].next(absent(true));
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(seen, ['indisponible']);
  ports.listeners[1].next(absent(false));
  assert.deepEqual(seen, ['indisponible', null]);
  stopSlow();
  seen.length = 0;
  watch(5)();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(seen, [], 'page fermée : plus aucun délai en attente');
  watch();
  ports.listeners[3].error();
  assert.deepEqual(seen, ['indisponible'], 'une écoute refusée n’est pas « non connecté »');
  assert.match(read('src/components/settings/JellyfinSettings.tsx'), /Vérification impossible[\s\S]*onClick=\{retry\}>Réessayer/);
});

test('SEENIT-JELLYFIN-002 synchro complète : films et épisodes vus importés avec leur date, par identifiants exacts', async () => {
  const at = NOW - 72 * HOUR;
  const { fetchImpl } = fakeServer([
    darkSeries, episode('e1', 1, 1, played(at)), episode('e67', 1, 6, played(at + HOUR), { IndexNumberEnd: 7 }), episode('e?', undefined, undefined, played(at)),
    movie('m1', 'Inception', { Imdb: 'tt1375666' }, played(null)), movie('m2', 'Vidéo perso', {}, played(at)), movie('m3', 'Matrix', { Tmdb: '603' }, untouched()),
  ]);
  const { ports, jellyfin } = await jellyfinHarness({ fetch: fetchImpl, tmdb: TMDB, docs: { [SETTINGS]: connected() } });
  const result = await jellyfin.performJellyfinSync({ delta: false });
  assert.equal(result.success, true, result.error);
  assert.equal(result.changed, 4);
  const dark = showOf(ports, 'Dark');
  assert.deepEqual([...dark?.seenEpisodes ?? []].sort(), ['1x1', '1x6', '1x7'], 'un fichier double couvre ses deux épisodes');
  assert.equal(dark?.tmdbId, 70523, 'identité de la série, jamais celle de l’épisode');
  assert.equal(dark?.episodeRecords['1x1'].watchedAt, at);
  assert.equal(dark?.episodeRecords['1x1'].source, 'jellyfin');
  assert.equal(dark?.episodeRecords['1x1'].watchedTimeKnown, true);
  assert.equal(dark?.episodeRecords['1x1'].plexImported, undefined, 'Plex n’en devient jamais propriétaire');
  assert.equal(showOf(ports, 'Inception')?.episodeRecords.movie.watchedTimeKnown, false, 'sans date Jellyfin, aucune heure prouvée');
  assert.equal(showsOf(ports).length, 2, 'ni vidéo sans identifiant, ni film non vu');
  assert.match(ports.logs.join('\n'), /Non reconnu : « Vidéo perso »/);
  assert.doesNotMatch(JSON.stringify([ports.logs, ports.toasts, [...ports.storage]]), /jeton/, 'le jeton ne sort jamais');
});

test('SEENIT-JELLYFIN-002 un Vu SeenIt ou Plex n’est jamais réécrit ; seule une date non prouvée est complétée', async () => {
  const at = NOW - 72 * HOUR;
  const { fetchImpl } = fakeServer([darkSeries, episode('e1', 1, 1, played(at)), episode('e2', 1, 2, played(at)), episode('e3', 1, 3, played(at))]);
  const records = { '1x1': { watchedAt: at + 5 * HOUR, source: 'seenit' }, '1x2': { watchedAt: at + 30 * HOUR, source: 'plex', plexImported: true, watchedTimeKnown: true }, '1x3': { watchedAt: 7, source: 'tvtime' } };
  const { ports, jellyfin } = await jellyfinHarness({ fetch: fetchImpl, tmdb: TMDB, docs: {
    [SETTINGS]: connected(), [`${SHOWS}d`]: { title: 'Dark', tmdbId: 70523, mediaType: 'tv', status: 'watching', seenEpisodes: ['1x1', '1x2', '1x3'], episodeRecords: records },
  } });
  assert.equal((await jellyfin.performJellyfinSync({ delta: false })).changed, 0);
  const after = showOf(ports, 'Dark')?.episodeRecords ?? {};
  assert.deepEqual(after['1x1'], records['1x1']);
  assert.deepEqual(after['1x2'], records['1x2']);
  assert.deepEqual(after['1x3'], { watchedAt: at, watchedTimeKnown: true, source: 'jellyfin' }, 'datée, sans devenir propriété de Jellyfin');
  assert.deepEqual(ports.tmdbCalls, [], 'titre déjà suivi : aucun appel TMDB');
});

test('SEENIT-PROFILE-008 #1234 un film ou un épisode revu dans Jellyfin ajoute un visionnage, une seule fois', async () => {
  const at = NOW - 90 * 24 * HOUR, again = NOW - 20 * HOUR;
  const library = [movie('m1', 'Matrix', { Tmdb: '603' }, played(at)), darkSeries, episode('e1', 1, 1, played(at))];
  const server = fakeServer(library);
  const { ports, jellyfin } = await jellyfinHarness({ fetch: server.fetchImpl, tmdb: TMDB, docs: { [SETTINGS]: connected() } });
  await jellyfin.performJellyfinSync({ delta: false });
  library.forEach(item => { if (item.UserData) item.UserData = { ...played(again), PlayCount: 2 }; });
  assert.equal((await jellyfin.performJellyfinSync({ delta: true })).changed, 2);
  for (const [title, key] of [['Matrix', 'movie'], ['Dark', '1x1']]) {
    const show = showOf(ports, title) as Doc & { pastViewings: Record<string, Array<{ watchedAt: number; source: string }>> };
    assert.deepEqual([show.seenEpisodes, show.episodeRecords[key].watchedAt, show.pastViewings[key].map(viewing => [viewing.watchedAt, viewing.source])], [[key], again, [[at, 'jellyfin']]]);
  }
  const before = JSON.stringify(showsOf(ports));
  for (const delta of [true, false]) assert.equal((await jellyfin.performJellyfinSync({ delta })).changed, 0);
  assert.equal(JSON.stringify(showsOf(ports)), before);
});

test('SEENIT-PROFILE-008 #1234 retour de Ludo : la synchro rapide rattrape un film revu avant la mise à jour, sans ramener un titre retiré', async () => {
  const at = NOW - 90 * 24 * HOUR, again = NOW - 20 * HOUR, older = NOW - 10 * 24 * HOUR;
  const library = [movie('m1', 'Matrix', { Tmdb: '603' }, played(again)), movie('m2', 'Inception', { Imdb: 'tt1375666' }, played(older)), darkSeries, episode('e1', 1, 1, played(older)), episode('e2', 1, 2, played(again))];
  const server = fakeServer(library);
  const seen = (watchedAt: number) => ({ watchedAt, watchedTimeKnown: true, source: 'jellyfin' });
  // La 1.4.400 a déjà lu ces lectures : curseur avancé, clés notées traitées, revisionnages ignorés.
  const { ports, jellyfin } = await jellyfinHarness({ fetch: server.fetchImpl, tmdb: TMDB, docs: {
    [SETTINGS]: connected({ playCursor: again, recentPlays: [`m1@${again}`, `e2@${again}`] }),
    [`${SHOWS}m`]: { title: 'Matrix', tmdbId: 603, mediaType: 'movie', status: 'completed', seenEpisodes: ['movie'], episodeRecords: { movie: seen(at) } },
    [`${SHOWS}d`]: { title: 'Dark', tmdbId: 70523, mediaType: 'tv', status: 'watching', seenEpisodes: ['1x1'], episodeRecords: { '1x1': seen(at) } },
  } });
  assert.equal((await jellyfin.performJellyfinSync({ delta: true })).changed, 2, 'Matrix et Dark 1x1');
  assert.equal(showOf(ports, 'Matrix')?.episodeRecords.movie.watchedAt, again);
  assert.deepEqual([showOf(ports, 'Dark')?.seenEpisodes, showOf(ports, 'Dark')?.episodeRecords['1x1'].watchedAt], [['1x1'], older], 'le 1x2 retiré dans SeenIt reste retiré');
  assert.equal(showOf(ports, 'Inception'), undefined, 'une fiche supprimée ne revient pas');
  assert.equal(ports.docs[SETTINGS].rewatchesRead, true);
  const reads = ports.libraryReads;
  assert.equal((await jellyfin.performJellyfinSync({ delta: true })).changed, 0);
  assert.equal(ports.libraryReads, reads, 'relecture faite une seule fois');
});

test('SEENIT-JELLYFIN-002 un « non vu » dans Jellyfin ne retire jamais un Vu de SeenIt', async () => {
  const at = NOW - 72 * HOUR;
  const library = [movie('m1', 'Matrix', { Tmdb: '603' }, played(at)), darkSeries, episode('e1', 1, 1, played(at)), episode('e2', 1, 2, played(at))];
  const server = fakeServer(library);
  // Vu importé par une version antérieure, avec sa marque de propriété.
  const { ports, jellyfin } = await jellyfinHarness({ fetch: server.fetchImpl, tmdb: TMDB, docs: {
    [SETTINGS]: connected(), [`${SHOWS}d`]: { title: 'Dark', tmdbId: 70523, mediaType: 'tv', status: 'watching', seenEpisodes: ['1x1'], episodeRecords: { '1x1': { watchedAt: at, watchedTimeKnown: true, source: 'jellyfin', jellyfinOwner: OWNER } } },
  } });
  await jellyfin.performJellyfinSync({ delta: false });
  const before = JSON.stringify(showsOf(ports));
  assert.deepEqual(showOf(ports, 'Dark')?.seenEpisodes, ['1x1', '1x2']);
  library.forEach(item => { if (item.UserData) item.UserData = untouched(); });
  for (const delta of [false, true]) assert.equal((await jellyfin.performJellyfinSync({ delta })).changed, 0);
  assert.equal(JSON.stringify(showsOf(ports)), before);
});

test('SEENIT-JELLYFIN-002 synchro rapide : lit la suite, ne relit pas la bibliothèque sans nouveauté et respecte un retrait SeenIt', async () => {
  const at = NOW - 72 * HOUR;
  const library = [darkSeries, episode('e1', 1, 1, played(at))];
  const server = fakeServer(library);
  const { ports, jellyfin } = await jellyfinHarness({ fetch: server.fetchImpl, tmdb: TMDB, docs: { [SETTINGS]: connected() } });
  await jellyfin.performJellyfinSync();
  assert.equal(ports.libraryReads, 1);
  assert.equal(ports.docs[SETTINGS].playCursor, at);
  const [key] = Object.keys(ports.docs).filter(path => path.startsWith(SHOWS));
  // Dé-vu dans SeenIt : la fenêtre relue par la rapide ne le ramène pas.
  Object.assign(ports.docs[key], { seenEpisodes: [], episodeRecords: {} });
  assert.equal((await jellyfin.performJellyfinSync()).changed, 0);
  assert.equal(ports.libraryReads, 1);
  // Épisode commencé avant le curseur mais terminé après : la fenêtre de 48 h le rattrape.
  library.push(episode('e2', 1, 2, played(at - HOUR)), episode('e3', 1, 3, played(at + HOUR)), episode('e4', 1, 4, played(at - 60 * HOUR)));
  assert.equal((await jellyfin.performJellyfinSync()).changed, 2);
  assert.deepEqual([...showOf(ports, 'Dark')?.seenEpisodes ?? []].sort(), ['1x2', '1x3']);
  assert.equal(ports.docs[SETTINGS].playCursor, at + HOUR);
});

test('SEENIT-JELLYFIN-002 une panne ou une déconnexion n’enregistre rien et garde le curseur', async () => {
  const library = [movie('m2', 'Inception', { Imdb: 'tt1375666' }, played(NOW - HOUR))];
  const down = await jellyfinHarness({ fetch: fakeServer(library).fetchImpl, tmdb: { ...TMDB, down: true }, docs: { [SETTINGS]: connected() } });
  assert.equal((await down.jellyfin.performJellyfinSync({ automatic: true })).success, false);
  assert.deepEqual(down.ports.committed, []);
  assert.match(String(down.ports.toasts[0]?.message), /TMDB est indisponible/, 'comme pour Plex, une vraie erreur est dite même au lancement');

  const revoked = fakeServer(library);
  revoked.state.status = 401;
  const refused = await jellyfinHarness({ fetch: revoked.fetchImpl, docs: { [SETTINGS]: connected() } });
  assert.match((await refused.jellyfin.performJellyfinSync()).error ?? '', /reconnecte ton compte/);
  assert.equal(refused.ports.statuses.at(-1)?.error, true);

  const gone = await jellyfinHarness({ fetch: fakeServer(library).fetchImpl, tmdb: TMDB, docs: { [SETTINGS]: connected() } });
  gone.ports.beforeCommit = () => { delete gone.ports.docs[SETTINGS]; };
  assert.equal((await gone.jellyfin.performJellyfinSync()).success, false);
  assert.deepEqual(gone.ports.committed, []);
  assert.equal(gone.ports.docs[SETTINGS], undefined, 'le compte déconnecté n’est pas recréé');
});

test('SEENIT-JELLYFIN-002 lit une grande bibliothèque par pages', async () => {
  const library = [darkSeries, ...Array.from({ length: 1_201 }, (_, index) => episode(`e${index}`, 1, index + 1, played(NOW - 72 * HOUR - index * 1000)))];
  const server = fakeServer(library);
  const { ports, jellyfin } = await jellyfinHarness({ fetch: server.fetchImpl, tmdb: TMDB, docs: { [SETTINGS]: connected() } });
  await jellyfin.performJellyfinSync({ delta: false });
  assert.equal(showOf(ports, 'Dark')?.seenEpisodes.length, 1_201);
  assert.equal(server.requests.filter(request => request.url.searchParams.get('filters') === 'IsPlayed').length, 3);
  assert.equal(ports.toasts.length, 2, 'un bilan des titres et la fin de la synchro');
});

test('SEENIT-JELLYFIN-002 Plex et Jellyfin écrivent la bibliothèque l’un après l’autre', async () => {
  const { jellyfin } = await jellyfinHarness();
  const steps: string[] = [];
  const task = (name: string, fails = false) => async () => { steps.push(`${name}+`); await new Promise(resolve => setTimeout(resolve, 5)); steps.push(`${name}-`); if (fails) throw new Error(name); };
  await Promise.allSettled([jellyfin.withLibraryImportLock('u', task('plex', true)), jellyfin.withLibraryImportLock('u', task('jellyfin'))]);
  assert.deepEqual(steps, ['plex+', 'plex-', 'jellyfin+', 'jellyfin-']);
  assert.match(read('src/features/plex/plexSyncEngine.ts'), /withLibraryImportLock\(currentUserId, syncExecution\)/);
});

test('SEENIT-JELLYFIN-003 pendant la synchro : étape, avancement, pause entre deux requêtes et attente de Plex', async () => {
  const library = [movie('m2', 'Inception', { Imdb: 'tt1375666' }, played(NOW - HOUR))];
  const server = fakeServer(library);
  const { ports, jellyfin } = await jellyfinHarness({ fetch: server.fetchImpl, tmdb: TMDB, docs: { [SETTINGS]: connected() } });
  // Plex écrit déjà la bibliothèque : l'accueil le dit au lieu de rester muet.
  let finishPlex = () => {};
  const plex = jellyfin.withLibraryImportLock('user-a', () => new Promise<void>(resolve => { finishPlex = resolve; }));
  ports.pausedUid = 'user-a';
  const sync = jellyfin.performJellyfinSync({ delta: false });
  assert.match(ports.statuses.at(-1)?.message ?? '', /En attente de la fin de la synchro Plex/);
  finishPlex();
  await plex;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(server.requests.length, 0, 'en pause, rien n’est demandé au serveur');
  ports.pausedUid = null;
  assert.equal((await sync).success, true);
  const percents = ports.statuses.flatMap(status => status?.percent ?? []);
  assert.ok(percents.length >= 3 && percents.every((value, index) => value <= 100 && (index === 0 || value >= percents[index - 1])), `avancement croissant : ${percents}`);
  assert.equal(ports.statuses.at(-1)?.busy, false);

  // Sans compte associé (découverte automatique), aucun état ne reste affiché.
  const none = await jellyfinHarness({ fetch: server.fetchImpl });
  await none.jellyfin.performJellyfinSync({ automatic: true });
  assert.equal(none.ports.statuses.at(-1) ?? null, null);
  assert.equal(none.ports.toasts.length, 0);
});

test('SEENIT-JELLYFIN-003 le raccourci de l’accueil dit l’état avec les mêmes couleurs que Plex', () => {
  const off = { message: 'Injoignable', unreachable: true }, refused = { message: 'Reconnecte', unreachable: false };
  const status = (extra: Record<string, unknown>) => ({ uid: 'u', busy: false, message: 'Message', ...extra });
  assert.deepEqual(describeJellyfinShortcut(status({ busy: true, percent: 40 }), null, NOW, false, NOW), { busy: true, percent: 40, dot: undefined, message: 'Message' });
  assert.equal(describeJellyfinShortcut(status({ busy: true }), off, NOW, true, NOW).message, 'En pause');
  // Mêmes couleurs que Plex, y compris après un redémarrage (aucun état en mémoire).
  assert.deepEqual(describeJellyfinShortcut(null, off, NOW - 5 * HOUR, false, NOW), { busy: false, percent: undefined, dot: 'warn', message: 'Injoignable' });
  assert.equal(describeJellyfinShortcut(null, refused, NOW, false, NOW).dot, 'error');
  assert.equal(describeJellyfinShortcut(status({}), null, NOW - 5 * HOUR, false, NOW).dot, 'ok');
  assert.equal(describeJellyfinShortcut(status({}), null, NOW - 25 * HOUR, false, NOW).dot, 'warn');
  assert.deepEqual(describeJellyfinShortcut(null, null, null, false, NOW), { busy: false, percent: undefined, dot: 'warn', message: 'Aucune synchro Jellyfin pour l’instant' });
  assert.equal(describeJellyfinShortcut(null, null, NOW - 3 * HOUR, false, NOW).message, 'Dernière synchro il y a 3 heures');
  assert.equal(describeJellyfinShortcut(null, null, NOW - 72 * HOUR, false, NOW).message, 'Dernière synchro il y a 3 jours');
  const indicator = read('src/components/JellyfinSyncIndicator.tsx');
  assert.match(indicator, /if \(!uid \|\| !hint\?\.connected\) return null;/, 'aucun raccourci sans serveur associé');
  assert.match(indicator, /await import\('\.\.\/features\/jellyfin\/jellyfinSyncEngine'\)/, 'le moteur reste hors du bundle de l’accueil');
  assert.match(read('src/screens/WatchListView.tsx'), /<JellyfinSyncIndicator \/><HomeSyncIndicator \/>/);
});

test('SEENIT-JELLYFIN-002 synchro automatique : 6 h après une réussite, 1 h après un essai, une découverte par jour', () => {
  const hint = (lastSync: number | null, connectedHere = true) => ({ connected: connectedHere, checkedAt: NOW - 2 * HOUR, lastSync });
  assert.equal(isJellyfinAutoSyncDue(null, undefined, NOW), true);
  assert.equal(isJellyfinAutoSyncDue(hint(NOW - 5 * HOUR), undefined, NOW), false);
  assert.equal(isJellyfinAutoSyncDue(hint(NOW - 7 * HOUR), undefined, NOW), true);
  assert.equal(isJellyfinAutoSyncDue(hint(NOW - 7 * HOUR), NOW - HOUR / 2, NOW), false);
  assert.equal(isJellyfinAutoSyncDue(hint(null, false), undefined, NOW), false);
  assert.equal(isJellyfinAutoSyncDue(hint(null, false), undefined, NOW + 23 * HOUR), true);
});

test('SEENIT-JELLYFIN-002 au lancement, mêmes règles que Plex : attente non comptée, fin annoncée, serveur éteint discret', async () => {
  const server = fakeServer([movie('m2', 'Inception', { Imdb: 'tt1375666' }, played(NOW - HOUR))]);
  const runs = (ports: { storage: Map<string, string> }) => JSON.parse(ports.storage.get('seenit_user:user-a:auto_sync_runs_v1') ?? '{}').jellyfin;
  const failure = (ports: { storage: Map<string, string> }) => JSON.parse(ports.storage.get('seenit_user:user-a:jellyfin_last_failure_v1') ?? 'null');
  const { ports, jellyfin } = await jellyfinHarness({ fetch: server.fetchImpl, tmdb: TMDB, docs: { [SETTINGS]: connected() } });
  let finishPlex = () => {};
  const plex = jellyfin.withLibraryImportLock('user-a', () => new Promise<void>(resolve => { finishPlex = resolve; }));
  const launch = jellyfin.performJellyfinSync({ automatic: true });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(runs(ports), undefined, 'fermer l’app pendant l’attente de Plex laisse l’essai pour la prochaine ouverture');
  finishPlex();
  await plex;
  assert.equal((await launch).success, true);
  assert.ok(runs(ports) > 0);
  assert.match(String(ports.toasts.at(-1)?.message), /^Synchronisation Jellyfin terminée • /);

  // Faite il y a moins de 6 h, ici ou sur un autre appareil : rien ne repart, sauf à la main.
  const asked = server.requests.length;
  assert.equal((await jellyfin.performJellyfinSync({ automatic: true })).success, true);
  assert.equal(server.requests.length, asked);
  await jellyfin.performJellyfinSync();
  assert.ok(server.requests.length > asked);

  const off = await jellyfinHarness({ fetch: async () => { throw new TypeError('Failed to fetch'); }, docs: { [SETTINGS]: connected() } });
  await off.jellyfin.performJellyfinSync({ automatic: true });
  assert.equal(off.ports.toasts.length, 0, 'un serveur éteint n’est pas une erreur');
  assert.equal(failure(off.ports).unreachable, true, 'gardé pour la prochaine ouverture');
  await off.jellyfin.performJellyfinSync();
  assert.equal(off.ports.toasts.length, 1, 'lancée à la main, elle le dit');

  const denied = fakeServer([]);
  denied.state.status = 401;
  const refused = await jellyfinHarness({ fetch: denied.fetchImpl, docs: { [SETTINGS]: connected() } });
  await refused.jellyfin.performJellyfinSync({ automatic: true });
  assert.match(String(refused.ports.toasts[0]?.message), /reconnecte ton compte/);
  assert.equal(failure(refused.ports).unreachable, false);
});

test('SEENIT-JELLYFIN-002 dates .NET et identifiants externes mal formés', () => {
  assert.equal(readJellyfinDate('2026-12-22T14:08:25.3414336Z'), Date.parse('2026-12-22T14:08:25.341Z'));
  assert.equal(readJellyfinDate('2026-12-22T14:08:25'), Date.parse('2026-12-22T14:08:25Z'));
  assert.equal(readJellyfinDate('0001-01-01T00:00:00.0000000Z'), null);
  assert.deepEqual(readJellyfinIds({ Tmdb: '603', IMDB: 'tt0133093', Tvdb: 'x' }), { tmdbId: 603, imdbId: 'tt0133093', tvdbId: null });
  assert.deepEqual(readJellyfinIds({ Tmdb: '0', Imdb: '133093' }), { tmdbId: null, imdbId: null, tvdbId: null });
});

test('SEENIT-SECURITY-008 le jeton Jellyfin est scellé par le backend, qui n’appelle jamais le serveur de l’utilisateur', async () => {
  const valid = { accessToken: 'jeton', serverUrl: SERVER, serverName: 'Salon', serverId: 'abc123', userId: 'def456', username: 'julian' };
  assert.deepEqual(parseJellyfinAccountInput(valid), valid);
  for (const bad of [null, [], {}, { ...valid, accessToken: '' }, { ...valid, accessToken: 'x'.repeat(513) }, { ...valid, serverUrl: 'ftp://x' }, { ...valid, serverUrl: 'https://a:b@x' }, { ...valid, userId: '../x' }]) assert.equal(parseJellyfinAccountInput(bad), null);

  const server = read('server.ts');
  const routes = server.slice(server.indexOf("app.get('/api/settings/jellyfin/token'"), server.indexOf('const readDownloadConfigSecret'));
  assert.equal((routes.match(/requireAuth, rateLimit\(/g) || []).length, 2);
  assert.match(routes, /accessToken: sealSettingsSecret\(SETTINGS_ENCRYPTION_KEY, jellyfinTokenAad\(uid\), accessToken\)/);
  assert.match(routes, /res\.set\('Cache-Control', 'private, no-store'\)/);
  assert.doesNotMatch(routes, /fetch\(/);
  assert.match(read('firestore.rules'), /\/settings\/jellyfin,\n\s+\['accessToken', 'accessTokenId'\]/);
  assert.match(read('firestore.rules'), /allow write: if [^\n]*jellyfinSecretsUntouched\(userId\)/);

  const { fetchImpl, requests } = fakeServer([]);
  const { ports, jellyfin } = await jellyfinHarness({ fetch: fetchImpl, docs: { [SETTINGS]: connected() } });
  await jellyfin.disconnectJellyfin('user-a', await jellyfin.loadJellyfinAccount('user-a'));
  assert.equal(ports.docs[SETTINGS], undefined);
  assert.ok(requests.some(request => request.url.pathname === '/Sessions/Logout'), 'le jeton est aussi révoqué chez Jellyfin');
});
