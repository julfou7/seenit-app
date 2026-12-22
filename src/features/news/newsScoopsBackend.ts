import type { Application, Request, RequestHandler, Response } from 'express';
import { parseRssFeed, type RssScoopItem } from './rssFeed.ts';

/**
 * #1211 : scoops presse gratuits. Le backend lit quelques flux RSS publics (métadonnées et résumé du flux), les garde
 * en mémoire 20 minutes et sert la liste à l'application ; le rapprochement avec les séries suivies se fait sur
 * l'appareil, si bien que le serveur ne voit jamais la bibliothèque de l'utilisateur. Aucune écriture Firestore.
 */

export interface NewsScoopSource {
  id: string;
  name: string;
  url: string;
  host: string;
  lang: 'fr' | 'en';
}

/** Sources en français seulement (retour terrain 22/12 : « pas d'anglais », TVLine retiré en 1.4.390). */
export const NEWS_SCOOP_SOURCES: readonly NewsScoopSource[] = [
  { id: 'allocine-series', name: 'AlloCiné', url: 'https://www.allocine.fr/rss/news-series.xml', host: 'allocine.fr', lang: 'fr' },
  { id: 'allocine', name: 'AlloCiné', url: 'https://www.allocine.fr/rss/news.xml', host: 'allocine.fr', lang: 'fr' },
  { id: 'ecranlarge', name: 'Écran Large', url: 'https://www.ecranlarge.com/series/feed', host: 'ecranlarge.com', lang: 'fr' },
];

export const NEWS_SCOOP_CACHE_MS = 20 * 60 * 1000;
const FEED_TIMEOUT_MS = 8000;
const FEED_MAX_BYTES = 3 * 1024 * 1024;
/** Un scoop plus ancien n'est plus servi. */
export const NEWS_SCOOP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface NewsScoop extends RssScoopItem {
  sourceName: string;
  lang: 'fr' | 'en';
}

type FeedFetcher = (url: string, init: RequestInit) => Promise<globalThis.Response>;

async function readBoundedText(response: globalThis.Response): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > FEED_MAX_BYTES) throw new Error('feed_too_large');
  const text = await response.text();
  if (text.length > FEED_MAX_BYTES) throw new Error('feed_too_large');
  return text;
}

/** Cache par source : un flux en panne garde sa dernière liste valide, sans bloquer les autres. */
export function createNewsScoopReader(options: { fetcher?: FeedFetcher; now?: () => number; sources?: readonly NewsScoopSource[] } = {}) {
  const fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const sources = options.sources ?? NEWS_SCOOP_SOURCES;
  const cache = new Map<string, { at: number; items: NewsScoop[] }>();
  const inFlight = new Map<string, Promise<NewsScoop[]>>();

  const loadSource = async (source: NewsScoopSource): Promise<NewsScoop[]> => {
    const cached = cache.get(source.id);
    if (cached && now() - cached.at < NEWS_SCOOP_CACHE_MS) return cached.items;
    const pending = inFlight.get(source.id);
    if (pending) return pending;
    const task = (async () => {
      try {
        const response = await fetcher(source.url, {
          headers: { Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8', 'User-Agent': 'SeenIt/1.0 (lecteur RSS)' },
          redirect: 'follow',
          signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`feed_http_${response.status}`);
        const items = parseRssFeed(await readBoundedText(response), source.id, source.host, now())
          .map(item => ({ ...item, sourceName: source.name, lang: source.lang }));
        cache.set(source.id, { at: now(), items });
        return items;
      } catch {
        // Panne : liste connue gardée, nouvel essai dans 5 minutes (pas un appel par requête).
        const items = cached?.items ?? [];
        cache.set(source.id, { at: now() - NEWS_SCOOP_CACHE_MS + 5 * 60 * 1000, items });
        return items;
      } finally {
        inFlight.delete(source.id);
      }
    })();
    inFlight.set(source.id, task);
    return task;
  };

  return async function readScoops(): Promise<NewsScoop[]> {
    const lists = await Promise.all(sources.map(loadSource));
    const minDate = now() - NEWS_SCOOP_MAX_AGE_MS;
    // Un même article peut figurer dans deux flux d'une source (AlloCiné séries et actualités) : une seule fois.
    const byUrl = new Map<string, NewsScoop>();
    for (const item of lists.flat()) if (item.publishedAt >= minDate && !byUrl.has(item.url)) byUrl.set(item.url, item);
    return [...byUrl.values()].sort((a, b) => b.publishedAt - a.publishedAt);
  };
}

export function registerNewsScoopRoutes(app: Application, dependencies: { authenticate: RequestHandler; readScoops?: () => Promise<NewsScoop[]> }): void {
  const readScoops = dependencies.readScoops ?? createNewsScoopReader();
  app.get('/api/news/scoops', dependencies.authenticate, async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, max-age=600');
    try {
      res.json({ items: await readScoops() });
    } catch {
      res.status(503).json({ items: [] });
    }
  });
}
