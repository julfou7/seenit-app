/**
 * SEENIT-PLEX-012 (#1220) — Outils de collecte Plex : joignabilité des serveurs, lecture parallèle des pages d'une
 * bibliothèque et plafond d'appels simultanés par serveur.
 */
import { mapOrderedWithConcurrency } from './orderedConcurrency.ts';

/** Appels simultanés vers un même serveur Plex, toutes bibliothèques confondues. */
export const PLEX_SERVER_MAX_REQUESTS = 6;
/** Serveur que plex.tv annonce déjà hors ligne : vérifié quand même, mais avec un délai court. */
export const PLEX_ABSENT_SERVER_PROBE_MS = 1_200;

/**
 * Champs jamais lus par SeenIt, retirés des listes de bibliothèque. Les identifiants (`Guid`), l'état vu et les dates
 * n'y figurent pas ; un serveur qui ignore ces paramètres renvoie simplement la réponse complète.
 */
const PLEX_UNUSED_LIST_FIELDS = 'excludeElements=Media,Role,Director,Writer,Producer,Genre,Country,Collection,Label,Similar,Rating,Image,UltraBlurColors,Chapter,Marker,Field&excludeFields=summary,tagline';

export function withoutUnusedPlexFields(endpoint: string): string {
  return `${endpoint}${endpoint.includes('?') ? '&' : '?'}${PLEX_UNUSED_LIST_FIELDS}`;
}

/**
 * Sonde toutes les connexions d'un serveur en même temps. Toute réponse HTTP prouve que le serveur est joignable ;
 * l'ordre de préférence reste celui de l'appelant, qui attend au plus un seul délai pour un serveur éteint.
 */
export function probePlexConnections(
  uris: readonly string[],
  request: (url: string, timeoutMs: number) => Promise<Response>,
  timeoutMs: number
): Map<string, Promise<boolean>> {
  return new Map([...new Set(uris)].map(uri => [uri, request(`${uri}/identity`, timeoutMs)
    .then(async response => { await response.body?.cancel(); return true; })
    .catch(() => false)]));
}

/** File d'attente simple : au plus `limit` tâches simultanées, dans l'ordre d'arrivée. */
export function createRequestLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async task => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export interface PlexPage<T> { items: T[]; totalSize?: number }

/**
 * Lit la première page, puis toutes les suivantes en parallèle quand le serveur a donné son total. Les pages sont
 * rendues dans l'ordre. `null` : total absent ou page plus courte que demandée, l'appelant lit alors page par page.
 */
export async function readRemainingPlexPages<T>(options: {
  first: PlexPage<T>;
  pageSize: number;
  concurrency: number;
  readPage: (page: number) => Promise<PlexPage<T>>;
}): Promise<T[][] | null> {
  const { first, pageSize, concurrency, readPage } = options;
  if (first.totalSize === undefined || first.items.length !== pageSize) return null;
  const pages = Array.from({ length: Math.max(0, Math.ceil(first.totalSize / pageSize) - 1) }, (_, index) => index + 1);
  return mapOrderedWithConcurrency(pages, concurrency, async page => (await readPage(page)).items);
}
