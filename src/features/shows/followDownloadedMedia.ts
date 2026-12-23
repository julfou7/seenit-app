import { collection, doc, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firebaseErrors';
import { useShowsStore } from '../../store/showsStore';
import type { Show } from '../../types';
import { normalizeTrackedMediaState } from './mediaTrackingState';
import { showDocumentData } from './showDocument';
import { tmdb } from './tmdb';

export interface DownloadedMedia {
  mediaType: 'movie' | 'tv';
  tmdbId?: number | string;
  /** Titre connu au lancement ; la fiche TMDB en français le remplace quand elle répond. */
  title: string;
  posterPath?: string | null;
}

export type FollowOutcome = 'followed' | 'resumed' | 'already' | 'skipped';

const inFlight = new Map<string, Promise<FollowOutcome>>();

const findTracked = (mediaType: 'movie' | 'tv', tmdbId: number) => useShowsStore.getState().shows
  .find(show => Number(show.tmdbId) === tmdbId && (show.mediaType || 'tv') === mediaType);

async function follow(media: DownloadedMedia, tmdbId: number, owner: string): Promise<FollowOutcome> {
  const sameOwner = () => auth.currentUser?.uid === owner;
  // Bibliothèque pas encore lue : sans elle, un titre déjà suivi passerait pour nouveau et serait créé en double.
  if (!useShowsStore.getState().initialized) await useShowsStore.getState().fetchShows();
  if (!sameOwner() || !useShowsStore.getState().initialized) return 'skipped';

  const resumeOrKeep = async (existing: Show): Promise<FollowOutcome> => {
    if (existing.status !== 'dropped') return 'already';
    const { status } = normalizeTrackedMediaState({ ...existing, status: 'watching' as const });
    const updates = { status, updatedAt: Date.now() };
    useShowsStore.getState().updateShowOptimistic(existing.id, updates);
    try {
      await updateDoc(doc(db, 'users', owner, 'shows', existing.id), updates);
      return 'resumed';
    } catch (error: unknown) {
      if (sameOwner()) useShowsStore.getState().updateShowOptimistic(existing.id, { status: existing.status, updatedAt: existing.updatedAt });
      handleFirestoreError(error, OperationType.UPDATE, `users/${owner}/shows/${existing.id}`);
      return 'skipped';
    }
  };

  const tracked = findTracked(media.mediaType, tmdbId);
  if (tracked) return resumeOrKeep(tracked);

  const response = await (media.mediaType === 'movie' ? tmdb.getMovieDetails(tmdbId) : tmdb.getShowDetails(tmdbId)).catch(() => null);
  const details = response?.ok ? response.value : null;
  if (!sameOwner()) return 'skipped';
  // Relu après l'attente : un ajout manuel pendant la lecture TMDB n'est jamais écrasé.
  const addedMeanwhile = findTracked(media.mediaType, tmdbId);
  if (addedMeanwhile) return resumeOrKeep(addedMeanwhile);

  const now = Date.now();
  const firstAirDate = details?.first_air_date || details?.release_date;
  const docRef = doc(collection(db, 'users', owner, 'shows'));
  const show: Show = {
    id: docRef.id, userId: owner, tmdbId, mediaType: media.mediaType,
    title: details?.name || details?.title || media.title,
    posterPath: details?.poster_path || media.posterPath || null,
    backdropPath: details?.backdrop_path || null,
    ...(firstAirDate ? { firstAirDate } : {}),
    status: 'plan_to_watch', isArchived: false, seenEpisodes: [], episodeRecords: {}, createdAt: now, updatedAt: now
  };
  useShowsStore.getState().addShowOptimistic(show);
  try {
    await setDoc(docRef, showDocumentData(show));
    return 'followed';
  } catch (error: unknown) {
    if (sameOwner()) useShowsStore.getState().removeShowOptimistic(show.id);
    handleFirestoreError(error, OperationType.CREATE, `users/${owner}/shows`);
    return 'skipped';
  }
}

/**
 * SEENIT-DOWNLOAD-025 : un film ou une série dont le téléchargement est lancé (ou programmé) entre dans le suivi.
 * Un titre déjà suivi n'est jamais modifié (progression, notes, archive) ; un titre abandonné reprend. Sans toast :
 * le lancement a déjà le sien (SEENIT-DOWNLOAD-015). Plusieurs épisodes lancés ensemble n'ajoutent la série qu'une fois.
 */
export function followDownloadedMedia(media: DownloadedMedia): Promise<FollowOutcome> {
  const owner = auth.currentUser?.uid;
  const tmdbId = Number(media.tmdbId);
  if (!owner || !(tmdbId > 0)) return Promise.resolve('skipped');
  const key = `${owner}:${media.mediaType}:${tmdbId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const run = follow(media, tmdbId, owner).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}
