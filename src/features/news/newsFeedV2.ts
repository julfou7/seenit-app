import type { Show } from '../../types';
import type { TrailerVideo } from '../trailers/trailerPolicy';
import { classifyScoop, matchScoopToShow, type ScoopKind } from './newsScoopMatching.ts';

/**
 * #1211 : actualités v2. Trois sources, une seule liste :
 *  - les faits SeenIt (Firestore `users/{uid}/news`, produits par la synchro, #437) ;
 *  - les scoops presse (flux RSS publics, rapprochés sur l'appareil) ;
 *  - les bandes-annonces et teasers TMDB récents des séries suivies et des films à voir ;
 *  - les sorties en France des films à voir (cinéma, plateforme, télé), d'après TMDB.
 */

export type NewsCategory = 'scoop' | 'season' | 'video';

export interface StructuredNews {
  id: string;
  type: string;
  showId: string;
  showTitle?: string;
  message: string;
  description?: string;
  createdAt: number;
  /** Épisode annoncé (actualités écrites depuis 1.4.388 ; avant, lu dans le texte). */
  seasonNumber?: number;
  episodeNumber?: number;
  airDate?: string;
}

export interface ScoopPayload {
  id: string;
  source: string;
  sourceName: string;
  lang: 'fr' | 'en';
  title: string;
  url: string;
  publishedAt: number;
  categories?: string[];
  subjects?: string[];
  summary?: string;
  /** Image jointe par le flux (https, domaine de la source ou CDN AlloCiné). */
  image?: string;
}

export interface NewsFeedEntry {
  /** Identifiant d'affichage et d'état « lu ». */
  id: string;
  category: NewsCategory;
  /** Badge : type d'un fait SeenIt, nature d'un scoop, ou `TRAILER` / `TEASER`. */
  badge: string;
  show: Show;
  title: string;
  /** Résumé d'un scoop tel que le flux le donne (le titre seul est souvent allusif). */
  summary?: string;
  /** Carte sans date de publication (sortie à venir) : on n'affiche pas d'âge. */
  timeless?: boolean;
  /** Date de sortie annoncée (AAAA-MM-JJ) : saison ou film, pour la rangée « Prochaines sorties ». */
  releaseDate?: string;
  /** Image de l'article (scoop) quand le flux en fournit une. */
  image?: string;
  /** Autres articles sur la même œuvre, regroupés sous celui-ci. */
  related?: NewsFeedEntry[];
  /** Ligne de contexte : source et langue, plateforme, ou durée. */
  meta: string;
  at: number;
  /** Fait SeenIt : document Firestore à retirer une fois lu. */
  newsId?: string;
  url?: string;
  video?: TrailerVideo;
  lang?: 'fr' | 'en';
}

/** Séries dont on suit l'actualité : séries suivies, hors abandonnées et archivées. */
export function newsRelevantShows(shows: readonly Show[]): Show[] {
  return shows.filter(show => show.mediaType === 'tv' && show.status !== 'dropped' && !show.isArchived);
}

/**
 * Séries auxquelles un scoop peut se rattacher : aussi les séries terminées ou archivées (un reboot, une suite,
 * un spin-off les concerne), jamais les abandonnées.
 */
export function scoopRelevantShows(shows: readonly Show[]): Show[] {
  return shows.filter(show => show.mediaType === 'tv' && show.status !== 'dropped');
}

const FR_DATE = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** « 2027-02-22 » → « 22 février 2027 » (date TMDB, sans heure). */
export function formatAirDate(isoDate: string): string {
  const time = Date.parse(`${isoDate}T00:00:00Z`);
  return Number.isFinite(time) ? FR_DATE.format(new Date(time)) : isoDate;
}

/** Épisode annoncé par une actualité : champs dédiés, sinon le texte des actualités écrites avant 1.4.388. */
export function announcedEpisode(item: StructuredNews): { season: number; episode: number; airDate: string } | null {
  if (item.airDate && Number(item.seasonNumber) > 0) return { season: Number(item.seasonNumber), episode: Number(item.episodeNumber) || 1, airDate: item.airDate };
  const season = item.message.match(/Saison (\d+) arrive le (\d{4}-\d{2}-\d{2})/);
  if (!season) return null;
  const episode = (item.description || '').match(/l'épisode (\d+) de la saison/);
  return { season: Number(season[1]), episode: episode ? Number(episode[1]) : 1, airDate: season[2] };
}

/** Actualités de sortie : une seule carte par série (la plus récente), jamais une date déjà passée. */
const RELEASE_TYPES = new Set(['NEW_SEASON', 'DATE_ANNOUNCED', 'FINAL_SEASON']);
/** Une annulation, un renouvellement ou une fin restent 60 jours. */
export const NEWS_STATUS_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;

const localDay = (time: number) => {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

function releaseTitle(item: StructuredNews, announced: NonNullable<ReturnType<typeof announcedEpisode>>): string {
  const when = formatAirDate(announced.airDate);
  if (item.type === 'FINAL_SEASON') return `Saison ${announced.season}, la dernière, le ${when}`;
  if (announced.episode > 1) return `Reprise de la saison ${announced.season} (épisode ${announced.episode}) le ${when}`;
  return `Saison ${announced.season} le ${when}`;
}

const findShow = (shows: readonly Show[], showId: string) =>
  shows.find(show => String(show.id) === String(showId) || String(show.tmdbId) === String(showId));

/**
 * Faits SeenIt affichables : série encore suivie (hors abandonnée), et pas de « terminée » ni d'« archivée »
 * pour une série archivée ou terminée de regarder (le bruit du 28/08/2026 : des fins de séries jamais regardées).
 */
export function structuredEntries(news: readonly StructuredNews[], shows: readonly Show[], now = Date.now()): NewsFeedEntry[] {
  const today = localDay(now);
  const kept = new Map<string, NewsFeedEntry>();
  for (const item of news) {
    const show = findShow(shows, item.showId);
    if (!show || show.status === 'dropped') continue;
    // « Archivée » propose de désarchiver : c'est la seule actualité gardée pour une série archivée.
    if (item.type !== 'AUTO_ARCHIVED' && show.isArchived) continue;
    if (item.type === 'ENDED' && show.status === 'completed') continue;
    const at = Number(item.createdAt) || 0;
    let title = item.message;
    if (RELEASE_TYPES.has(item.type)) {
      const announced = announcedEpisode(item);
      // Retour terrain 22/12 : une date passée n'est plus une nouvelle (l'épisode est dans À voir).
      if (!announced || announced.airDate < today) continue;
      title = releaseTitle(item, announced);
    } else if (now - at > NEWS_STATUS_MAX_AGE_MS) continue;
    // Doublons : une carte par série et par nature (sortie, statut), la plus récente.
    const key = `${show.id}:${RELEASE_TYPES.has(item.type) ? 'release' : item.type}`;
    const previous = kept.get(key);
    if (previous && previous.at >= at) continue;
    const releaseDate = RELEASE_TYPES.has(item.type) ? announcedEpisode(item)?.airDate : undefined;
    kept.set(key, { id: `news:${item.id}`, newsId: item.id, category: 'season', badge: item.type, show, title, meta: 'Source TMDB', at, releaseDate });
  }
  return [...kept.values()];
}

const SCOOP_BADGE: Record<ScoopKind, string> = { casting: 'CASTING', trailer: 'TRAILER_NEWS', renewal: 'RENEWED_NEWS', cancel: 'CANCELED_NEWS', scoop: 'SCOOP' };

/** Scoops rattachés aux séries suivies ; un même article n'apparaît qu'une fois. */
export function scoopEntries(scoops: readonly ScoopPayload[], shows: readonly Show[]): NewsFeedEntry[] {
  const relevant = scoopRelevantShows(shows);
  const seen = new Set<string>();
  const entries: NewsFeedEntry[] = [];
  for (const scoop of scoops) {
    // « Pas d'anglais » : un scoop en anglais encore en copie locale (TVLine avant 1.4.390) n'est plus affiché.
    if (seen.has(scoop.url) || scoop.lang !== 'fr') continue;
    const show = matchScoopToShow(scoop, relevant);
    if (!show) continue;
    seen.add(scoop.url);
    entries.push({
      id: `scoop:${scoop.id}`,
      category: 'scoop',
      badge: SCOOP_BADGE[classifyScoop(scoop.title)],
      show,
      title: scoop.title,
      summary: typeof scoop.summary === 'string' && scoop.summary.trim() ? scoop.summary.trim().slice(0, 700) : undefined,
      meta: scoop.sourceName,
      at: scoop.publishedAt,
      url: scoop.url,
      lang: scoop.lang,
      image: typeof scoop.image === 'string' && scoop.image.startsWith('https://') ? scoop.image : undefined,
    });
  }
  return entries;
}

/** Une bande-annonce reste « nouvelle » 21 jours. */
export const NEWS_VIDEO_MAX_AGE_MS = 21 * 24 * 60 * 60 * 1000;

/** Bandes-annonces et teasers YouTube en français publiés récemment (« pas d'anglais » : jamais de VO). */
export function videoEntries(show: Show, videos: readonly TrailerVideo[] | undefined, now: number): NewsFeedEntry[] {
  const fresh = (videos || []).filter(video => video.site === 'YouTube' && video.iso_639_1 === 'fr' && /^[A-Za-z0-9_-]{6,20}$/.test(video.key)
    && (video.type === 'Trailer' || video.type === 'Teaser')
    && Number.isFinite(Date.parse(video.published_at || '')) && now - Date.parse(video.published_at!) <= NEWS_VIDEO_MAX_AGE_MS
    && Date.parse(video.published_at!) <= now + 60_000);
  // Une même vidéo publiée deux fois : une seule carte par nom.
  const byName = new Map<string, TrailerVideo>();
  for (const video of fresh) {
    const key = (video.name || video.key).toLowerCase();
    if (!byName.has(key)) byName.set(key, video);
  }
  return [...byName.values()].map(video => ({
    id: `video:${video.key}`,
    category: 'video' as const,
    badge: video.type === 'Teaser' ? 'TEASER' : 'TRAILER',
    show,
    title: video.name || (video.type === 'Teaser' ? 'Nouveau teaser' : 'Nouvelle bande-annonce'),
    meta: 'YouTube · VF',
    at: Date.parse(video.published_at!),
    video,
  }));
}

/** Séries dont on lit les vidéos : les plus actives d'abord (prochain épisode annoncé, puis en cours), bornées. */
export function videoCandidateShows(shows: readonly Show[], max = 30): Show[] {
  const rank = (show: Show) => (show.nextEpisodeToAir?.air_date ? 0 : show.status === 'watching' ? 1 : 2);
  return newsRelevantShows(shows)
    .filter(show => Number(show.tmdbId) > 0)
    .sort((a, b) => rank(a) - rank(b) || String(a.nextEpisodeToAir?.air_date || '9').localeCompare(String(b.nextEpisodeToAir?.air_date || '9')))
    .slice(0, Math.max(0, max));
}

/** Films dont on suit la sortie et les bandes-annonces : films à voir, connus de TMDB, bornés. */
export function newsCandidateMovies(shows: readonly Show[], max = 30): Show[] {
  return shows.filter(show => show.mediaType === 'movie' && show.status === 'plan_to_watch' && !show.isArchived && Number(show.tmdbId) > 0)
    .slice(0, Math.max(0, max));
}

/** Clé des vidéos d'un film dans la copie locale (les identifiants TMDB des films et des séries se recoupent). */
export const movieVideoKey = (tmdbId: number | string | undefined) => `movie:${tmdbId}`;

/** Sortie française d'un film, telle que TMDB la donne (`release_dates`, pays FR). */
export interface MovieRelease {
  date: string;
  /** 2 cinéma (limité), 3 cinéma, 4 numérique, 6 télévision. */
  type: number;
  note?: string;
}

const MOVIE_RELEASE_TYPES = new Set([2, 3, 4, 6]);
/** Une sortie reste une nouvelle 14 jours. */
export const MOVIE_RELEASE_RECENT_MS = 14 * 24 * 60 * 60 * 1000;

/** Sorties françaises utiles d'une fiche TMDB : cinéma, numérique, télé ; ni avant-première ni copie physique. */
export function frenchMovieReleases(details: unknown): MovieRelease[] {
  const countries = (details as { release_dates?: { results?: Array<{ iso_3166_1?: string; release_dates?: Array<{ release_date?: string; type?: number; note?: string }> }> } } | null)?.release_dates?.results;
  const france = Array.isArray(countries) ? countries.find(country => country?.iso_3166_1 === 'FR') : undefined;
  return (france?.release_dates || [])
    .filter(release => MOVIE_RELEASE_TYPES.has(Number(release?.type)) && typeof release?.release_date === 'string' && Number.isFinite(Date.parse(release.release_date)))
    .map(release => ({ date: release.release_date!.slice(0, 10), type: Number(release.type), note: typeof release.note === 'string' && release.note.trim() ? release.note.trim().slice(0, 40) : undefined }))
    .slice(0, 12);
}

function movieReleaseTitle(release: MovieRelease, past: boolean): { title: string; badge: string } {
  const when = formatAirDate(release.date);
  if (release.type === 2 || release.type === 3) return { badge: 'MOVIE_CINEMA', title: past ? `Au cinéma depuis le ${when}` : `Au cinéma le ${when}` };
  if (release.type === 6) return { badge: 'MOVIE_TV', title: past ? `Diffusé à la télé le ${when}` : `À la télé le ${when}` };
  const where = release.note ? `Sur ${release.note}` : 'En VOD';
  return { badge: 'MOVIE_STREAMING', title: past ? `${where} depuis le ${when}` : `${where} le ${when}` };
}

/**
 * Sortie d'un film à voir : la plus récente des 14 derniers jours (le film est là), sinon la prochaine annoncée.
 * Une sortie à venir (`timeless`, `at` = date de sortie) n'a pas de date de publication : l'écran la range dans
 * « Prochaines sorties », la plus proche d'abord, jamais dans « Aujourd'hui ».
 */
export function movieReleaseEntry(movie: Show, releases: readonly MovieRelease[] | undefined, now: number): NewsFeedEntry | null {
  const dated = (releases || []).map(release => ({ release, time: Date.parse(`${release.date}T00:00:00Z`) })).filter(item => Number.isFinite(item.time));
  const today = Date.parse(`${localDay(now)}T00:00:00Z`);
  const recent = dated.filter(item => item.time <= today && today - item.time <= MOVIE_RELEASE_RECENT_MS).sort((a, b) => b.time - a.time)[0];
  const next = dated.filter(item => item.time > today).sort((a, b) => a.time - b.time)[0];
  const chosen = recent ?? next;
  if (!chosen) return null;
  const past = chosen === recent;
  const { title, badge } = movieReleaseTitle(chosen.release, past);
  return {
    id: `release:movie:${movie.tmdbId}:${chosen.release.date}:${chosen.release.type}`,
    category: 'season',
    badge,
    show: movie,
    title,
    meta: 'Source TMDB',
    at: chosen.time,
    timeless: !past,
    releaseDate: past ? undefined : chosen.release.date,
  };
}

/** Copie locale des scoops, vidéos et sorties de films (voir `newsFeedLoader`). */
export interface NewsSourcesSnapshot {
  scoops: readonly ScoopPayload[];
  videos: Record<string, readonly TrailerVideo[] | undefined>;
  releases?: Record<string, readonly MovieRelease[] | undefined>;
}

/** Toutes les cartes du fil : faits SeenIt, scoops, vidéos des séries et des films, sorties des films. */
export function buildNewsEntries(news: readonly StructuredNews[], shows: readonly Show[], sources: NewsSourcesSnapshot, now: number): NewsFeedEntry[] {
  const movies = newsCandidateMovies(shows);
  return mergeNewsEntries(
    structuredEntries(news, shows, now),
    scoopEntries(sources.scoops, shows),
    ...shows.filter(show => show.mediaType !== 'movie').map(show => videoEntries(show, sources.videos[String(show.tmdbId)], now)),
    ...movies.map(movie => videoEntries(movie, sources.videos[movieVideoKey(movie.tmdbId)], now)),
    movies.flatMap(movie => {
      const entry = movieReleaseEntry(movie, sources.releases?.[String(movie.tmdbId)], now);
      return entry ? [entry] : [];
    }),
  );
}

/**
 * Plusieurs articles sur la même œuvre (retour terrain 22/12 : deux cartes pour le retour de Prison Break) : le
 * plus récent porte les autres dans `related`, une seule carte s'affiche.
 */
export function foldRelatedScoops(entries: readonly NewsFeedEntry[]): NewsFeedEntry[] {
  const lead = new Map<string, NewsFeedEntry>();
  const out: NewsFeedEntry[] = [];
  for (const entry of entries) {
    // Même fiche suivie (jamais le titre : AGENTS §5.1).
    const key = `${entry.show.mediaType}:${entry.show.tmdbId ?? entry.show.id}`;
    const first = entry.category === 'scoop' ? lead.get(key) : undefined;
    if (first) {
      first.related = [...(first.related || []), entry];
      // La une garde une photo : celle d'un article du même sujet si le plus récent n'en a pas.
      first.image ??= entry.image;
      continue;
    }
    const copy = { ...entry, related: undefined };
    if (entry.category === 'scoop') lead.set(key, copy);
    out.push(copy);
  }
  return out;
}

/** Miniature YouTube d'une vidéo (image publique de YouTube). */
export const videoThumbnail = (key: string) => `https://i.ytimg.com/vi/${encodeURIComponent(key)}/hqdefault.jpg`;

/** Écran « À la une » (maquette A choisie le 22/12/2026) : un scoop en grand, deux rangées, puis la liste. */
export interface NewsLayout {
  hero: NewsFeedEntry | null;
  videos: NewsFeedEntry[];
  upcoming: NewsFeedEntry[];
  rows: NewsFeedEntry[];
}

/** À la une = le scoop le plus récent de moins de 7 jours ; rangées vidéos et sorties à venir (la plus proche d'abord). */
export function newsLayout(entries: readonly NewsFeedEntry[], now: number): NewsLayout {
  const today = localDay(now);
  const hero = entries.find(entry => entry.category === 'scoop' && now - entry.at <= NEWS_SCOOP_KEEP_MS) ?? null;
  const videos = entries.filter(entry => entry.category === 'video');
  const upcoming = entries.filter(entry => entry.releaseDate && entry.releaseDate >= today)
    .sort((a, b) => String(a.releaseDate).localeCompare(String(b.releaseDate)));
  const placed = new Set([hero?.id, ...videos.map(entry => entry.id), ...upcoming.map(entry => entry.id)]);
  return { hero, videos, upcoming, rows: entries.filter(entry => !placed.has(entry.id)) };
}

/** Liste finale : la plus récente d'abord, sans doublon d'identifiant. */
export function mergeNewsEntries(...lists: NewsFeedEntry[][]): NewsFeedEntry[] {
  const byId = new Map<string, NewsFeedEntry>();
  for (const entry of lists.flat()) if (!byId.has(entry.id)) byId.set(entry.id, entry);
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

/** Regroupement d'affichage : « Aujourd'hui », « Cette semaine », « Plus tôt », puis « Prochaines sorties ». */
export function newsEntryGroup(entry: Pick<NewsFeedEntry, 'at' | 'timeless'>, now: number): 'today' | 'week' | 'earlier' | 'upcoming' {
  return entry.timeless ? 'upcoming' : newsDayGroup(entry.at, now);
}

/** Regroupement par date de publication : « Aujourd'hui », « Cette semaine », « Plus tôt ». */
export function newsDayGroup(at: number, now: number): 'today' | 'week' | 'earlier' {
  const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
  if (at >= startOfToday.getTime()) return 'today';
  return now - at <= 7 * 24 * 60 * 60 * 1000 ? 'week' : 'earlier';
}

/**
 * Cartes retirées d'un glissement à droite (comme les notifications) : identifiants d'affichage, gardés sur
 * l'appareil et dans `news_preferences.dismissedIds` pour ne revenir ni à l'actualisation ni sur un autre appareil.
 */
export function visibleNewsEntries(entries: readonly NewsFeedEntry[], dismissedIds: readonly string[]): NewsFeedEntry[] {
  const dismissed = new Set(dismissedIds);
  return entries.filter(entry => !dismissed.has(entry.id));
}

/** État « lu » des scoops et vidéos : borné aux 400 derniers identifiants. */
export function rememberRead(ids: readonly string[], added: readonly string[], max = 400): string[] {
  const next = [...ids.filter(id => !added.includes(id)), ...added];
  return next.slice(Math.max(0, next.length - max));
}

/** Âge court d'une actualité : « à l'instant », « il y a 2 h », « il y a 3 j », puis la date. */
export function newsAge(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  if (minutes < 24 * 60) return `il y a ${Math.floor(minutes / 60)} h`;
  if (minutes < 7 * 24 * 60) return `il y a ${Math.floor(minutes / (24 * 60))} j`;
  return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' }).format(new Date(at));
}

/** Un scoop reste 7 jours sur l'appareil ; au plus 300 gardés. */
export const NEWS_SCOOP_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Retour terrain 22/12 : un flux ne donne que ses 20 derniers articles (un jour et demi chez AlloCiné). Chaque
 * rafraîchissement ajoute les nouveaux aux scoops déjà connus, pour garder une semaine d'actualité.
 */
export function accumulateScoops(previous: readonly ScoopPayload[], fresh: readonly ScoopPayload[], now: number, max = 300): ScoopPayload[] {
  const byUrl = new Map<string, ScoopPayload>();
  for (const scoop of [...fresh, ...previous]) {
    if (now - scoop.publishedAt > NEWS_SCOOP_KEEP_MS || byUrl.has(scoop.url)) continue;
    byUrl.set(scoop.url, scoop);
  }
  return [...byUrl.values()].sort((a, b) => b.publishedAt - a.publishedAt).slice(0, Math.max(0, max));
}
