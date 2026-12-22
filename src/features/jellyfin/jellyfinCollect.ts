/** SEENIT-JELLYFIN-002 : lecture de la bibliothèque Jellyfin, sans dépendance à Firestore, TMDB ou l'interface. */
export interface JellyfinExternalIds { tmdbId: number | null; imdbId: string | null; tvdbId: string | null }

export interface JellyfinItem {
  /** Identifiant Jellyfin du film ou de l'épisode. */
  itemId: string;
  mediaType: 'movie' | 'tv';
  /** Film, ou série parente d'un épisode (jamais l'épisode lui-même). */
  titleId: string;
  title: string;
  ids: JellyfinExternalIds;
  episodeTitle: string | null;
  season: number | null;
  /** Un fichier double (S01E01-E02) couvre plusieurs épisodes. */
  episodes: number[];
  playedAt: number | null;
}

export type JellyfinRead = (path: string, query: Record<string, string | number | boolean>) => Promise<Record<string, unknown>>;

const PAGE_SIZE = 500;
const MAX_PAGES = 400;
const SERIES_CHUNK = 50;
/** Borne du document de réglages quand une bibliothèque entière est marquée vue d’un coup. */
const MAX_RECENT_PLAYS = 3_000;
/** Une lecture est datée de son début, et peut finir après une synchro : la rapide relit deux jours en arrière. */
export const JELLYFIN_DELTA_OVERLAP_MS = 48 * 60 * 60 * 1000;

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asText = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const asIndex = (value: unknown): number | null => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

export function readJellyfinDate(value: unknown): number | null {
  const text = asText(value);
  if (!text) return null;
  // .NET écrit sept décimales ; une date sans fuseau est en UTC.
  const normalized = text.replace(/(\.\d{3})\d+/, '$1');
  const time = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(normalized) ? normalized : `${normalized}Z`);
  // `0001-01-01` est la date vide de .NET.
  return Number.isFinite(time) && time > 0 ? time : null;
}

export function readJellyfinIds(value: unknown): JellyfinExternalIds {
  const ids = new Map(Object.entries(asRecord(value)).map(([key, id]) => [key.toLowerCase(), String(id ?? '').trim()]));
  const tmdb = ids.get('tmdb') || '', imdb = ids.get('imdb') || '', tvdb = ids.get('tvdb') || '';
  return {
    tmdbId: /^[1-9]\d{0,9}$/.test(tmdb) ? Number(tmdb) : null,
    imdbId: /^tt\d+$/i.test(imdb) ? imdb.toLowerCase() : null,
    tvdbId: /^[1-9]\d*$/.test(tvdb) ? tvdb : null,
  };
}

function toItem(raw: unknown): JellyfinItem | null {
  const item = asRecord(raw), itemId = asText(item.Id), type = asText(item.Type);
  if (!itemId || (type !== 'Movie' && type !== 'Episode')) return null;
  const playedAt = readJellyfinDate(asRecord(item.UserData).LastPlayedDate);
  if (type === 'Movie') {
    return { itemId, mediaType: 'movie', titleId: itemId, title: asText(item.Name) || 'Film inconnu', ids: readJellyfinIds(item.ProviderIds), episodeTitle: null, season: null, episodes: [], playedAt };
  }
  const first = asIndex(item.IndexNumber), last = asIndex(item.IndexNumberEnd);
  const episodes = first === null ? [] : last !== null && last > first && last - first < 20 ? Array.from({ length: last - first + 1 }, (_, index) => first + index) : [first];
  return {
    itemId, mediaType: 'tv', titleId: asText(item.SeriesId), title: asText(item.SeriesName) || 'Série inconnue',
    // Les identifiants portés par l'épisode sont les siens : ceux de la série sont lus à part.
    ids: { tmdbId: null, imdbId: null, tvdbId: null },
    episodeTitle: asText(item.Name) || null, season: asIndex(item.ParentIndexNumber), episodes, playedAt,
  };
}

async function readPages(read: JellyfinRead, userId: string, query: Record<string, string>, onPage: (rows: unknown[], done: number, total: number) => boolean | void): Promise<void> {
  for (let page = 0, start = 0; page < MAX_PAGES; page += 1) {
    const data = await read('/Items', {
      userId, recursive: true, includeItemTypes: 'Movie,Episode', fields: 'ProviderIds', enableUserData: true, enableImages: false,
      ...query, startIndex: start, limit: PAGE_SIZE,
    });
    if (!Array.isArray(data.Items)) throw new Error('Réponse Jellyfin illisible.');
    const total = Number(data.TotalRecordCount) || 0;
    start += data.Items.length;
    if (onPage(data.Items, start, total) === false || data.Items.length === 0 || start >= total) return;
  }
  throw new Error('Bibliothèque Jellyfin trop grande pour être lue en entier.');
}

/** Films et épisodes vus, du plus récent au plus ancien ; `since` arrête la lecture à cette date. */
export async function collectJellyfinPlayed(read: JellyfinRead, userId: string, since: number | null, onProgress?: (done: number, total: number) => void): Promise<JellyfinItem[]> {
  const items: JellyfinItem[] = [], known = new Set<string>();
  await readPages(read, userId, { filters: 'IsPlayed', sortBy: 'DatePlayed,SortName', sortOrder: 'Descending,Ascending' }, (rows, done, total) => {
    for (const row of rows) {
      const item = toItem(row);
      if (!item || asRecord(asRecord(row).UserData).Played !== true || known.has(item.itemId)) continue;
      // Sans date, un Vu est classé en dernier : seule la synchro complète le lit.
      if (since !== null && (item.playedAt === null || item.playedAt < since)) return false;
      known.add(item.itemId);
      items.push(item);
    }
    onProgress?.(done, total);
  });
  return items;
}

/**
 * Titres explicitement « non vus ». Relancer une lecture remet `Played` à faux chez Jellyfin sans que l'utilisateur
 * ait rien démarqué : seul l'état remis à zéro (aucune lecture, aucune date, aucune position) vaut un retrait.
 */
export async function collectJellyfinUnplayed(read: JellyfinRead, userId: string, onProgress?: (done: number, total: number) => void): Promise<JellyfinItem[]> {
  const items: JellyfinItem[] = [];
  await readPages(read, userId, { filters: 'IsUnplayed', sortBy: 'SortName', sortOrder: 'Ascending' }, (rows, done, total) => {
    for (const row of rows) {
      const item = toItem(row), state = asRecord(asRecord(row).UserData);
      if (item && state.Played === false && state.PlayCount === 0 && !Number(state.PlaybackPositionTicks) && item.playedAt === null) items.push(item);
    }
    onProgress?.(done, total);
  });
  return items;
}

/** Complète chaque épisode avec les identifiants externes de sa série. */
export async function attachJellyfinSeriesIds(read: JellyfinRead, userId: string, items: readonly JellyfinItem[]): Promise<JellyfinItem[]> {
  const seriesIds = [...new Set(items.filter(item => item.mediaType === 'tv' && item.titleId).map(item => item.titleId))];
  const byId = new Map<string, JellyfinExternalIds>();
  for (let index = 0; index < seriesIds.length; index += SERIES_CHUNK) {
    const data = await read('/Items', { userId, ids: seriesIds.slice(index, index + SERIES_CHUNK).join(','), fields: 'ProviderIds', enableImages: false, enableUserData: false });
    if (!Array.isArray(data.Items)) throw new Error('Réponse Jellyfin illisible.');
    for (const row of data.Items) byId.set(asText(asRecord(row).Id), readJellyfinIds(asRecord(row).ProviderIds));
  }
  return items.map(item => item.mediaType === 'tv' && byId.has(item.titleId) ? { ...item, ids: byId.get(item.titleId) || item.ids } : item);
}

/** Lectures déjà traitées dans la fenêtre relue par la synchro rapide : un retrait fait dans SeenIt reste acquis. */
export const jellyfinPlayKey = (item: JellyfinItem): string => `${item.itemId}@${item.playedAt ?? 0}`;

export function planJellyfinCursor(played: readonly JellyfinItem[], previousCursor: number | null, now = Date.now()): { playCursor: number; recentPlays: string[] } {
  // L'horloge du serveur fait foi ; une date future (horloge déréglée) ne bloque pas les synchros suivantes.
  const dates = played.map(item => item.playedAt ?? 0).filter(date => date <= now + 60 * 60 * 1000);
  const playCursor = dates.reduce((latest, date) => Math.max(latest, date), previousCursor ?? 0);
  const recentPlays = played.filter(item => item.playedAt !== null && item.playedAt >= playCursor - JELLYFIN_DELTA_OVERLAP_MS).slice(0, MAX_RECENT_PLAYS).map(jellyfinPlayKey);
  return { playCursor, recentPlays };
}
