import type { Show } from '../../types.ts';
import { withSyncedPlay } from '../history/pastViewings.ts';
import { VIEWING_SOURCE_PLEX } from '../history/viewingSource.ts';

/**
 * SEENIT-PROFILE-008 (#1234) : seule une ligne d'historique de lecture prouve un revisionnage. Le `lastViewedAt` d'une
 * bibliothèque peut être l'instant d'un marquage, et une datation seule n'ajoute jamais rien.
 */
export const isPlexPlayEvent = (item: { sourceKind?: unknown; datingOnly?: unknown }): boolean =>
  item.datingOnly !== true && (item.sourceKind === 'pms-history' || item.sourceKind === 'account-history');

/** Le titre avec son visionnage en plus et l'élément à annoncer, ou null si cette lecture est déjà connue. */
export function buildPlexReplay(show: Show, key: string, playedAt: number | null) {
  const replayed = withSyncedPlay(show, key, playedAt, VIEWING_SOURCE_PLEX, true);
  if (!replayed) return null;
  const [season, episode] = key.split('x'), isMovie = key === 'movie';
  return {
    show: replayed, isMovie, identity: `replay:${replayed.id}:${key}:${playedAt}`,
    synced: { title: replayed.title, subtitle: isMovie ? 'Film • Revu' : `S${season.padStart(2, '0')} | E${episode.padStart(2, '0')} • Revu`, posterPath: replayed.posterPath, mediaType: isMovie ? 'movie' as const : 'tv' as const, show: replayed },
  };
}
