import { type LiveDownloadItem } from '../../services/sonarrRadarr';
import { useLiveDownloadStore } from '../../store/liveDownloadStore';
import { auth } from '../../lib/firebase';
import { enqueueDownloadFailureNotification } from './downloadFailureNotificationClient';
import { type DownloadFailureCode } from './downloadNoRelease';
import type { DownloadAvailability } from './downloadAvailability';

const requestOwners = new Map<string, string>();

/**
 * SEENIT-DOWNLOAD-025 : toute demande acceptée ou mise en attente passe ici, quel que soit l'écran qui l'a lancée.
 * Chargé à la demande ; un suivi impossible ne change jamais le sort du téléchargement.
 */
function followRequestedMedia(id: string): void {
  const item = useLiveDownloadStore.getState().downloads.find(download => download.id === id);
  if (!item?.tmdbId || !item.mediaType) return;
  const media = { mediaType: item.mediaType, tmdbId: item.tmdbId, title: item.seriesTitle || item.movieTitle || item.title, posterPath: item.posterPath };
  void import('../shows/followDownloadedMedia').then(({ followDownloadedMedia }) => followDownloadedMedia(media)).catch(() => undefined);
}

export interface BeginDownloadRequestInput {
  title: string;
  seriesTitle?: string;
  movieTitle?: string;
  mediaType: 'tv' | 'movie';
  tmdbId?: number | string;
  tvdbId?: number | string;
  imdbId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  posterPath?: string;
  backdropPath?: string;
  downloadClient: string;
  statusText?: string;
  releaseTitle?: string;
  quality?: string;
}

export function beginDownloadRequest(input: BeginDownloadRequestInput): string {
  const id = useLiveDownloadStore.getState().addOptimisticDownload({
    title: input.title,
    seriesTitle: input.seriesTitle || (input.mediaType === 'tv' ? input.title : undefined),
    movieTitle: input.movieTitle || (input.mediaType === 'movie' ? input.title : undefined),
    mediaType: input.mediaType,
    tmdbId: input.tmdbId ? Number(input.tmdbId) : undefined,
    tvdbId: input.tvdbId ? Number(input.tvdbId) : undefined,
    imdbId: input.imdbId,
    seasonNumber: input.seasonNumber,
    episodeNumber: input.episodeNumber,
    posterPath: input.posterPath,
    backdropPath: input.backdropPath,
    downloadClient: input.downloadClient,
    importState: /^(Sonarr|Radarr)$/i.test(input.downloadClient) ? 'pending' : undefined,
    progress: 0,
    status: 'submitting',
    statusText: input.statusText || `Demande prise en compte • envoi à ${input.downloadClient}…`,
    releaseTitle: input.releaseTitle || input.title,
    quality: input.quality,
    addedAt: Date.now(),
    isOptimistic: true,
    isRestored: false
  });
  if (auth.currentUser) requestOwners.set(id, auth.currentUser.uid);
  return id;
}

export function acceptDownloadRequest(
  id: string,
  statusText: string,
  status: 'searching' | 'queued' = 'searching'
): void {
  const ownerUid = requestOwners.get(id);
  if (ownerUid && ownerUid !== auth.currentUser?.uid) return;
  requestOwners.delete(id);
  useLiveDownloadStore.getState().updateDownloadRequest(id, {
    progress: 0,
    status,
    statusText,
    errorMessage: undefined,
    isOptimistic: true,
    isRestored: false
  });
  followRequestedMedia(id);

  // Un seul moteur est autorisé à écrire dans liveDownloadStore : le polling central.
  // Cela évite les courses entre Radarr/Sonarr, qBittorrent et les anciens watchers.
  void useLiveDownloadStore.getState().fetchDownloads();
}

export function failDownloadRequest(id: string, message: string, failureCode?: DownloadFailureCode, availability?: DownloadAvailability): void {
  const ownerUid = requestOwners.get(id);
  if (ownerUid && ownerUid !== auth.currentUser?.uid) return;
  useLiveDownloadStore.getState().updateDownloadRequest(id, {
    progress: 0,
    status: failureCode === 'no_release' ? 'waiting' : 'error',
    statusText: failureCode === 'no_release' ? 'En attente de disponibilité' : 'Impossible de lancer le téléchargement',
    errorMessage: failureCode === 'no_release' ? undefined : message,
    availability: failureCode === 'no_release' ? availability || { reason: 'no_release', automatic: false } : undefined,
    isOptimistic: true,
    isRestored: false
  });
  if (failureCode === 'no_release') followRequestedMedia(id);
  const item = useLiveDownloadStore.getState().downloads.find(download => download.id === id);
  if (failureCode === 'no_release' && ownerUid && item?.status === 'waiting' && item.tmdbId && item.mediaType) {
    enqueueDownloadFailureNotification({
      ownerUid, requestId: item.requestId || id, failureCode,
      mediaType: item.mediaType, tmdbId: Number(item.tmdbId),
      title: (item.seriesTitle || item.movieTitle || item.title).trim().slice(0, 180),
      ...(item.seasonNumber !== undefined ? { season: item.seasonNumber } : {}),
      ...(item.episodeNumber !== undefined ? { episode: item.episodeNumber } : {})
    });
  }
  requestOwners.delete(id);
}

/** Réponse de Sonarr/Radarr quand le fichier est déjà là (`sonarrRadarrSearch`, `episodeSeasonPackFallback`). */
export const isAlreadyAvailableMessage = (message?: string) => /est déjà disponible/i.test(message || '');

/**
 * Retour terrain du 16/11 (Dexter S02E01 déjà sur Plex, carte « À régler : déjà disponible ») : une demande qui n'a
 * rien lancé parce que le fichier existe n'est pas un échec. Elle est fermée (retirée de la liste et du partage),
 * jamais laissée « À régler ».
 */
export function dismissDownloadRequest(id: string, message: string): void {
  const ownerUid = requestOwners.get(id);
  if (ownerUid && ownerUid !== auth.currentUser?.uid) return;
  requestOwners.delete(id);
  const store = useLiveDownloadStore.getState();
  store.updateDownloadRequest(id, { progress: 0, status: 'error', statusText: 'Déjà disponible', errorMessage: message, isOptimistic: true, isRestored: false });
  const item = useLiveDownloadStore.getState().downloads.find(download => download.id === id);
  if (item) void store.removeDownload(item);
}

export function updateDownloadRequest(
  id: string,
  patch: Partial<LiveDownloadItem>
): void {
  useLiveDownloadStore.getState().updateDownloadRequest(id, patch);
}
