import { buildC411TopParams, c411TmdbIdentity, parseC411TopRelease, rankC411TopMedia, C411_TOP_DETAIL_LOOKUPS, C411_TOP_MAX_PAGES, C411_TOP_PAGE_SIZE, type C411TmdbIdentity, type C411TopEntry, type C411TopRelease, type C411TopScope } from './c411Top.ts';
/** Transport C411 côté serveur. Une réponse invalide ou un échec n'est jamais un catalogue vide. */
export async function fetchC411Torrents(options: { apiKey: string; query: string; searchParams: URLSearchParams; signal: () => AbortSignal; fetcher?: typeof fetch }): Promise<unknown[]> {
  const request = options.fetcher || fetch;
  const urls = [...new Set([
    `https://c411.org/api/torrents?${options.searchParams}`,
    `https://c411.org/api/torrents?${new URLSearchParams({ name: options.query, category: '1', page: '1', perPage: '100', viewMode: 'flat' })}`,
    `https://c411.org/api/torrents?${new URLSearchParams({ name: options.query })}`
  ])];
  let validEmpty = false;
  for (const [index, url] of urls.entries()) {
    const response = await request(url, { headers: { Authorization: `Bearer ${options.apiKey}`, Accept: 'application/json', 'User-Agent': 'SeenIt-App', Referer: 'https://c411.org/torrents' }, signal: options.signal() });
    // Une première erreur peut venir de la sous-catégorie ; le repli doit ensuite réussir réellement.
    if (!response.ok) {
      if (index === 0 && ![401, 403, 429].includes(response.status)) continue;
      throw new Error(`C411 indisponible (${response.status}).`);
    }
    const payload: unknown = await response.json();
    const data = payload && typeof payload === 'object' && 'data' in payload ? payload.data : null;
    if (!Array.isArray(data)) throw new Error('Réponse C411 invalide.');
    if (data.length) return data;
    validEmpty = true;
  }
  if (!validEmpty) throw new Error('Recherche C411 indisponible.');
  return [];
}


export type C411TopErrorCode = 'C411_AUTH_REJECTED' | 'C411_RATE_LIMITED' | 'C411_UNAVAILABLE' | 'C411_INVALID_RESPONSE';
export class C411TopError extends Error {
  readonly code: C411TopErrorCode;
  readonly retryAfter: string | null;
  constructor(code: C411TopErrorCode, message: string, retryAfter: string | null = null) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const topRecord = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const IDENTITY_CACHE_LIMIT = 5_000;

/**
 * SEENIT-C411-004 (#900) — Une page du Top C411 côté serveur : 25 releases du catalogue vidéo trié par seeders,
 * puis le détail des 10 premières releases sans identité dans la liste (une identité de release ne change pas :
 * cache par BTIH). Une panne ou une réponse invalide n'est jamais une page vide ; une clé refusée arrête tout.
 * Les releases d'un même titre (type + TMDB exact) sont regroupées ; Explorer fusionne les pages.
 */
export async function fetchC411TopPage(options: { apiKey: string; scope: C411TopScope; page: number; signal: () => AbortSignal; fetcher?: typeof fetch; identityCache?: Map<string, C411TmdbIdentity | null> }): Promise<{ entries: C411TopEntry[]; unresolved: number; scanned: number; hasMore: boolean }> {
  const request = options.fetcher || fetch;
  const get = async (url: string): Promise<unknown> => {
    const response = await request(url, { headers: { Authorization: `Bearer ${options.apiKey}`, Accept: 'application/json', 'User-Agent': 'SeenIt-App', Referer: 'https://c411.org/torrents' }, signal: options.signal(), redirect: 'error' });
    if (response.status === 401 || response.status === 403) throw new C411TopError('C411_AUTH_REJECTED', 'Clé C411 refusée.');
    if (response.status === 429) throw new C411TopError('C411_RATE_LIMITED', 'C411 limite les requêtes : réessaie dans un instant.', response.headers.get('retry-after'));
    if (!response.ok) throw new C411TopError('C411_UNAVAILABLE', `C411 indisponible (${response.status}).`);
    return response.json();
  };
  const page = Math.min(C411_TOP_MAX_PAGES, Math.max(1, Math.floor(options.page) || 1));
  const payload = topRecord(await get(`https://c411.org/api/torrents?${buildC411TopParams(options.scope, page)}`));
  const data = payload?.data;
  if (!Array.isArray(data)) throw new C411TopError('C411_INVALID_RESPONSE', 'Réponse C411 invalide.');
  const releases: C411TopRelease[] = [];
  const seen = new Set<string>();
  for (const item of data) {
    const release = parseC411TopRelease(item);
    if (release && !seen.has(release.key)) { seen.add(release.key); releases.push(release); }
  }
  const meta = topRecord(payload?.meta);
  const totalPages = Number(meta?.totalPages ?? meta?.last_page ?? meta?.lastPage);
  const pageSize = Number(meta?.perPage ?? meta?.per_page) || C411_TOP_PAGE_SIZE;
  const hasMore = page < C411_TOP_MAX_PAGES && data.length >= Math.min(pageSize, C411_TOP_PAGE_SIZE) && !(Number.isFinite(totalPages) && totalPages > 0 && page >= totalPages);
  const cache = options.identityCache;
  const missing = releases.filter(release => !release.identity && release.infoHash).slice(0, C411_TOP_DETAIL_LOOKUPS);
  const toFetch: C411TopRelease[] = [];
  for (const release of missing) {
    if (cache?.has(release.infoHash!)) release.identity = cache.get(release.infoHash!) ?? null;
    else toFetch.push(release);
  }
  for (let index = 0; index < toFetch.length; index += 5) {
    await Promise.all(toFetch.slice(index, index + 5).map(async release => {
      try {
        const detail = await get(`https://c411.org/api/torrents/${release.infoHash}`);
        release.identity = c411TmdbIdentity(topRecord(detail)?.data ?? detail);
        if (cache) {
          if (cache.size >= IDENTITY_CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
          cache.set(release.infoHash!, release.identity);
        }
      } catch (error: unknown) {
        // Une clé refusée arrête tout ; une autre panne laisse seulement cette release sans fiche.
        // #916 (revue Codex #914) : un délai dépassé, une annulation ou une limitation de C411 n'est pas propre à
        // cette release ; la route doit pouvoir répondre 504/429 au lieu d'un classement vide ou incomplet.
        if (error instanceof C411TopError && (error.code === 'C411_AUTH_REJECTED' || error.code === 'C411_RATE_LIMITED')) throw error;
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw error;
      }
    }));
  }
  return { ...rankC411TopMedia(releases), scanned: releases.length, hasMore };
}
