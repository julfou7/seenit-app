import type { Show } from '../../types';
import { readUserScopedJson } from '../../lib/userIsolation';
import { buildNewsEntries, visibleNewsEntries, type StructuredNews } from './newsFeedV2';
import { refreshNewsV2 } from './newsFeedLoader';

/**
 * #1211 : nombre d'actualités non lues du bouton Actualités de l'accueil. Chargé après l'affichage d'À voir
 * (import dynamique), il rafraîchit au plus toutes les 30 minutes scoops et vidéos, puis compte comme l'écran.
 */
export async function countUnreadNews(uid: string, shows: readonly Show[], news: readonly StructuredNews[], readNewsIds: readonly string[], now = Date.now()): Promise<number> {
  const cache = await refreshNewsV2(uid, shows, { now });
  const readScoops = new Set(readUserScopedJson<string[]>(uid, 'read_scoop_ids', []));
  const readNews = new Set(readNewsIds);
  const entries = visibleNewsEntries(buildNewsEntries(news, shows, cache, now), readUserScopedJson<string[]>(uid, 'dismissed_news_ids', []));
  return entries.filter(entry => entry.newsId ? !readNews.has(entry.newsId) : !readScoops.has(entry.id)).length;
}
