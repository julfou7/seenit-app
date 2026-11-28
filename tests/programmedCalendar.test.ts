import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { isAllowedServiceProxyPath } from '../src/features/downloads/downloadBackendSecurity.ts';

// Vrai module du calendrier : seuls les transports et le gate sont remplacés.
const bundle = await build({ entryPoints: ['src/features/downloads/programmedCalendar.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{ name: 'calendar-ports', setup(builder) {
    builder.onResolve({ filter: /\/(?:sonarrRadarr|sonarrRadarrTransport|downloadFeatureVisibility)$/ }, args => ({ path: args.path.split('/').at(-1) || '', namespace: 'ports' }));
    builder.onLoad({ filter: /.*/, namespace: 'ports' }, args => ({ contents: args.path === 'sonarrRadarr'
      ? 'export const cleanUrl=u=>String(u).replace(/\\/+$/,"");export const executeGet=async()=>{throw new Error("réseau réel interdit")};'
      : args.path === 'sonarrRadarrTransport' ? 'export const executePut=async()=>{throw new Error("réseau réel interdit")};export const executeArrInteractiveGet=executePut;export const executeDelete=executePut;'
      : 'export const isDownloadFeatureEnabled=c=>c.downloadsEnabled===true;' }));
  } }] });
type Item = { kind: string; id: number; seriesId?: number; date?: string; title?: string };
const calendar = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`) as {
  fetchProgrammedCalendar: (config: Record<string, unknown>, options: Record<string, unknown>) => Promise<{ items: Item[]; failures: string[] }>;
  programmedScope: (config: Record<string, unknown>) => string;
  unprogramItem: (config: Record<string, unknown>, item: Item, io: Record<string, unknown>) => Promise<'removed' | 'unmonitored'>;
  programmedDateLabel: (date: string | undefined, now: number) => string;
  movieRelease: (movie: Record<string, string>, now: number) => { date?: string; kind?: string; inCinemasPast: boolean };
  changeProgrammedQuality: (config: Record<string, unknown>, target: { kind: string; id: number }, preference: string, io: Record<string, unknown>) => Promise<void>;
  fetchWatchedMovie: (config: Record<string, unknown>, tmdbId: number, io: Record<string, unknown>, now: number) => Promise<Record<string, unknown> | null>;
};

const now = Date.parse('2026-11-07T12:00:00Z');
const config = { downloadsEnabled: true, sonarrUrl: 'http://sonarr/', sonarrApiKey: 's', radarrUrl: 'http://radarr', radarrApiKey: 'r' };

test('SEENIT-DOWNLOAD-013 #879 Programmés : seuls les éléments surveillés sans fichier, triés par date', async () => {
  const urls: string[] = [];
  const io = {
    get: async (url: string) => {
      urls.push(url);
      if (url.startsWith('http://sonarr/api/v3/calendar')) return [
        { id: 2, seriesId: 5, seasonNumber: 1, episodeNumber: 9, airDateUtc: '2026-11-21T20:00:00Z', monitored: true, series: { title: 'A', tmdbId: 77, monitored: true } },
        { id: 1, seriesId: 5, seasonNumber: 1, episodeNumber: 8, airDateUtc: '2026-11-14T20:00:00Z', monitored: true, hasFile: false, series: { title: 'A', tmdbId: 77, monitored: true } },
        { id: 3, seriesId: 5, seasonNumber: 1, episodeNumber: 10, airDateUtc: '2026-11-28T20:00:00Z', monitored: false, series: { monitored: true } },
        { id: 4, seriesId: 6, seasonNumber: 1, episodeNumber: 1, airDateUtc: '2026-11-10T20:00:00Z', monitored: true, series: { monitored: false } },
        { id: 5, seriesId: 6, seasonNumber: 1, episodeNumber: 2, airDateUtc: '2026-11-11T20:00:00Z', monitored: true, hasFile: true, series: { monitored: true } }
      ];
      if (url.startsWith('http://radarr/api/v3/calendar')) return [
        { id: 9, title: 'Film', tmdbId: 83533, monitored: true, hasFile: false, inCinemas: '2026-10-01', digitalRelease: '2026-12-17' },
        { id: 10, title: 'Déjà là', monitored: true, hasFile: true }
      ];
      if (url.includes('/api/v3/wanted/missing')) return { page: 1, records: [] };
      throw new Error(url);
    },
    put: async () => undefined
  };
  const result = await calendar.fetchProgrammedCalendar(config, { now, io });
  assert.deepEqual(result.items.map(item => `${item.kind}:${item.id}`), ['episode:1', 'episode:2', 'movie:9']);
  assert.equal(result.items[2].date, '2026-12-17', 'la sortie future la plus proche, pas le cinéma passé');
  assert.deepEqual(result.failures, []);
  assert.ok(urls.filter(url => url.includes('/calendar')).every(url => url.includes('unmonitored=false')));
  // En PWA, le calendrier passe par le proxy serveur : chaque URL émise doit y être acceptée.
  assert.ok(urls.every(url => isAllowedServiceProxyPath(url, 'GET')), urls.join(' '));
  // Panne d'une source : signalée, jamais confondue avec « rien de programmé ».
  const down = await calendar.fetchProgrammedCalendar(config, { now, io: { ...io, get: async (url: string) => { if (url.startsWith('http://sonarr')) throw new Error('503'); return io.get(url); } } });
  assert.deepEqual([down.failures, down.items.map(item => item.id)], [['Sonarr'], [9]]);
  // Page de connexion HTML d'un proxy (HTTP 200) : panne, pas calendrier vide.
  const html = await calendar.fetchProgrammedCalendar(config, { now, io: { ...io, get: async () => '<html>login</html>' } });
  assert.deepEqual([...html.failures].sort(), ['Radarr', 'Sonarr']);
  // Téléchargements désactivés : aucun appel.
  urls.length = 0;
  assert.deepEqual((await calendar.fetchProgrammedCalendar({ ...config, downloadsEnabled: false }, { now, io })).items, []);
  assert.equal(urls.length, 0);
});

test('SEENIT-DOWNLOAD-013 #879 Annuler une programmation : épisode et film avec fichier perdent la surveillance, film sans fichier quitte Radarr', async () => {
  const puts: Array<{ url: string; body: Record<string, unknown> }> = [];
  const gets: string[] = [];
  const deletes: string[] = [];
  const io = { get: async (url: string) => { gets.push(url); const id = Number(url.split('/').pop()); return { id, monitored: true, title: 'x', hasFile: id === 10 }; }, put: async (url: string, body: Record<string, unknown>) => { puts.push({ url, body }); }, delete: async (url: string) => { deletes.push(url); } };
  assert.equal(await calendar.unprogramItem(config, { kind: 'episode', id: 801, seriesId: 5 }, io), 'unmonitored');
  // Retour terrain du 16/11 (« La Guerre des mondes » resté dans Radarr en non surveillé) : film sans fichier supprimé.
  assert.equal(await calendar.unprogramItem(config, { kind: 'movie', id: 9 }, io), 'removed');
  assert.equal(await calendar.unprogramItem(config, { kind: 'movie', id: 10 }, io), 'unmonitored', 'film avec fichier : jamais supprimé');
  assert.deepEqual(puts.map(put => [put.url, put.body.monitored, put.body.title]), [['http://sonarr/api/v3/episode/801', false, 'x'], ['http://radarr/api/v3/movie/10', false, 'x']]);
  assert.deepEqual(deletes, ['http://radarr/api/v3/movie/9?deleteFiles=false']);
  assert.ok(gets.every(url => isAllowedServiceProxyPath(url, 'GET')) && puts.every(put => isAllowedServiceProxyPath(put.url, 'PUT')) && deletes.every(url => isAllowedServiceProxyPath(url, 'DELETE')), 'déprogrammer passe le proxy PWA');
  await assert.rejects(calendar.unprogramItem({ ...config, downloadsEnabled: false }, { kind: 'movie', id: 9 }, io));
  assert.equal(calendar.programmedDateLabel(undefined, now), 'Date à venir');
  assert.equal(calendar.programmedDateLabel('2026-11-08T12:00:00Z', now), 'Demain');
  // La liste est liée au serveur qui l'a fournie : une autre URL ou clé change la portée.
  assert.notEqual(calendar.programmedScope(config), calendar.programmedScope({ ...config, sonarrUrl: 'http://autre' }));
  assert.equal(calendar.programmedScope(config), calendar.programmedScope({ ...config, sonarrUrl: 'http://sonarr' }));
  const section = readFileSync('src/components/ProgrammedSection.tsx', 'utf8');
  // SEENIT-DOWNLOAD-016 : la liste vient de l'état Sonarr/Radarr synchronisé, lié au compte et au serveur.
  assert.match(section, /if \(useArrSyncStore\.getState\(\)\.snapshot\?\.key === arrSyncKey\(\)\) return true;/, 'Annuler refuse une portée changée');
  assert.match(section, /useEffect\(\(\) => \{ void useArrSyncStore\.getState\(\)\.sync\(\); \}, \[refreshKey, scope\]\);/, 'resynchronisée quand la portée change');
  assert.match(readFileSync('src/store/arrSyncStore.ts', 'utf8'), /if \(arrSyncKey\(\) !== key \|\| id !== sequence\) return;/, 'réponse d’une ancienne portée ignorée');
  assert.match(section, /else series\.set\(item\.seriesId, /, 'groupé par identifiant Sonarr exact, jamais par titre');
});

// Retour terrain du 08/11 sur la v1.4.280 : qualité affichée, menu ⋯ « changer la qualité », date d'un film
// selon la sortie dont il s'agit (« Le Chat Chapeauté » : déjà au cinéma, numérique pas encore annoncé).
test('SEENIT-DOWNLOAD-015 Programmés : qualité réelle, sortie numérique distinguée du cinéma, qualité modifiable', async () => {
  const profiles = [{ id: 4, name: 'HD-1080p' }, { id: 5, name: 'Ultra-HD' }, { id: 6, name: 'Any' }];
  const io = {
    get: async (url: string) => {
      if (url.endsWith('/api/v3/qualityprofile')) return profiles;
      if (url.startsWith('http://sonarr/api/v3/calendar')) return [{ id: 1, seriesId: 5, seasonNumber: 1, episodeNumber: 8, airDateUtc: '2026-11-14T20:00:00Z', monitored: true, series: { title: 'A', tmdbId: 77, monitored: true, qualityProfileId: 4 } }];
      if (url.startsWith('http://radarr/api/v3/calendar')) return [
        { id: 9, title: 'Avant le cinéma', tmdbId: 1, monitored: true, qualityProfileId: 5, inCinemas: '2026-11-20', digitalRelease: '2027-01-20' },
        { id: 10, title: 'Cinéma seul', tmdbId: 2, monitored: true, qualityProfileId: 6, inCinemas: '2026-12-09' }];
      if (url.startsWith('http://radarr/api/v3/movie?tmdbId=3')) return [{ id: 30, tmdbId: 3, qualityProfileId: 4, inCinemas: '2026-11-04' }];
      if (url.startsWith('http://radarr/api/v3/movie?tmdbId=')) return [];
      if (url.includes('/api/v3/wanted/missing')) return { page: 1, records: [] };
      throw new Error(url);
    },
    put: async () => undefined
  };
  const { items } = await calendar.fetchProgrammedCalendar(config, { now, io });
  assert.deepEqual(items.map(item => [item.id, (item as Record<string, unknown>).quality, item.date, (item as Record<string, unknown>).dateKind]), [
    [1, '1080p', '2026-11-14T20:00:00Z', undefined],
    [10, 'Any', '2026-12-09', 'cinema'],
    [9, '4K', '2027-01-20', 'digital'],
  ], 'la date utile est la sortie numérique, pas la salle ; le profil inconnu garde son nom');
  assert.deepEqual(calendar.movieRelease({ inCinemas: '2026-11-04' }, now), { date: undefined, kind: undefined, inCinemasPast: true });
  // Film suivi absent du calendrier : déjà au cinéma, sans date numérique ; un film inconnu de Radarr rend null.
  assert.deepEqual(await calendar.fetchWatchedMovie(config, 3, io, now), { id: 30, date: undefined, dateKind: undefined, inCinemasPast: true, quality: '1080p' });
  assert.equal(await calendar.fetchWatchedMovie(config, 404, io, now), null);
  // Changer la qualité : le profil 4K de SeenIt (explicite d'abord, sinon déduit) sur le film ou la série.
  const puts: Array<[string, unknown]> = [];
  const change = { get: async (url: string) => url.endsWith('/qualityprofile') ? profiles : { id: 9, qualityProfileId: 4, title: 'x' }, put: async (url: string, body: { qualityProfileId: number }) => { puts.push([url, body.qualityProfileId]); } };
  await calendar.changeProgrammedQuality(config, { kind: 'movie', id: 9 }, '4k', change);
  await calendar.changeProgrammedQuality({ ...config, sonarr1080pProfileId: 6 }, { kind: 'series', id: 5 }, '1080p', change);
  await calendar.changeProgrammedQuality(config, { kind: 'movie', id: 9 }, '1080p', change);
  assert.deepEqual(puts, [['http://radarr/api/v3/movie/9', 5], ['http://sonarr/api/v3/series/5', 6]], 'profil déjà en place : aucune écriture');
  assert.ok(puts.every(([url]) => isAllowedServiceProxyPath(url, 'PUT')) && isAllowedServiceProxyPath('http://radarr/api/v3/movie?tmdbId=3', 'GET') && isAllowedServiceProxyPath('http://radarr/api/v3/qualityprofile', 'GET'), 'passe le proxy PWA');
  const section = readFileSync('src/components/ProgrammedSection.tsx', 'utf8');
  assert.match(section, /const items = hideQueuedProgrammed\(hideSeenWanted\(\(snapshot\?\.programmed\?\.items \|\| \[\]\)/,'bug d’affichage du 08/11 : la copie synchronisée reste affichée à la réouverture');
  assert.match(section, /notifyArrWrite\(media\);/, 'changer la qualité resynchronise l’état et la fiche');
});

// Décision du propriétaire du 09/11 (« pourquoi je ne vois pas tous ces films ») : ce que Sonarr/Radarr cherchent
// encore — surveillé, déjà sorti, sans fichier — figure dans Programmés, marqué « recherché ».
test('SEENIT-DOWNLOAD-020 Programmés : les recherchés (wanted/missing) rejoignent la liste, sans doublon, après les sorties à venir', async () => {
  const urls: string[] = [];
  const io = {
    get: async (url: string) => {
      urls.push(url);
      if (url.endsWith('/api/v3/qualityprofile')) return [];
      if (url.startsWith('http://sonarr/api/v3/calendar')) return [{ id: 1, seriesId: 5, seasonNumber: 2, episodeNumber: 3, airDateUtc: '2026-11-14T20:00:00Z', monitored: true, series: { title: 'A', tmdbId: 77, monitored: true } }];
      if (url.startsWith('http://sonarr/api/v3/wanted/missing')) return { page: 1, totalRecords: 4, records: [
        { id: 7, seriesId: 5, seasonNumber: 2, episodeNumber: 1, airDateUtc: '2026-10-31T20:00:00Z', monitored: true, hasFile: false, series: { title: 'A', tmdbId: 77, monitored: true } },
        { id: 8, seriesId: 5, seasonNumber: 2, episodeNumber: 2, airDateUtc: '2026-11-06T20:00:00Z', monitored: true, series: { title: 'A', tmdbId: 77, monitored: true } },
        { id: 1, seriesId: 5, seasonNumber: 2, episodeNumber: 3, airDateUtc: '2026-11-14T20:00:00Z', monitored: true, series: { title: 'A', tmdbId: 77, monitored: true } },
        { id: 9, seriesId: 6, seasonNumber: 1, episodeNumber: 1, airDateUtc: '2026-11-01T20:00:00Z', monitored: true, series: { title: 'B', monitored: false } }
      ] };
      if (url.startsWith('http://radarr/api/v3/calendar')) return [];
      if (url.startsWith('http://radarr/api/v3/wanted/missing')) return { page: 1, records: [
        { id: 40, title: 'Blade Runner 2049', tmdbId: 335984, monitored: true, hasFile: false, isAvailable: true, inCinemas: '2017-10-04', digitalRelease: '2018-01-16' },
        { id: 41, title: 'Le Chat Chapeauté', tmdbId: 1234, monitored: true, hasFile: false, isAvailable: false, inCinemas: '2026-11-04' },
        { id: 42, title: 'Annoncé', tmdbId: 55, monitored: true, hasFile: false, isAvailable: false, digitalRelease: '2027-06-01' },
        { id: 43, title: 'Déjà là', monitored: true, hasFile: true, isAvailable: true }
      ] };
      throw new Error(url);
    },
    put: async () => undefined
  };
  const { items, failures } = await calendar.fetchProgrammedCalendar(config, { now, io });
  assert.deepEqual(failures, []);
  const flags = (item: Record<string, unknown>) => `${item.kind}:${item.id}${item.wanted ? ':recherché' : ''}${item.inCinemasPast ? ':salle' : ''}`;
  assert.deepEqual(items.map(item => flags(item as unknown as Record<string, unknown>)), ['episode:1', 'movie:42', 'episode:8:recherché', 'episode:7:recherché', 'movie:40:recherché', 'movie:41:salle'],
    'à venir par date, puis recherchés du plus récent au plus ancien ; une série non surveillée et un film présent sont exclus');
  assert.ok(urls.includes('http://sonarr/api/v3/wanted/missing?page=1&pageSize=100&monitored=true&includeSeries=true&sortKey=episodes.airDateUtc&sortDirection=descending'));
  assert.ok(urls.includes('http://radarr/api/v3/wanted/missing?page=1&pageSize=100&monitored=true'));
  assert.ok(urls.every(url => isAllowedServiceProxyPath(url, 'GET')), 'lecture acceptée par le proxy PWA');
  // Une page wanted illisible est une panne de la source, jamais « rien de recherché » ; revue Codex #923 : le
  // calendrier lu correctement reste affiché (les sorties à venir ne disparaissent pas).
  for (const broken of [async () => '<html>login</html>', async () => { throw new Error('504'); }]) {
    const partial = await calendar.fetchProgrammedCalendar(config, { now, io: { ...io, get: async (url: string) => url.includes('wanted/missing') ? broken() : io.get(url) } });
    assert.deepEqual([...partial.failures].sort(), ['Radarr', 'Sonarr']);
    assert.deepEqual(partial.items.map(item => `${item.kind}:${item.id}`), ['episode:1'], 'calendrier conservé, recherchés absents');
  }
  // Et l'inverse : calendrier en panne, recherchés lus.
  const noCalendar = await calendar.fetchProgrammedCalendar(config, { now, io: { ...io, get: async (url: string) => url.includes('/calendar') ? Promise.reject(new Error('503')) : io.get(url) } });
  assert.deepEqual([[...noCalendar.failures].sort(), noCalendar.items.length], [['Radarr', 'Sonarr'], 6]);
});

test('SEENIT-DOWNLOAD-020 Programmés : vue compacte par défaut, détaillée au choix, mémorisée par compte', () => {
  const section = readFileSync('src/components/ProgrammedSection.tsx', 'utf8');
  assert.match(section, /useState<ProgrammedLayout>\(\(\) => readUserScopedJson<ProgrammedLayout>\(auth\.currentUser\?\.uid, LAYOUT_FIELD, 'compact'\) === 'detailed' \? 'detailed' : 'compact'\)/, 'compact par défaut, relu par compte');
  assert.match(section, /const switchLayout = \(next: ProgrammedLayout\) => \{ setLayout\(next\); writeUserScopedJson\(auth\.currentUser\?\.uid, LAYOUT_FIELD, next\); \};/, 'choix mémorisé par compte');
  assert.match(section, /aria-label="Programmés en compact" aria-pressed=\{compact\}/);
  assert.match(section, /aria-label="Programmés en détaillé" aria-pressed=\{!compact\}/);
  assert.match(section, /\{card\.episodes && episodesOpen\(card\) && card\.episodes\.rows\}/, 'compact : épisodes repliés jusqu’au chevron');
  assert.match(section, /item\.wanted \? `Sorti \$\{pastDayLabel\(item\.date\)\} · \$\{item\.diskFull \? 'disque plein' : item\.freeSpace !== undefined \? 'disque presque plein' : 'recherché'\}` : programmedDateLabel\(item\.date\)/, 'un recherché dit sa vraie date de sortie et, le cas échéant, le disque plein');
  assert.match(readFileSync('src/screens/downloads.css', 'utf8'), /\.programmed-compact__title \{[^}]*overflow-wrap:anywhere/, 'titre entier en compact');
  // Retour terrain du 09/11 : « supprime Sonarr et Radarr sous le titre, y a pas besoin ».
  assert.match(section, /meta: meta\('Série', first\.quality, /);
  assert.match(section, /meta: meta\('Film', movie\.quality\)/);
  assert.match(section, /meta: meta\(requestScope\(entry\), quality\)/);
  assert.doesNotMatch(section, /'(?:Série|Film) · (?:Sonarr|Radarr)'|isTv \? 'Sonarr' : 'Radarr', quality/);
});

// Retour terrain du 09/11 sur la v1.4.284 (MobLand, 9 épisodes) : « il faut que je puisse masquer le détail de tous
// les épisodes, ça prend toute la place ».
test('SEENIT-DOWNLOAD-020 détaillé : les épisodes se replient, repliés par défaut au-delà de 3, choix gardé', () => {
  const section = readFileSync('src/components/ProgrammedSection.tsx', 'utf8');
  assert.match(section, /export const EPISODES_OPEN_MAX = 3;\nexport const episodesOpenByDefault = \(layout: ProgrammedLayout, count: number\) => layout === 'detailed' && count <= EPISODES_OPEN_MAX;/, 'compact toujours replié ; détaillé déplié jusqu’à 3');
  assert.match(section, /episodesChoice\.get\(`\$\{layout\}:\$\{card\.key\}`\) \?\? episodesOpenByDefault\(layout, card\.episodes!\.count\)/, 'un choix explicite l’emporte, même si le nombre d’épisodes change');
  assert.match(section, /className="programmed__episodes-toggle" aria-expanded=\{episodesOpen\(card\)\}/);
  assert.match(section, /if \(open\) return `Masquer \$\{target\}`;\n\s+return `Voir \$\{target\}\$\{wanted \? ` · \$\{wanted\} recherché\$\{wanted > 1 \? 's' : ''\}` : ''\}`;/, '« Voir les 9 épisodes · 8 recherchés » / « Masquer les 9 épisodes »');
  assert.match(readFileSync('src/screens/downloads.css', 'utf8'), /\.programmed__episodes-toggle \{[^}]*min-height:44px/, 'cible de 44 px');
});

// Retour terrain du 15/11 (Dexter : Résurrection) : S02E03 diffusé dimanche soir aux États-Unis affichait « Sortie
// demain » en France, et les épisodes recherchés bloqués par un disque plein disaient « pas encore de version ».
test('Programmés : jour de diffusion de la chaîne, et disque plein prouvé par les règles de Sonarr/Radarr', async () => {
  const sunday = new Date(2026, 10, 15, 15, 16).getTime();
  const roots = [{ path: '/data/series', freeSpace: 900 * 1024 * 1024 }];
  const rules = (free: number) => async (url: string) => {
    if (url.includes('/calendar')) return url.startsWith('http://sonarr') ? [
      { id: 3, seriesId: 8, seasonNumber: 2, episodeNumber: 3, airDate: '2026-11-15', airDateUtc: '2026-11-16T02:00:00Z', monitored: true, series: { title: 'Dexter : Résurrection', monitored: true, qualityProfileId: 4, path: '/data/series/Dexter Resurrection', runtime: 55 } },
    ] : [];
    if (url.includes('wanted/missing')) return { records: url.startsWith('http://sonarr') ? [
      { id: 1, seriesId: 8, seasonNumber: 2, episodeNumber: 1, airDate: '2026-11-01', airDateUtc: '2026-11-02T02:00:00Z', monitored: true, series: { title: 'Dexter : Résurrection', monitored: true, qualityProfileId: 4, path: '/data/series/Dexter Resurrection', runtime: 55 } },
      // Revue Codex #1049 : la durée de l'épisode prime sur celle de la série (20 min × 35 Mo tiennent dans 900 Mo).
      { id: 2, runtime: 20, seriesId: 8, seasonNumber: 2, episodeNumber: 2, airDate: '2026-11-01', airDateUtc: '2026-11-02T02:00:00Z', monitored: true, series: { title: 'Dexter : Résurrection', monitored: true, qualityProfileId: 4, path: '/data/series/Dexter Resurrection', runtime: 55 } },
    ] : [] };
    if (url.endsWith('/rootfolder')) return roots.map(root => ({ ...root, freeSpace: free }));
    if (url.endsWith('/config/mediamanagement')) return { minimumFreeSpaceWhenImporting: 100, skipFreeSpaceCheckWhenImporting: false };
    if (url.endsWith('/qualitydefinition')) return [{ quality: { id: 18 }, minSize: 35 }, { quality: { id: 19 }, minSize: 35 }];
    if (url.endsWith('/qualityprofile')) return [{ id: 4, name: '4K', items: [{ allowed: true, quality: { id: 18 } }, { allowed: false, quality: { id: 1 } }, { name: 'WEB 2160p', allowed: true, items: [{ allowed: false, quality: { id: 19 } }] }] }];
    throw new Error(url);
  };
  const urls: string[] = [];
  const full = await calendar.fetchProgrammedCalendar(config, { now: sunday, io: { get: async (url: string) => { urls.push(url); return rules(900 * 1024 * 1024)(url); }, put: async () => undefined } });
  const byId = new Map(full.items.map(item => [item.id, item as Item & { wanted?: boolean; diskFull?: boolean }]));
  assert.equal(calendar.programmedDateLabel(byId.get(3)?.date, sunday), "Aujourd'hui", 'jour de la chaîne, pas le lendemain UTC');
  assert.equal(byId.get(3)?.wanted, true, 'retour du 15/11 (v1.4.314) : sorti dès son jour de diffusion local');
  assert.deepEqual([byId.get(1)?.wanted, byId.get(1)?.diskFull], [true, true], '900 Mo libres : même la plus petite version 4K (55 min × 35 Mo) est refusée');
  assert.deepEqual([byId.get(2)?.wanted, byId.get(2)?.diskFull], [true, undefined], 'épisode court : une version tient, rien n’est prouvé');
  // Revue Codex #1049 : spécial (pas de taille minimale chez Sonarr) et casse des chemins Linux.
  const { parseDiskRules, proveDiskFull } = await import('../src/features/downloads/arrDiskSpace.ts');
  const disk = parseDiskRules([{ path: '/data/TV', freeSpace: 100 * 1024 * 1024 }, { path: '/data/tv', freeSpace: 10_000 * 1024 * 1024 }], { minimumFreeSpaceWhenImporting: 100 }, [{ quality: { id: 18 }, minSize: 35 }], [{ id: 4, items: [{ allowed: true, quality: { id: 18 } }] }]);
  assert.equal(proveDiskFull(disk, { path: '/data/tv/Show', runtime: 55, profileId: 4 }), false, 'la bonne racine, casse comprise');
  assert.equal(proveDiskFull(disk, { path: '/data/TV/Show', runtime: 55, profileId: 4 }), true);
  assert.equal(proveDiskFull(disk, { path: '/data/TV/Show', runtime: 55, profileId: 4, special: true }), false, 'spécial : rien de prouvé');
  assert.equal(proveDiskFull(parseDiskRules([{ path: 'D:\\Series', freeSpace: 0 }], { minimumFreeSpaceWhenImporting: 100 }, [], [{ id: 4, items: [{ allowed: true, quality: { id: 1 } }] }]), { path: 'd:\\series\\Show', runtime: 55, profileId: 4 }), true, 'chemin Windows : casse ignorée');
  assert.match(readFileSync('src/components/ProgrammedSection.tsx', 'utf8'), /const pastDayLabel = \(date\?: string\) => date \? new Date\(dayTime\(date\)\)/, 'revue Codex #1049 : date passée lue comme un jour local');
  assert.ok(urls.every(url => isAllowedServiceProxyPath(url, 'GET')), 'lectures acceptées par le proxy PWA');
  // Assez de place : recherché ordinaire. Règles illisibles : rien n'est prouvé.
  const roomy = await calendar.fetchProgrammedCalendar(config, { now: sunday, io: { get: rules(500 * 1024 * 1024 * 1024), put: async () => undefined } });
  assert.equal((roomy.items.find(item => item.id === 1) as { diskFull?: boolean }).diskFull, undefined);
  const unknown = await calendar.fetchProgrammedCalendar(config, { now: sunday, io: { get: async (url: string) => url.endsWith('/rootfolder') ? Promise.reject(new Error('503')) : rules(0)(url), put: async () => undefined } });
  assert.equal((unknown.items.find(item => item.id === 1) as { diskFull?: boolean }).diskFull, undefined);
});

// Retour terrain du 15/11 sur la v1.4.314 : « La Guerre des mondes » et S02E03 disponibles, sans « Disque plein » ;
// les vraies versions sont plus grosses que la taille minimale du profil.
test('issue #1050 un groupe de qualités désactivé n’entre pas dans la preuve de disque plein, même avec des enfants cochés', async () => {
  const { parseDiskRules, proveDiskFull } = await import('../src/features/downloads/arrDiskSpace.ts');
  const roots = [{ path: '/data/tv', freeSpace: 900 * 1024 * 1024 }];
  const definitions = [{ quality: { id: 7 }, minSize: 35 }, { quality: { id: 1 }, minSize: 0 }, { quality: { id: 2 }, minSize: 0 }];
  const allowed = { allowed: true, quality: { id: 7 } };
  const disabledGroup = { allowed: false, items: [{ allowed: true, quality: { id: 1 } }] };
  const target = { path: '/data/tv/Show', runtime: 55, profileId: 4 };
  assert.equal(proveDiskFull(parseDiskRules(roots, { minimumFreeSpaceWhenImporting: 100 }, definitions, [{ id: 4, items: [allowed] }]), target), true);
  assert.equal(proveDiskFull(parseDiskRules(roots, { minimumFreeSpaceWhenImporting: 100 }, definitions, [{ id: 4, items: [allowed, disabledGroup] }]), target), true, 'le groupe désactivé est ignoré');
  const enabledGroup = { allowed: true, items: [{ allowed: false, quality: { id: 2 } }] };
  assert.equal(proveDiskFull(parseDiskRules(roots, { minimumFreeSpaceWhenImporting: 100 }, definitions, [{ id: 4, items: [allowed, enabledGroup] }]), target), false, 'un groupe autorisé compte toutes ses qualités');
});

test('Programmés : disque plein prouvé par les versions réellement proposées, avec lecture bornée', async () => {
  const sunday = new Date(2026, 10, 15, 16, 31).getTime();
  const reads: string[] = [];
  const get = async (url: string) => {
    if (url.includes('/calendar')) return url.startsWith('http://sonarr') ? [
      { id: 3, seriesId: 8, seasonNumber: 2, episodeNumber: 3, airDate: '2026-11-15', airDateUtc: '2026-11-16T02:00:00Z', monitored: true, series: { title: 'Dexter : Résurrection', monitored: true, qualityProfileId: 4 } },
    ] : [];
    if (url.includes('wanted/missing')) return { records: url.startsWith('http://radarr') ? [
      { id: 21, title: 'La Guerre des mondes', tmdbId: 755898, monitored: true, isAvailable: true, qualityProfileId: 6 },
      { id: 22, title: 'Heartland', tmdbId: 1, monitored: true, isAvailable: true, qualityProfileId: 6 },
    ] : [] };
    if (url.endsWith('/qualityprofile')) return [{ id: 4, name: 'UHD' }, { id: 6, name: 'HD-1080p' }];
    if (url.includes('/api/v3/release?')) {
      reads.push(url);
      const disk = { approved: false, rejections: ['Not enough free space'], protocol: 'torrent', seeders: 20 };
      if (url.endsWith('episodeId=3')) return [{ ...disk, title: 'Dexter.Resurrection.S02E03.2160p.WEB-DL', quality: { quality: { name: 'WEBDL-2160p', resolution: 2160 } } }];
      if (url.endsWith('movieId=21')) return [{ ...disk, title: 'La.Guerre.des.mondes.2025.1080p.WEB-DL', quality: { quality: { name: 'WEBDL-1080p', resolution: 1080 } } }];
      return [];
    }
    throw new Error(url);
  };
  const io = { get, put: async () => undefined };
  const cfg = { ...config, sonarr4kProfileId: 4, radarr1080pProfileId: 6 };
  const api = calendar as unknown as { checkWantedReleases: (items: Item[], previous: Item[], now: number, read: (item: Item) => Promise<unknown>) => Promise<void>; wantedReleaseReader: (config: Record<string, unknown>, io: Record<string, unknown>) => (item: Item) => Promise<unknown> };
  // Chemin de production (arrSyncStore) : liste lue, puis versions vérifiées sur la liste complète.
  const sync = async (at: number, previous: Item[]) => { const result = await calendar.fetchProgrammedCalendar(cfg, { now: at, io }); await api.checkWantedReleases(result.items, previous, at, api.wantedReleaseReader(cfg, io)); return result; };
  const first = await sync(sunday, []);
  const flags = (items: Item[]) => items.map(item => `${item.id}:${(item as { wanted?: boolean }).wanted ? 'recherché' : '-'}:${(item as { diskFull?: boolean }).diskFull ? 'plein' : '-'}`).sort();
  assert.deepEqual(flags(first.items), ['21:recherché:plein', '22:recherché:-', '3:recherché:plein'], 'S02E03 sorti le jour même ; disque prouvé par les versions ; Heartland sans version reste recherché');
  assert.ok(reads.every(url => isAllowedServiceProxyPath(url, 'GET')), 'lecture des versions acceptée par le proxy PWA');
  // Synchronisation suivante, moins de 3 h après : rien n'est relu, le résultat est repris.
  reads.length = 0;
  const again = await sync(sunday + 60_000, first.items);
  assert.deepEqual([reads.length, flags(again.items)], [0, flags(first.items)]);
  // Au-delà, une relecture a lieu (au plus 8 titres par synchronisation).
  const later = await sync(sunday + 4 * 3_600_000, again.items);
  assert.match(readFileSync('src/store/arrSyncStore.ts', 'utf8'), /const coverage = coverArrLibrary\(programmed, imports\.pending\);[\s\S]*?const checks = items \? checkWantedReleases\(items, previous, Date\.now\(\), wantedReleaseReader\(config\), releaseChecking \? 0 : undefined\) : null;[\s\S]*?set\(\{ snapshot \}\);/, 'revue Codex #1053 : après la consolidation de la liste ; retour du 15/11 : listes affichées sans attendre');
  assert.equal(reads.length, 3);
  assert.deepEqual(flags(later.items), flags(first.items));
  const source = readFileSync('src/features/downloads/programmedCalendar.ts', 'utf8');
  assert.match(source, /export const RELEASE_CHECKS_PER_SYNC = 4;/);
  assert.match(source, /for \(const item of due\.slice\(0, limit\)\) \{/, 'retour du 15/11 (« timeout ») : lectures une par une');
});

// Revue Codex #1053 : preuve refaite si la qualité change ; une lecture en échec laisse passer les suivants.
test('Programmés : vérification des versions refaite au changement de qualité, rotation malgré les échecs', async () => {
  const { checkWantedReleases, RELEASE_CHECKS_PER_SYNC } = calendar as unknown as { checkWantedReleases: (items: Array<Record<string, unknown>>, previous: Array<Record<string, unknown>>, now: number, read: (item: Record<string, unknown>) => Promise<unknown>) => Promise<void>; RELEASE_CHECKS_PER_SYNC: number };
  const now = 1_000_000_000;
  const proven = [{ kind: 'movie', id: 1, wanted: true, quality: '4K', profileId: 4, diskFull: true, releaseCheckedAt: now - 60_000, releaseScope: '4|4K', releaseAttemptAt: now - 60_000 }];
  const changed: Array<Record<string, unknown>> = [{ kind: 'movie', id: 1, wanted: true, quality: '1080p', profileId: 6 }];
  let reads = 0;
  await checkWantedReleases(changed, proven, now, async () => { reads++; return []; });
  assert.deepEqual([reads, changed[0].diskFull], [1, undefined], 'nouvelle qualité : relue, l’ancienne preuve 4K n’est pas reprise');
  // 12 recherchés, lectures toujours en échec : la synchronisation suivante examine d'autres titres.
  const make = () => Array.from({ length: 12 }, (_, index) => ({ kind: 'episode', id: index + 1, wanted: true, quality: '4K' }));
  const first = make();
  const seen: number[] = [];
  await checkWantedReleases(first, [], now, async item => { seen.push(Number(item.id)); throw new Error('503'); });
  const second = make();
  const next: number[] = [];
  await checkWantedReleases(second, first, now + 60_000, async item => { next.push(Number(item.id)); throw new Error('503'); });
  assert.equal(seen.length, RELEASE_CHECKS_PER_SYNC);
  assert.ok(next.some(id => !seen.includes(id)), 'les titres non encore tentés passent en tête');
  assert.ok(second.every(item => !(item as { diskFull?: boolean }).diskFull), 'un échec ne prouve jamais le disque plein');
});

// Revue Codex #1056 : une relecture pendant la vérification garde ses résultats (report sans nouvelle lecture).
test('Programmés : les résultats de vérification sont reportés sur une copie plus récente', async () => {
  const api = calendar as unknown as { checkWantedReleases: (items: Array<Record<string, unknown>>, previous: Array<Record<string, unknown>>, now: number, read: () => Promise<unknown>, limit?: number) => Promise<void> };
  const checked = [{ kind: 'movie', id: 21, wanted: true, quality: '1080p', profileId: 6, diskFull: true, releaseCheckedAt: 1_000, releaseAttemptAt: 1_000, releaseScope: '6|1080p' }];
  const newer: Array<Record<string, unknown>> = [{ kind: 'movie', id: 21, wanted: true, quality: '1080p', profileId: 6 }, { kind: 'movie', id: 22, wanted: true, quality: '1080p', profileId: 6 }];
  let reads = 0;
  await api.checkWantedReleases(newer, checked, 2_000, async () => { reads++; return []; }, 0);
  assert.deepEqual([reads, newer[0].diskFull, newer[1].diskFull], [0, true, undefined]);
  const store = readFileSync('src/store/arrSyncStore.ts', 'utf8');
  assert.match(store, /const merged = latest\.programmed\.items\.map\(item => \(\{ \.\.\.item \}\)\);\n\s+void checkWantedReleases\(merged, items, Date\.now\(\), wantedReleaseReader\(config\), 0\);/);
});

// Retour terrain du 15/11 (v1.4.317, « c'est bien un problème de place », 1,2 Go libres sur D:) : taille minimale à 0
// dans Radarr et indexers en pause, rien n'est prouvable ; l'espace libre réel est montré, chiffré, sous 10 Go.
test('Programmés : espace libre réel montré quand il est bas, sans cause déclarée', async () => {
  const gib = 1024 ** 3;
  const get = (free: number) => async (url: string) => {
    if (url.includes('/calendar')) return [];
    if (url.includes('wanted/missing')) return { records: url.startsWith('http://radarr') ? [{ id: 21, title: 'La Guerre des mondes', tmdbId: 755898, monitored: true, isAvailable: true, qualityProfileId: 6, path: 'D:\\Films\\La Guerre des mondes (2025)', runtime: 91 }] : [] };
    if (url.endsWith('/rootfolder')) return [{ path: 'D:\\Films', freeSpace: free }];
    if (url.endsWith('/config/mediamanagement')) return { minimumFreeSpaceWhenImporting: 100 };
    if (url.endsWith('/qualitydefinition')) return [{ quality: { id: 7 }, minSize: 0 }];
    if (url.endsWith('/qualityprofile')) return [{ id: 6, name: 'HD-1080p', items: [{ allowed: true, quality: { id: 7 } }] }];
    throw new Error(url);
  };
  const low = await calendar.fetchProgrammedCalendar(config, { now, io: { get: get(1.2 * gib), put: async () => undefined } });
  const movie = low.items.find(item => item.id === 21) as Item & { diskFull?: boolean; freeSpace?: number };
  assert.deepEqual([movie.diskFull, Math.round((movie.freeSpace || 0) / gib * 10) / 10], [undefined, 1.2], 'pas de preuve (taille minimale 0), espace bas montré');
  const roomy = await calendar.fetchProgrammedCalendar(config, { now, io: { get: get(200 * gib), put: async () => undefined } });
  assert.equal((roomy.items.find(item => item.id === 21) as { freeSpace?: number }).freeSpace, undefined, 'assez de place : rien de plus');
  const section = readFileSync('src/components/ProgrammedSection.tsx', 'utf8');
  assert.match(section, /export const lowDiskPill = \(freeSpace: number\) => `Disque presque plein · \$\{formatFreeSpace\(freeSpace\)\} libres`;/);
  const { formatFreeSpace } = await import('../src/features/downloads/arrDiskSpace.ts');
  assert.equal(formatFreeSpace(1.2 * gib), '1,2 Go');
});
