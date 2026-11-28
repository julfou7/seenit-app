import { tmdb } from '../shows/tmdb';
import { resolveParentalRatingBatch } from './progressiveAgeFilter';
import { getParentalRatingOverride } from '../../store/parentalRatingStore';
import { originalBroadcasterPlatformIds } from '../providers/passiveProviderState';

/**
 * Âge et plateformes d'un média déjà lu chez TMDB, partagés par la recherche et le Top C411 (#915) : les deux
 * listes viennent d'une source qui ne filtre pas elle-même et appliquent les filtres actifs par `filterRemoteSearch`.
 */
export const explorerRemoteFilterPorts = {
  ratings: resolveParentalRatingBatch,
  ratingOverride: getParentalRatingOverride,
  providerIds: async (item: { id: number | string; media_type?: string }) => {
    const response = await tmdb.getWatchProviders(Number(item.id), item.media_type === 'movie' ? 'movie' : 'tv');
    if (!response.ok) return [];
    const fr = response.value?.results?.FR;
    return [...[...(fr?.flatrate || []), ...(fr?.free || []), ...(fr?.ads || [])].map(provider => Number(provider.provider_id)), ...originalBroadcasterPlatformIds(response.value)];
  },
};
