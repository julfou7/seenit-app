import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { AppLauncher } from '@capacitor/app-launcher';
import { authenticatedFetch, getAuthenticatedHeaders } from '../lib/apiAuth';
import {
  buildMagnetLink,
  isSafeMagnetLink,
  normalizeBtih
} from '../features/downloads/magnetLink';

export { buildMagnetLink } from '../features/downloads/magnetLink';

export interface C411Torrent {
  id: number;
  infoHash: string;
  name: string;
  description?: string;
  size: number;
  seeders: number;
  leechers: number;
  completions?: number;
  language?: string;
  quality?: string;
  uploader?: string;
  createdAt?: string;
  isExclusive?: boolean;
  isFreeleech?: boolean;
  category?: {
    id: number;
    name: string;
    slug: string;
    color?: string;
    icon?: string;
  };
  subcategory?: {
    id: number;
    categoryId?: number;
    name: string;
    slug: string;
  };
  magnetUri?: string;
}

export interface C411SearchParams {
  query: string;
  mediaType?: 'movie' | 'tv';
  year?: string | number;
}

const SEENIT_API_ORIGIN = 'https://seenit.cloud.run';

function getBackendEndpoints(path: string): string[] {
  if (Capacitor.isNativePlatform()) {
    return [`${SEENIT_API_ORIGIN}${path}`];
  }

  if (typeof window !== 'undefined' && window.location.origin === SEENIT_API_ORIGIN) {
    return [path];
  }

  // En preview/dev Web : backend courant en priorité, production SeenIt en secours.
  return [path, `${SEENIT_API_ORIGIN}${path}`];
}

function parseResponseData(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Normalise la taille en Mo / Go.
 */
export function formatTorrentSize(bytes: number): string {
  if (!bytes || bytes === 0) return '0 Mo';
  const k = 1024;
  const sizes = ['Octets', 'Ko', 'Mo', 'Go', 'To'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

/**
 * Ouvre le client BitTorrent adapté à la plateforme. Android passe par le
 * résolveur d'applications natif ; la PWA remet le protocole au navigateur.
 */
export async function openC411Magnet(magnetUri: unknown): Promise<boolean> {
  if (!isSafeMagnetLink(magnetUri)) return false;

  if (Capacitor.isNativePlatform()) {
    try {
      const result = await AppLauncher.openUrl({ url: magnetUri });
      return Boolean(result?.completed);
    } catch {
      return false;
    }
  }

  try {
    window.location.href = magnetUri;
    return true;
  } catch {
    return false;
  }
}

/**
 * Recherche des torrents C411 via un backend SeenIt authentifié.
 * Une réponse valide vide retourne []; une panne réseau lève une erreur pour ne plus
 * confondre "aucun résultat" et "tracker indisponible".
 */
export async function searchC411Torrents(params: C411SearchParams): Promise<C411Torrent[]> {
  const query = (params.query || '').trim();
  if (!query) return [];

  const payload = {
    query,
    mediaType: params.mediaType,
    year: params.year ? String(params.year) : undefined
  };

  let lastError: Error | null = null;

  for (const endpoint of getBackendEndpoints('/api/c411/search')) {
    try {
      let status = 0;
      let data: any = null;

      if (Capacitor.isNativePlatform()) {
        const response = await CapacitorHttp.post({
          url: endpoint,
          headers: await getAuthenticatedHeaders({
            Accept: 'application/json',
            'Content-Type': 'application/json'
          }),
          data: payload,
          connectTimeout: 6000,
          readTimeout: 6000
        });
        status = response.status;
        data = parseResponseData(response.data);
      } else {
        const response = await authenticatedFetch(endpoint, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(6000)
        });
        status = response.status;
        data = await response.json().catch(() => null);
      }

      if (status >= 200 && status < 300) {
        const list = Array.isArray(data?.torrents)
          ? data.torrents
          : Array.isArray(data?.data)
            ? data.data
            : null;

        if (list) {
          return list.map((torrent: C411Torrent) => {
            const infoHash = normalizeBtih(torrent.infoHash);
            return {
              ...torrent,
              infoHash: infoHash || '',
              magnetUri: infoHash
                ? buildMagnetLink(infoHash, torrent.name) || undefined
                : undefined
            };
          });
        }

        throw new Error('Réponse C411 invalide.');
      }

      const message = data?.error || data?.message || `C411 indisponible (${status}).`;
      if ([400, 401, 403].includes(status)) {
        throw new Error(message);
      }

      lastError = new Error(message);
    } catch (error: unknown) {
      lastError = new Error(error instanceof Error && error.message ? error.message : 'Impossible de joindre C411.');
    }
  }

  console.warn('[C411] Recherche indisponible:', lastError?.message);
  throw lastError || new Error('Impossible de joindre C411.');
}

export interface C411TopItem { mediaType: 'movie' | 'tv'; tmdbId: number; rank: number; seeders: number; releases: number }

/**
 * SEENIT-C411-004 (#900) — Top C411 par le backend SeenIt authentifié (Web et Capacitor). Une panne ou une
 * clé refusée lève une erreur au message lisible : jamais un classement vide.
 */
export async function getC411Top(scope: 'videos' | 'movie' | 'tv' = 'videos', page = 1): Promise<{ items: C411TopItem[]; unresolved: number; hasMore: boolean }> {
  let lastError: Error | null = null;
  for (const endpoint of getBackendEndpoints('/api/c411/top')) {
    try {
      let status = 0;
      let data: { items?: unknown; unresolved?: unknown; hasMore?: unknown; error?: unknown; code?: unknown } | null = null;
      if (Capacitor.isNativePlatform()) {
        const response = await CapacitorHttp.post({ url: endpoint, headers: await getAuthenticatedHeaders({ Accept: 'application/json', 'Content-Type': 'application/json' }), data: { scope, page }, connectTimeout: 15000, readTimeout: 15000 });
        status = response.status;
        data = parseResponseData(response.data);
      } else {
        const response = await authenticatedFetch(endpoint, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, page }), signal: AbortSignal.timeout(15000) });
        status = response.status;
        data = await response.json().catch(() => null);
      }
      if (status >= 200 && status < 300 && Array.isArray(data?.items)) {
        const items = (data.items as C411TopItem[]).filter(item => (item.mediaType === 'movie' || item.mediaType === 'tv') && Number.isSafeInteger(item.tmdbId) && item.tmdbId > 0);
        return { items, unresolved: Number(data.unresolved) || 0, hasMore: data.hasMore === true };
      }
      const message = typeof data?.error === 'string' ? data.error : `Classement C411 indisponible (${status}).`;
      // Réponse métier du backend (réglage, clé, limite) : définitive, pas de second essai.
      if (status >= 400 && status < 500) throw Object.assign(new Error(message), { final: true });
      lastError = new Error(message);
    } catch (error: unknown) {
      if (error instanceof Error && (error as Error & { final?: boolean }).final) throw error;
      lastError = new Error(error instanceof Error && error.message ? error.message : 'Impossible de joindre C411.');
    }
  }
  throw lastError || new Error('Impossible de joindre C411.');
}

/**
 * Vérifie une clé C411 via le backend SeenIt authentifié.
 */
export async function testC411Connection(apiKey: string): Promise<{ success: boolean; message: string }> {
  const normalizedApiKey = apiKey.trim();
  if (!normalizedApiKey) {
    return { success: false, message: 'Clé API C411 manquante.' };
  }

  let lastMessage = 'Impossible de joindre le serveur SeenIt.';

  for (const endpoint of getBackendEndpoints('/api/c411/test')) {
    try {
      let status = 0;
      let data: { success?: boolean; message?: string; error?: string } | null = null;

      if (Capacitor.isNativePlatform()) {
        const response = await CapacitorHttp.post({
          url: endpoint,
          headers: await getAuthenticatedHeaders({
            Accept: 'application/json',
            'Content-Type': 'application/json'
          }),
          data: { apiKey: normalizedApiKey },
          connectTimeout: 6000,
          readTimeout: 6000
        });
        status = response.status;
        data = parseResponseData(response.data);
      } else {
        const response = await authenticatedFetch(endpoint, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: normalizedApiKey }),
          signal: AbortSignal.timeout(6000)
        });
        status = response.status;
        data = await response.json().catch(() => null);
      }

      if (status >= 200 && status < 300 && data?.success) {
        return {
          success: true,
          message: data.message || 'Connexion C411 réussie !'
        };
      }

      if ([400, 401, 403].includes(status)) {
        return {
          success: false,
          message: data?.error || 'Clé API C411 refusée.'
        };
      }

      lastMessage = data?.error || data?.message || `Serveur C411 indisponible (${status}).`;
    } catch (error: unknown) {
      lastMessage = error instanceof Error && error.message ? error.message : lastMessage;
    }
  }

  return { success: false, message: lastMessage };
}
