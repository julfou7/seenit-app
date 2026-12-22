import type { Show } from '../../types';
import type { TrailerVideo } from '../trailers/trailerPolicy';
import { authenticatedFetch } from '../../lib/apiAuth';
import { resolveSeenItApiUrl } from '../../lib/seenitApi';
import { readUserScopedJson, writeUserScopedJson } from '../../lib/userIsolation';
import { tmdb } from '../shows/tmdb';
import { appLogger } from '../../store/logStore';
import { accumulateScoops, frenchMovieReleases, movieVideoKey, newsCandidateMovies, videoCandidateShows, type MovieRelease, type ScoopPayload } from './newsFeedV2';

/**
 * #1211 : chargement des scoops et des vidéos, chargé à la demande (hors démarrage). Copie locale par compte :
 * l'écran s'ouvre tout de suite sur la dernière liste, puis se met à jour ; une panne garde la liste connue.
 */

export const NEWS_V2_CACHE_FIELD = 'news_v2_cache';
/** Rafraîchissement au plus toutes les 30 minutes (le backend garde lui-même les flux 20 minutes). */
export const NEWS_V2_REFRESH_MS = 30 * 60 * 1000;

export interface NewsV2Cache {
  at: number;
  scoops: ScoopPayload[];
  /** Vidéos par série (`tmdbId`) et par film (`movie:tmdbId`). */
  videos: Record<string, TrailerVideo[]>;
  /** Sorties françaises des films à voir, par `tmdbId` (absent des copies d'avant 1.4.389). */
  releases?: Record<string, MovieRelease[]>;
}

const EMPTY: NewsV2Cache = { at: 0, scoops: [], videos: {}, releases: {} };

export function readNewsV2Cache(uid: string | null | undefined): NewsV2Cache {
  const cached = readUserScopedJson<NewsV2Cache | null>(uid, NEWS_V2_CACHE_FIELD, null);
  return cached && Array.isArray(cached.scoops) && cached.videos && typeof cached.videos === 'object' ? cached : EMPTY;
}

const isScoop = (value: unknown): value is ScoopPayload => {
  const item = value as Partial<ScoopPayload> | null;
  return Boolean(item && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.url === 'string'
    && item.url.startsWith('https://') && Number.isFinite(item.publishedAt) && typeof item.sourceName === 'string');
};

async function loadScoops(): Promise<ScoopPayload[] | null> {
  try {
    const response = await authenticatedFetch(resolveSeenItApiUrl('/api/news/scoops'), { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return null;
    const payload = await response.json() as { items?: unknown[] };
    return Array.isArray(payload.items) ? payload.items.filter(isScoop).slice(0, 300) : null;
  } catch (error) {
    appLogger.warn('sync', '[Actualités] Scoops indisponibles', error instanceof Error ? error.message : String(error));
    return null;
  }
}

/** Vidéos des séries les plus actives, depuis la fiche TMDB déjà mise en cache par l'application (24 h). */
async function loadVideos(shows: readonly Show[], known: Record<string, TrailerVideo[]>): Promise<Record<string, TrailerVideo[]>> {
  const videos: Record<string, TrailerVideo[]> = {};
  for (const show of videoCandidateShows(shows)) {
    const result = await tmdb.getShowDetails(Number(show.tmdbId)).catch(() => null);
    const list = result?.ok ? (result.value as { videos?: { results?: TrailerVideo[] } })?.videos?.results : undefined;
    videos[String(show.tmdbId)] = Array.isArray(list) ? list.slice(0, 20) : (known[String(show.tmdbId)] ?? []);
  }
  return videos;
}

/** Films à voir : bandes-annonces et sorties françaises, depuis la fiche TMDB que l'application met en cache. */
async function loadMovies(shows: readonly Show[], cached: NewsV2Cache): Promise<{ videos: Record<string, TrailerVideo[]>; releases: Record<string, MovieRelease[]> }> {
  const videos: Record<string, TrailerVideo[]> = {};
  const releases: Record<string, MovieRelease[]> = {};
  for (const movie of newsCandidateMovies(shows)) {
    const id = String(movie.tmdbId);
    const result = await tmdb.getMovieDetails(Number(movie.tmdbId)).catch(() => null);
    const details = result?.ok ? result.value : null;
    const list = (details as { videos?: { results?: TrailerVideo[] } } | null)?.videos?.results;
    videos[movieVideoKey(id)] = Array.isArray(list) ? list.slice(0, 20) : (cached.videos[movieVideoKey(id)] ?? []);
    releases[id] = details ? frenchMovieReleases(details) : (cached.releases?.[id] ?? []);
  }
  return { videos, releases };
}

/** Rafraîchit scoops et vidéos si la copie a plus de 30 minutes (ou si `force`), puis renvoie la copie à jour. */
export async function refreshNewsV2(uid: string, shows: readonly Show[], options: { force?: boolean; now?: number } = {}): Promise<NewsV2Cache> {
  const now = options.now ?? Date.now();
  const cached = readNewsV2Cache(uid);
  if (!options.force && now - cached.at < NEWS_V2_REFRESH_MS) return cached;
  const [scoops, videos, movies] = await Promise.all([loadScoops(), loadVideos(shows, cached.videos), loadMovies(shows, cached)]);
  const next: NewsV2Cache = { at: now, scoops: accumulateScoops(cached.scoops, scoops ?? [], now), videos: { ...videos, ...movies.videos }, releases: movies.releases };
  writeUserScopedJson(uid, NEWS_V2_CACHE_FIELD, next);
  return next;
}
