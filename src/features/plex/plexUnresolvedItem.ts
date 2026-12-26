import { extractPlexExternalIds, getPlexMetadataLookupKey } from './plexIdentity';
import type { PlexUnresolvedLogItem } from './plexResolution';

export type UnresolvedPlexItem = { parentIndex?: unknown; index?: unknown; grandparentTitle?: string; parentTitle?: string; title?: string; year?: unknown; source?: string; sourceIdentity?: string; [key: string]: unknown };
/** Ligne de journal d'un élément Plex sans fiche TMDB vérifiée. */
export function describeUnresolvedPlexItem(item: UnresolvedPlexItem, mediaType: 'movie' | 'episode' | 'watchlist'): PlexUnresolvedLogItem {
  const seasonNumber = item.parentIndex !== undefined ? Number(item.parentIndex) : undefined;
  const episodeNumber = item.index !== undefined ? Number(item.index) : undefined;
  const title = mediaType === 'episode'
    ? item.grandparentTitle || item.parentTitle || item.title || 'Série inconnue'
    : item.title || item.grandparentTitle || 'Média inconnu';
  const episodeSuffix = mediaType === 'episode' && seasonNumber !== undefined && episodeNumber !== undefined
    ? ` S${seasonNumber}E${episodeNumber}`
    : '';
  const yearSuffix = item.year ? ` (${item.year})` : '';
  const typeLabel = mediaType === 'movie' ? 'Film' : mediaType === 'episode' ? 'Épisode' : 'Watchlist';
  const ids = extractPlexExternalIds(item);
  const lookupKey = getPlexMetadataLookupKey(item);
  const historyKey = typeof item.historyKey === 'string' ? item.historyKey.trim() : '';
  const reference = item.sourceIdentity ||
    (ids.tmdbId ? `tmdb:${ids.tmdbId}` : null) ||
    (ids.imdbId ? `imdb:${ids.imdbId}` : null) ||
    (ids.tvdbId ? `tvdb:${ids.tvdbId}` : null) ||
    (ids.plexGuid ? `plex:${ids.plexGuid}` : null) ||
    (lookupKey ? `metadata:${lookupKey}` : null) ||
    (historyKey ? `history:${historyKey}` : null) ||
    'aucune';

  return {
    label: `${typeLabel} « ${title}${episodeSuffix}${yearSuffix} »`,
    source: item.source || 'source inconnue',
    reference
  };
}
