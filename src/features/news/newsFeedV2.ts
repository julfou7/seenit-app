import type { Show } from '../../types';
import type { TrailerVideo } from '../trailers/trailerPolicy';
import { classifyScoop, matchScoopToShow, type ScoopKind } from './newsScoopMatching.ts';

/**
 * #1211 : actualités v2. Trois sources, une seule liste :
 *  - les faits SeenIt (Firestore `users/{uid}/news`, produits par la synchro, #437) ;
 *  - les scoops presse (flux RSS publics, rapprochés sur l'appareil) ;
 *  - les bandes-annonces et teasers TMDB récents des séries suivies.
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
}

export interface NewsFeedEntry {
  /** Identifiant d'affichage et d'état « lu ». */
  id: string;
  category: NewsCategory;
  /** Badge : type d'un fait SeenIt, nature d'un scoop, ou `TRAILER` / `TEASER`. */
  badge: string;
  show: Show;
  title: string;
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

const findShow = (shows: readonly Show[], showId: string) =>
  shows.find(show => String(show.id) === String(showId) || String(show.tmdbId) === String(showId));

/**
 * Faits SeenIt affichables : série encore suivie (hors abandonnée), et pas de « terminée » ni d'« archivée »
 * pour une série archivée ou terminée de regarder (le bruit du 28/08/2026 : des fins de séries jamais regardées).
 */
export function structuredEntries(news: readonly StructuredNews[], shows: readonly Show[]): NewsFeedEntry[] {
  const entries: NewsFeedEntry[] = [];
  for (const item of news) {
    const show = findShow(shows, item.showId);
    if (!show || show.status === 'dropped') continue;
    // « Archivée » propose de désarchiver : c'est la seule actualité gardée pour une série archivée.
    if (item.type !== 'AUTO_ARCHIVED' && show.isArchived) continue;
    if (item.type === 'ENDED' && show.status === 'completed') continue;
    entries.push({
      id: `news:${item.id}`,
      newsId: item.id,
      category: 'season',
      badge: item.type,
      show,
      title: item.message,
      meta: 'Source TMDB',
      at: Number(item.createdAt) || 0,
    });
  }
  return entries;
}

const SCOOP_BADGE: Record<ScoopKind, string> = { casting: 'CASTING', trailer: 'TRAILER_NEWS', renewal: 'RENEWED_NEWS', cancel: 'CANCELED_NEWS', scoop: 'SCOOP' };

/** Scoops rattachés aux séries suivies ; un même article n'apparaît qu'une fois. */
export function scoopEntries(scoops: readonly ScoopPayload[], shows: readonly Show[]): NewsFeedEntry[] {
  const relevant = newsRelevantShows(shows);
  const seen = new Set<string>();
  const entries: NewsFeedEntry[] = [];
  for (const scoop of scoops) {
    if (seen.has(scoop.url)) continue;
    const show = matchScoopToShow(scoop, relevant);
    if (!show) continue;
    seen.add(scoop.url);
    entries.push({
      id: `scoop:${scoop.id}`,
      category: 'scoop',
      badge: SCOOP_BADGE[classifyScoop(scoop.title)],
      show,
      title: scoop.title,
      meta: scoop.lang === 'en' ? `${scoop.sourceName} · en anglais` : scoop.sourceName,
      at: scoop.publishedAt,
      url: scoop.url,
      lang: scoop.lang,
    });
  }
  return entries;
}

/** Une bande-annonce reste « nouvelle » 21 jours. */
export const NEWS_VIDEO_MAX_AGE_MS = 21 * 24 * 60 * 60 * 1000;

/** Bandes-annonces et teasers YouTube publiés récemment ; la version française passe devant à date égale. */
export function videoEntries(show: Show, videos: readonly TrailerVideo[] | undefined, now: number): NewsFeedEntry[] {
  const fresh = (videos || []).filter(video => video.site === 'YouTube' && /^[A-Za-z0-9_-]{6,20}$/.test(video.key)
    && (video.type === 'Trailer' || video.type === 'Teaser')
    && Number.isFinite(Date.parse(video.published_at || '')) && now - Date.parse(video.published_at!) <= NEWS_VIDEO_MAX_AGE_MS
    && Date.parse(video.published_at!) <= now + 60_000);
  // Une même vidéo en VF et VO : on garde une seule carte par nom, la VF d'abord.
  const byName = new Map<string, TrailerVideo>();
  for (const video of [...fresh].sort((a, b) => (a.iso_639_1 === 'fr' ? -1 : 0) - (b.iso_639_1 === 'fr' ? -1 : 0))) {
    const key = (video.name || video.key).toLowerCase();
    if (!byName.has(key)) byName.set(key, video);
  }
  return [...byName.values()].map(video => ({
    id: `video:${video.key}`,
    category: 'video' as const,
    badge: video.type === 'Teaser' ? 'TEASER' : 'TRAILER',
    show,
    title: video.name || (video.type === 'Teaser' ? 'Nouveau teaser' : 'Nouvelle bande-annonce'),
    meta: `YouTube · ${video.iso_639_1 === 'fr' ? 'VF' : 'VO'}`,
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

/** Liste finale : la plus récente d'abord, sans doublon d'identifiant. */
export function mergeNewsEntries(...lists: NewsFeedEntry[][]): NewsFeedEntry[] {
  const byId = new Map<string, NewsFeedEntry>();
  for (const entry of lists.flat()) if (!byId.has(entry.id)) byId.set(entry.id, entry);
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

/** Regroupement d'affichage : « Aujourd'hui », « Cette semaine », « Plus tôt ». */
export function newsDayGroup(at: number, now: number): 'today' | 'week' | 'earlier' {
  const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
  if (at >= startOfToday.getTime()) return 'today';
  return now - at <= 7 * 24 * 60 * 60 * 1000 ? 'week' : 'earlier';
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
