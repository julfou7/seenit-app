import { Capacitor } from '@capacitor/core';
import { recordClientOperationalSignal } from '../logging/clientOperationalDiagnostics.ts';

const localConsole = globalThis.console;
import { Directory, Filesystem } from '@capacitor/filesystem';

const NOTIFICATION_MEDIA_DIR = 'notification-media';
const SEENIT_DATA_SCHEME = 'seenit-data://';
const NATIVE_IMAGE_CONNECT_TIMEOUT_MS = 2_500;
const NATIVE_IMAGE_READ_TIMEOUT_MS = 2_500;
const MAX_NATIVE_IMAGE_FILE_BYTES = 512 * 1024;
const NATIVE_IMAGE_DOWNLOAD_ATTEMPTS = 3;
const NATIVE_IMAGE_RETRY_DELAYS_MS = [300, 1_000] as const;
/**
 * Issue #868 (revue Codex #1115) — le worker natif libère le cache en évinçant les fichiers dont
 * `lastModified()` dépasse 60 jours. Une affiche réutilisée par un rappel local doit donc voir sa date
 * rafraîchie, sinon elle serait évincée alors qu'un rappel imminent pointe encore vers elle. Le
 * rafraîchissement n'a lieu qu'au-delà d'un jour pour éviter de réécrire le fichier à chaque rappel.
 */
const NATIVE_IMAGE_RECENCY_REFRESH_MS = 24 * 60 * 60 * 1000;
const ALLOWED_NATIVE_IMAGE_HOSTS = new Set(['image.tmdb.org', 'seenit.app']);

type NotificationMediaFileOptions = { path: string; directory: Directory };

interface NotificationMediaFilesystem {
  mkdir(options: NotificationMediaFileOptions & { recursive?: boolean }): Promise<unknown>;
  stat(options: NotificationMediaFileOptions): Promise<{ type?: string; size?: number; mtime?: number }>;
  deleteFile(options: NotificationMediaFileOptions): Promise<unknown>;
  downloadFile(options: NotificationMediaFileOptions & {
    url: string;
    recursive?: boolean;
    progress?: boolean;
    connectTimeout?: number;
    readTimeout?: number;
  }): Promise<unknown>;
  /** Copie un fichier vers une destination absente : la copie porte une date de modification neuve. */
  copy?(options: { from: string; to: string; directory: Directory; toDirectory?: Directory }): Promise<unknown>;
}

export interface NotificationMediaDependencies {
  isNativePlatform: () => boolean;
  filesystem: NotificationMediaFilesystem;
  sleep: (ms: number) => Promise<void>;
}

const defaultDependencies: NotificationMediaDependencies = {
  isNativePlatform: () => Capacitor.isNativePlatform(),
  filesystem: Filesystem,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
};

const directoryReadyByFilesystem = new WeakMap<object, Promise<void>>();
const downloadsInFlightByFilesystem = new WeakMap<object, Map<string, Promise<string | undefined>>>();

export interface NotificationMediaVisual {
  icon?: string;
  image?: string;
}

export function isAllowedNativeNotificationImageUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && ALLOWED_NATIVE_IMAGE_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export function notificationMediaCachePath(url: string): string {
  let hash = 2166136261;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${NOTIFICATION_MEDIA_DIR}/${(hash >>> 0).toString(16)}.img`;
}

export function notificationMediaPrivateRef(url: string): string {
  return `${SEENIT_DATA_SCHEME}${notificationMediaCachePath(url)}`;
}

type NativeNotificationImageSize = 'w342' | 'w500';

/**
 * Les données suivies peuvent contenir soit un chemin TMDB brut, soit une URL
 * TMDB déjà matérialisée par une ancienne synchro/Plex (w500, w1280, original).
 * Le cache notification applique son propre budget : toute image TMDB est donc
 * ramenée à la taille requise avant de calculer la clé locale ou de télécharger.
 */
export function normalizeNativeNotificationImageUrl(
  url: string | undefined,
  size: NativeNotificationImageSize,
): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('/')) return `https://image.tmdb.org/t/p/${size}${url}`;

  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'image.tmdb.org') return url;
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return url;

    const imagePath = parsed.pathname.match(/^\/t\/p\/[^/]+(\/.+)$/)?.[1];
    if (!imagePath) return url;

    parsed.protocol = 'https:';
    parsed.pathname = `/t/p/${size}${imagePath}`;
    return parsed.toString();
  } catch {
    return url;
  }
}

function dependencyKey(dependencies: NotificationMediaDependencies): object {
  return dependencies.filesystem as unknown as object;
}

async function hasNotificationMediaDirectory(dependencies: NotificationMediaDependencies): Promise<boolean> {
  try {
    const stat = await dependencies.filesystem.stat({
      path: NOTIFICATION_MEDIA_DIR,
      directory: Directory.Data,
    });
    return stat.type === 'directory';
  } catch {
    return false;
  }
}

async function materializeNotificationMediaDirectory(
  dependencies: NotificationMediaDependencies,
): Promise<void> {
  // Directory.Data survit aux redémarrages et mises à jour alors que ce module
  // repart avec un WeakMap vide. Le mkdir Android de @capacitor/filesystem 8
  // rejette un dossier déjà présent : son existence est donc un état sain, pas
  // une erreur qui doit empêcher le prochain cache miss de télécharger l'image.
  if (await hasNotificationMediaDirectory(dependencies)) return;

  try {
    await dependencies.filesystem.mkdir({
      path: NOTIFICATION_MEDIA_DIR,
      directory: Directory.Data,
      recursive: true
    });
  } catch (error) {
    // Couvre aussi la course entre le stat et mkdir : n'absorber l'erreur que
    // si le répertoire existe réellement après l'échec.
    if (await hasNotificationMediaDirectory(dependencies)) return;
    throw error;
  }
}

async function ensureNotificationMediaDirectory(dependencies: NotificationMediaDependencies): Promise<void> {
  const key = dependencyKey(dependencies);
  let ready = directoryReadyByFilesystem.get(key);
  if (!ready) {
    ready = materializeNotificationMediaDirectory(dependencies).catch(error => {
      directoryReadyByFilesystem.delete(key);
      throw error;
    });
    directoryReadyByFilesystem.set(key, ready);
  }
  await ready;
}

type CachedImageState = { usable: false } | { usable: true; mtime?: number };

async function readCachedImage(
  path: string,
  dependencies: NotificationMediaDependencies,
): Promise<CachedImageState> {
  try {
    const stat = await dependencies.filesystem.stat({ path, directory: Directory.Data });
    const usable = stat.type === 'file'
      && typeof stat.size === 'number'
      && stat.size > 0
      && stat.size <= MAX_NATIVE_IMAGE_FILE_BYTES;
    return usable ? { usable: true, mtime: stat.mtime } : { usable: false };
  } catch {
    return { usable: false };
  }
}

async function hasUsableCachedImage(
  path: string,
  dependencies: NotificationMediaDependencies,
): Promise<boolean> {
  return (await readCachedImage(path, dependencies)).usable;
}

/**
 * Rafraîchit la date de modification d'une affiche réutilisée en la recopiant (copie vers un temporaire,
 * suppression, recopie vers le chemin d'origine) : seules des copies vers une destination absente sont
 * utilisées, sans dépendre de la sémantique d'écrasement de `rename`. Renvoie `false` si le fichier n'est
 * plus utilisable à la fin, pour que l'appelant le re-télécharge.
 */
async function refreshCachedImageRecency(
  path: string,
  dependencies: NotificationMediaDependencies,
): Promise<boolean> {
  const { filesystem } = dependencies;
  if (!filesystem.copy) return true;
  const temporary = `${path}.touch`;
  try {
    await filesystem.deleteFile({ path: temporary, directory: Directory.Data }).catch(() => undefined);
    await filesystem.copy({ from: path, to: temporary, directory: Directory.Data });
    await filesystem.deleteFile({ path, directory: Directory.Data });
    await filesystem.copy({ from: temporary, to: path, directory: Directory.Data });
  } catch (error) {
    localConsole.warn('Notification media recency refresh failed:', error);
  } finally {
    await filesystem.deleteFile({ path: temporary, directory: Directory.Data }).catch(() => undefined);
  }
  return hasUsableCachedImage(path, dependencies);
}

async function reuseOrDownloadNotificationImage(
  url: string,
  path: string,
  dependencies: NotificationMediaDependencies,
): Promise<string | undefined> {
  const cached = await readCachedImage(path, dependencies);
  if (cached.usable) {
    const stale = typeof cached.mtime === 'number' && Date.now() - cached.mtime >= NATIVE_IMAGE_RECENCY_REFRESH_MS;
    if (!stale || await refreshCachedImageRecency(path, dependencies)) {
      return notificationMediaPrivateRef(url);
    }
  }
  return downloadNotificationImageWithRetries(url, path, dependencies);
}

function getDownloadsInFlight(dependencies: NotificationMediaDependencies): Map<string, Promise<string | undefined>> {
  const key = dependencyKey(dependencies);
  let map = downloadsInFlightByFilesystem.get(key);
  if (!map) {
    map = new Map();
    downloadsInFlightByFilesystem.set(key, map);
  }
  return map;
}

async function downloadNotificationImageWithRetries(
  url: string,
  path: string,
  dependencies: NotificationMediaDependencies,
): Promise<string | undefined> {
  await ensureNotificationMediaDirectory(dependencies);
  let lastError: unknown;

  for (let attempt = 0; attempt < NATIVE_IMAGE_DOWNLOAD_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await dependencies.sleep(NATIVE_IMAGE_RETRY_DELAYS_MS[attempt - 1] ?? 0);
    }

    try {
      await dependencies.filesystem.deleteFile({ path, directory: Directory.Data }).catch(() => undefined);
      await dependencies.filesystem.downloadFile({
        url,
        path,
        directory: Directory.Data,
        recursive: true,
        progress: false,
        connectTimeout: NATIVE_IMAGE_CONNECT_TIMEOUT_MS,
        readTimeout: NATIVE_IMAGE_READ_TIMEOUT_MS
      });

      if (await hasUsableCachedImage(path, dependencies)) {
        return notificationMediaPrivateRef(url);
      }

      await dependencies.filesystem.deleteFile({ path, directory: Directory.Data }).catch(() => undefined);
      lastError = new Error('NOTIFICATION_MEDIA_INVALID_DOWNLOAD');
    } catch (error) {
      lastError = error;
      await dependencies.filesystem.deleteFile({ path, directory: Directory.Data }).catch(() => undefined);
    }
  }

  if (lastError) throw lastError;
  return undefined;
}

async function cacheNativeNotificationImage(
  url: string,
  dependencies: NotificationMediaDependencies,
): Promise<string | undefined> {
  if (!isAllowedNativeNotificationImageUrl(url)) return undefined;

  const path = notificationMediaCachePath(url);
  const inFlight = getDownloadsInFlight(dependencies);
  const existing = inFlight.get(path);
  if (existing) return existing;

  // Directory.Data est persistant : une image déjà matérialisée est réutilisée
  // sans nouvel appel réseau ni refetch de métadonnées TMDB (sa date est seulement
  // rafraîchie si elle est ancienne, cf. #868). La réutilisation passe par la même
  // coalescence que le téléchargement pour que deux rafraîchissements ne se croisent pas.
  const request = reuseOrDownloadNotificationImage(url, path, dependencies);
  inFlight.set(path, request);
  try {
    return await request;
  } finally {
    if (inFlight.get(path) === request) inFlight.delete(path);
  }
}

async function cacheNativeNotificationImageSafely(
  url: string | undefined,
  dependencies: NotificationMediaDependencies,
): Promise<string | undefined> {
  if (!url) return undefined;
  try {
    return await cacheNativeNotificationImage(url, dependencies);
  } catch (error) {
    recordClientOperationalSignal('NOTIFICATION_CLIENT_FAILED');
    localConsole.warn('Notification media cache failed after bounded retries; keeping notification without this visual:', error);
    return undefined;
  }
}

/**
 * Prépare les visuels d'une notification sans jamais transporter les octets de
 * l'image dans le pont Capacitor. Sur Android, les fichiers sont téléchargés
 * une seule fois dans Directory.Data puis réutilisés par URI privée stable.
 * Un cache miss est retenté de façon bornée et les demandes concurrentes pour
 * la même image sont coalescées. Sur le Web, les URL restent directement
 * exploitables par l'API Notification/service worker.
 */
export async function resolveNotificationMediaVisual(
  nativePosterUrl?: string,
  richImageUrl?: string,
  dependencyOverrides: Partial<NotificationMediaDependencies> = {},
): Promise<NotificationMediaVisual> {
  const dependencies: NotificationMediaDependencies = {
    ...defaultDependencies,
    ...dependencyOverrides,
  };

  if (!dependencies.isNativePlatform()) {
    return {
      icon: nativePosterUrl,
      image: richImageUrl || nativePosterUrl
    };
  }

  const boundedPosterUrl = normalizeNativeNotificationImageUrl(nativePosterUrl, 'w342');
  const boundedRichImageUrl = richImageUrl && richImageUrl !== nativePosterUrl
    ? normalizeNativeNotificationImageUrl(richImageUrl, 'w500')
    : undefined;

  const [localPoster, localRichImage] = await Promise.all([
    cacheNativeNotificationImageSafely(boundedPosterUrl, dependencies),
    cacheNativeNotificationImageSafely(boundedRichImageUrl, dependencies)
  ]);

  if (!localPoster && !localRichImage) {
    localConsole.warn('Notification media unavailable; using text-only notification');
    return {};
  }

  return {
    icon: localPoster || localRichImage,
    image: localRichImage || localPoster
  };
}
