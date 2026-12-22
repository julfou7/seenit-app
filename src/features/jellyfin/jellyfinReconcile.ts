import type { Show } from '../../types.ts';
import { VIEWING_SOURCE_JELLYFIN } from '../history/viewingSource.ts';
import { withPlexDate } from '../plex/plexDating.ts';
import { isPlexEpisodeAlreadyWatched, isPlexMovieAlreadyWatched, normalizePlexEpisodeKey } from '../plex/plexIdentity.ts';
import type { JellyfinItem } from './jellyfinCollect.ts';

/** Fiche TMDB vérifiée, prête à créer un titre absent de SeenIt. */
export interface JellyfinTitle {
  tmdbId: number;
  title: string;
  originalTitle: string;
  posterPath: string | null;
  backdropPath: string | null;
  firstAirDate: string;
}

export interface JellyfinSyncedItem { title: string; subtitle: string; posterPath?: string | null; mediaType: 'tv' | 'movie'; show: Show }

export interface JellyfinPlan {
  /** Fiches modifiées ou créées, par identifiant de document. */
  changed: Map<string, Show>;
  synced: JellyfinSyncedItem[];
  movies: number;
  episodes: number;
  alreadyWatched: number;
  dated: number;
  unwatched: number;
  /** Épisodes sans numéro de saison ou d'épisode : aucun numéro n'est inventé. */
  unnumbered: JellyfinItem[];
}

/** Titre TMDB d'un élément Jellyfin, ou null s'il n'est pas résolu. */
export type JellyfinTitleLookup = (item: JellyfinItem) => number | null;

const isJellyfinOwned = (record: unknown, owner: string): boolean => {
  const value = record && typeof record === 'object' ? record as Record<string, unknown> : null;
  return value?.source === VIEWING_SOURCE_JELLYFIN && value.jellyfinOwner === owner;
};

/** Au moins un Vu de la bibliothèque vient de ce compte Jellyfin : sinon, inutile de lire les « non vus ». */
export function hasJellyfinOwnedProgress(shows: readonly Show[], owner: string): boolean {
  return shows.some(show => Object.values(show.episodeRecords || {}).some(record => isJellyfinOwned(record, owner)));
}

const itemKeys = (item: JellyfinItem): string[] => item.mediaType === 'movie' ? ['movie'] : item.season === null ? [] : item.episodes.map(episode => `${item.season}x${episode}`);

const subtitleOf = (key: string): string => {
  if (key === 'movie') return 'Film';
  const [season, episode] = key.split('x');
  return `S${season.padStart(2, '0')} | E${episode.padStart(2, '0')}`;
};

/**
 * SEENIT-JELLYFIN-002 : applique les lectures Jellyfin à la bibliothèque, sans rien écrire. Mêmes garde-fous que
 * Plex : un Vu existant n'est jamais réécrit (seule une date non prouvée est complétée), et un « non vu » ne retire
 * que la progression créée par ce même compte Jellyfin.
 */
export function planJellyfinSync(input: {
  shows: readonly Show[];
  played: readonly JellyfinItem[];
  unplayed: readonly JellyfinItem[];
  tmdbIdOf: JellyfinTitleLookup;
  titleOf: (mediaType: 'tv' | 'movie', tmdbId: number) => JellyfinTitle | null;
  owner: string;
  uid: string;
  newId: () => string;
  now: number;
}): JellyfinPlan {
  const { played, unplayed, tmdbIdOf, titleOf, owner, uid, newId, now } = input;
  const titleKey = (mediaType: 'tv' | 'movie', tmdbId: number) => `${mediaType}:${tmdbId}`;
  const byTitle = new Map<string, Show>();
  for (const show of input.shows) {
    const key = titleKey(show.mediaType === 'movie' ? 'movie' : 'tv', Number(show.tmdbId));
    if (!byTitle.has(key)) byTitle.set(key, show);
  }
  const plan: JellyfinPlan = { changed: new Map(), synced: [], movies: 0, episodes: 0, alreadyWatched: 0, dated: 0, unwatched: 0, unnumbered: [] };
  const commit = (key: string, show: Show) => { byTitle.set(key, show); plan.changed.set(show.id, show); };
  const report = (show: Show, key: string, subtitle: string) => {
    if (key === 'movie') plan.movies += 1; else plan.episodes += 1;
    plan.synced.push({ title: show.title, subtitle, posterPath: show.posterPath, mediaType: show.mediaType, show });
  };
  // Plusieurs copies d'un même titre : une seule lecture suffit à le garder vu.
  const playedKeys = new Set<string>();

  for (const item of played) {
    const keys = itemKeys(item);
    if (keys.length === 0) { plan.unnumbered.push(item); continue; }
    const tmdbId = tmdbIdOf(item);
    if (tmdbId === null) continue;
    const id = titleKey(item.mediaType, tmdbId);
    for (const key of keys) {
      if (playedKeys.has(`${id}:${key}`)) continue;
      playedKeys.add(`${id}:${key}`);
      let show = byTitle.get(id);
      const [season, episode] = key === 'movie' ? [0, 0] : key.split('x').map(Number);
      if (show && (key === 'movie' ? isPlexMovieAlreadyWatched(show) : isPlexEpisodeAlreadyWatched(show, season, episode))) {
        plan.alreadyWatched += 1;
        const dated = withPlexDate(show, key, item.playedAt, VIEWING_SOURCE_JELLYFIN);
        if (dated) { plan.dated += 1; commit(id, dated); }
        continue;
      }
      if (!show) {
        const title = titleOf(item.mediaType, tmdbId);
        if (!title) continue;
        show = {
          id: newId(), userId: uid, ...title, mediaType: item.mediaType, status: item.mediaType === 'movie' ? 'completed' : 'watching',
          createdAt: now, updatedAt: now, networks: [], seenEpisodes: [], episodeRecords: {}, isArchived: false,
        } as Show;
      }
      const watchedAt = item.playedAt ?? now;
      const next: Show = {
        ...show,
        seenEpisodes: [...(show.seenEpisodes || []), key],
        episodeRecords: {
          ...(show.episodeRecords || {}),
          [key]: {
            ...(show.episodeRecords?.[key] || {}), watchedAt, watchedTimeKnown: item.playedAt !== null,
            ...(key === 'movie' ? {} : { episodeTitle: item.episodes.length === 1 ? item.episodeTitle : null }),
            source: VIEWING_SOURCE_JELLYFIN, jellyfinOwner: owner,
          },
        },
        lastWatchedAt: Math.max(Number(show.lastWatchedAt) || 0, watchedAt),
        status: key === 'movie' ? 'completed' : show.status === 'plan_to_watch' ? 'watching' : show.status,
        updatedAt: now,
      };
      commit(id, next);
      report(next, key, subtitleOf(key));
    }
  }

  for (const item of unplayed) {
    const tmdbId = tmdbIdOf(item);
    if (tmdbId === null) continue;
    const id = titleKey(item.mediaType, tmdbId);
    for (const key of itemKeys(item)) {
      const show = byTitle.get(id);
      if (!show || playedKeys.has(`${id}:${key}`)) continue;
      const same = (candidate: string) => candidate === key || normalizePlexEpisodeKey(candidate) === key;
      const recordKeys = Object.keys(show.episodeRecords || {}).filter(same);
      if (recordKeys.length === 0 || !recordKeys.every(recordKey => isJellyfinOwned(show.episodeRecords[recordKey], owner))) continue;
      const seenEpisodes = (show.seenEpisodes || []).filter(candidate => !same(candidate));
      const episodeRecords = Object.fromEntries(Object.entries(show.episodeRecords).filter(([recordKey]) => !recordKeys.includes(recordKey)));
      const next: Show = {
        ...show, seenEpisodes, episodeRecords, updatedAt: now,
        status: show.status === 'dropped' ? 'dropped' : seenEpisodes.length > 0 ? 'watching' : 'plan_to_watch',
      };
      plan.unwatched += 1;
      commit(id, next);
      report(next, key, key === 'movie' ? 'Dé-vu sur Jellyfin' : `${subtitleOf(key)} • Dé-vu sur Jellyfin`);
    }
  }
  return plan;
}
