import type { Show } from '../../types';
import { readUserScopedJson } from '../../lib/userIsolation';
import { mergeNewsEntries, scoopEntries, structuredEntries, videoEntries, type StructuredNews } from './newsFeedV2';
import { refreshNewsV2 } from './newsFeedLoader';

/**
 * #1211 : nombre d'actualités non lues du bouton Actualités de l'accueil. Chargé après l'affichage d'À voir
 * (import dynamique), il rafraîchit au plus toutes les 30 minutes scoops et vidéos, puis compte comme l'écran.
 */
export async function countUnreadNews(uid: string, shows: readonly Show[], news: readonly StructuredNews[], readNewsIds: readonly string[], now = Date.now()): Promise<number> {
  const cache = await refreshNewsV2(uid, shows, { now });
  const readScoops = new Set(readUserScopedJson<string[]>(uid, 'read_scoop_ids', []));
  const readNews = new Set(readNewsIds);
  const entries = mergeNewsEntries(
    structuredEntries(news, shows),
    scoopEntries(cache.scoops, shows),
    ...shows.map(show => videoEntries(show, cache.videos[String(show.tmdbId)], now)),
  );
  return entries.filter(entry => entry.newsId ? !readNews.has(entry.newsId) : !readScoops.has(entry.id)).length;
}
