import { collection, doc, runTransaction } from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import { fetchAuthoritativeShowsForUser, useShowsStore } from '../../store/showsStore';
import { useJellyfinSyncStatus, type JellyfinSyncStatus } from './jellyfinSyncStatus';
import { useToastStore } from '../../store/toastStore';
import { appLogger } from '../../store/logStore';
import type { Show } from '../../types';
import { sha256Hex } from '../plex/plexTokenFingerprint';
import { mergePlexProgressMutation } from '../plex/plexProgressMerge';
import { cleanShowForFirestore, runPlexTasksWithConcurrency } from '../plex/plexResolution';
import { isPermanentPlexResolutionMiss } from '../plex/plexSyncIntegrity';
import { announcePlexSyncedItems } from '../plex/plexSyncToasts';
import { withLibraryImportLock } from '../../lib/libraryImportLock';
import { tmdb } from '../shows/tmdb';
import { assertJellyfinAccount, commitJellyfinCursor, JellyfinDisconnectedError, loadJellyfinAccount, openJellyfinSession } from './jellyfinAccount';
import { JellyfinError, readJellyfin } from './jellyfinApi';
import {
  attachJellyfinSeriesIds, collectJellyfinPlayed, collectJellyfinUnplayed, JELLYFIN_DELTA_OVERLAP_MS, jellyfinPlayKey, planJellyfinCursor,
  type JellyfinItem, type JellyfinRead,
} from './jellyfinCollect';
import { hasJellyfinOwnedProgress, planJellyfinSync, type JellyfinTitle } from './jellyfinReconcile';

export interface JellyfinSyncResult { success: boolean; connected: boolean; changed: number; error?: string }

const WRITE_CHUNK = 250;
const UNRESOLVED_LOG_LIMIT = 20;
const active = new Map<string, Promise<JellyfinSyncResult>>();

type TmdbMedia = { id?: unknown; title?: string; name?: string; original_title?: string; original_name?: string; poster_path?: string | null; backdrop_path?: string | null; release_date?: string; first_air_date?: string };

const imageUrl = (path: string | null | undefined, size: string) => !path ? null : path.startsWith('http') ? path : `https://image.tmdb.org/t/p/${size}${path}`;

function toTitle(media: TmdbMedia, fallback: string): JellyfinTitle {
  const title = media.title || media.name || fallback;
  return {
    tmdbId: Number(media.id), title, originalTitle: media.original_title || media.original_name || title,
    posterPath: imageUrl(media.poster_path, 'w500'), backdropPath: imageUrl(media.backdrop_path, 'w1280'),
    firstAirDate: media.first_air_date || media.release_date || '',
  };
}

/** Identité TMDB par identifiants exacts seulement (TMDB, IMDb, TVDB), jamais par titre. Une panne TMDB est relancée. */
async function resolveTitle(item: JellyfinItem): Promise<JellyfinTitle | null> {
  const { tmdbId, imdbId, tvdbId } = item.ids;
  const lookups = [
    tmdbId ? () => tmdb.getMediaDetails(tmdbId, item.mediaType) : null,
    imdbId ? () => tmdb.findByExternalId(imdbId, 'imdb_id', item.mediaType) : null,
    tvdbId ? () => tmdb.findByExternalId(tvdbId, 'tvdb_id', item.mediaType) : null,
  ];
  for (const lookup of lookups) {
    if (!lookup) continue;
    const result = await lookup() as { ok: boolean; value?: TmdbMedia; error?: unknown };
    if (result.ok && Number(result.value?.id) > 0) return toTitle(result.value as TmdbMedia, item.title);
    if (!result.ok && !isPermanentPlexResolutionMiss(result.error)) throw new Error('TMDB est indisponible pour le moment.');
  }
  return null;
}

const identityOf = (item: JellyfinItem) => `${item.mediaType}:${item.titleId}`;

async function runJellyfinSync(uid: string, delta: boolean, silent: boolean): Promise<JellyfinSyncResult> {
  const setStatus = (status: JellyfinSyncStatus | null) => useJellyfinSyncStatus.setState({ status });
  const publish = (message: string, percent?: number) => setStatus({ uid, busy: true, message, percent });
  const assertUser = () => { if (auth.currentUser?.uid !== uid) throw new Error('Compte SeenIt modifié pendant la synchronisation'); };
  const abort = new AbortController();
  const stopWatchingUser = auth.onAuthStateChanged(user => { if (user?.uid !== uid) abort.abort(new Error('Compte SeenIt modifié pendant la synchronisation')); });
  try {
    assertUser();
    const account = await loadJellyfinAccount(uid);
    if (!account) return { success: false, connected: false, changed: 0, error: 'Aucun compte Jellyfin associé' };
    publish(delta ? 'Lecture des visionnages récents…' : 'Lecture de ta bibliothèque Jellyfin…');
    const session = await openJellyfinSession(uid, account);
    const read: JellyfinRead = (path, query) => readJellyfin(session, path, query, abort.signal);
    const startedAt = Date.now();
    // Sans synchro complète réussie, il n'y a pas de point de départ : tout est lu.
    const isDelta = delta && account.playCursor !== null;
    const since = isDelta ? (account.playCursor as number) - JELLYFIN_DELTA_OVERLAP_MS : null;
    const progress = (label: string) => (done: number, total: number) => publish(`${label} (${done.toLocaleString('fr-FR')}/${total.toLocaleString('fr-FR')})`, total > 0 && !isDelta ? Math.min(100, Math.round(done / total * 100)) : undefined);
    const collected = await collectJellyfinPlayed(read, account.userId, since, progress('Lecture des titres vus'));
    const known = new Set(account.recentPlays);
    const played = isDelta ? collected.filter(item => !known.has(jellyfinPlayKey(item))) : collected;
    const cursor = { lastSyncTimestamp: startedAt, ...planJellyfinCursor(collected, account.playCursor, startedAt) };
    assertUser();

    if (isDelta && played.length === 0) {
      await commitJellyfinCursor(uid, account, cursor);
      setStatus({ uid, busy: false, message: 'Déjà à jour' });
      return { success: true, connected: true, changed: 0 };
    }

    // Firestore est l'unique source de décision, comme pour Plex.
    const shows = await fetchAuthoritativeShowsForUser(uid);
    assertUser();
    useShowsStore.getState().setShows(shows);
    // L'identité du serveur et du compte : une réinstallation, où tout est « non vu », ne retire rien.
    const owner = sha256Hex(`${account.serverId}:${account.userId}`).slice(0, 8);
    const unplayedRaw = !isDelta && hasJellyfinOwnedProgress(shows, owner) ? await collectJellyfinUnplayed(read, account.userId, progress('Lecture des titres non vus')) : [];
    const [playedItems, unplayedItems] = [await attachJellyfinSeriesIds(read, account.userId, played), await attachJellyfinSeriesIds(read, account.userId, unplayedRaw)];
    assertUser();

    publish('Reconnaissance des titres…');
    const library = new Set(shows.map(show => `${show.mediaType === 'movie' ? 'movie' : 'tv'}:${Number(show.tmdbId)}`));
    const resolved = new Map<string, number | null>(), titles = new Map<string, JellyfinTitle>(), pending = new Map<string, JellyfinItem>();
    const inLibrary = (item: JellyfinItem) => item.ids.tmdbId !== null && library.has(`${item.mediaType}:${item.ids.tmdbId}`);
    for (const item of playedItems) {
      if (inLibrary(item)) resolved.set(identityOf(item), item.ids.tmdbId);
      else if (item.mediaType === 'movie' || (item.season !== null && item.episodes.length > 0)) pending.set(identityOf(item), item);
    }
    await runPlexTasksWithConcurrency([...pending], 4, async ([identity, item]) => {
      abort.signal.throwIfAborted();
      const title = await resolveTitle(item);
      resolved.set(identity, title?.tmdbId ?? null);
      if (title) titles.set(`${item.mediaType}:${title.tmdbId}`, title);
    });
    // Un « non vu » ne concerne que des titres déjà suivis : sans identifiant TMDB direct, il est résolu par la même voie.
    const unplayedPending = new Map(unplayedItems.filter(item => !resolved.has(identityOf(item)) && item.ids.tmdbId === null && (item.ids.imdbId || item.ids.tvdbId)).map(item => [identityOf(item), item]));
    await runPlexTasksWithConcurrency([...unplayedPending], 4, async ([identity, item]) => {
      abort.signal.throwIfAborted();
      resolved.set(identity, (await resolveTitle(item))?.tmdbId ?? null);
    });

    const plan = planJellyfinSync({
      shows, played: playedItems, unplayed: unplayedItems, owner, uid, now: Date.now(),
      tmdbIdOf: item => resolved.has(identityOf(item)) ? resolved.get(identityOf(item)) ?? null : item.ids.tmdbId,
      titleOf: (mediaType, tmdbId) => titles.get(`${mediaType}:${tmdbId}`) ?? null,
      newId: () => doc(collection(db, `users/${uid}/shows`)).id,
    });

    if (plan.changed.size > 0) {
      publish('Enregistrement…');
      const baseline = new Map(shows.map(show => [show.id, show]));
      const entries = [...plan.changed.values()];
      for (let index = 0; index < entries.length; index += WRITE_CHUNK) {
        const chunk = entries.slice(index, index + WRITE_CHUNK);
        assertUser();
        await runTransaction(db, async transaction => {
          const refs = chunk.map(show => ({ show, ref: doc(db, `users/${uid}/shows`, show.id) }));
          const snapshots = await Promise.all(refs.map(({ ref }) => transaction.get(ref)));
          await assertJellyfinAccount(transaction, uid, account);
          refs.forEach(({ show, ref }, position) => {
            const base = baseline.get(show.id) ?? null;
            // Supprimée dans SeenIt pendant la synchro : elle n'est pas recréée.
            if (base && !snapshots[position].exists()) return;
            const current = snapshots[position].exists() ? snapshots[position].data() as Partial<Show> : null;
            transaction.set(ref, cleanShowForFirestore(mergePlexProgressMutation(current, base, show), uid));
          });
        });
      }
      assertUser();
      await useShowsStore.getState().fetchShows();
      announcePlexSyncedItems(plan.synced, 'Jellyfin');
    }
    await commitJellyfinCursor(uid, account, cursor);

    const unresolved = [...pending].filter(([identity]) => resolved.get(identity) === null).map(([, item]) => item);
    appLogger.success('sync', `[Jellyfin] ${isDelta ? 'Synchro rapide' : 'Synchro complète'} : ${plan.movies} film(s) et ${plan.episodes} épisode(s) changés, ${plan.alreadyWatched} déjà vu(s), ${plan.dated} daté(s), ${plan.unwatched} dé-vu(s), ${unresolved.length} titre(s) non reconnu(s), ${plan.unnumbered.length} épisode(s) sans numéro.`);
    for (const item of unresolved.slice(0, UNRESOLVED_LOG_LIMIT)) appLogger.warn('sync', `[Jellyfin] Non reconnu : « ${item.title} » (aucun identifiant TMDB, IMDb ou TVDB vérifiable dans Jellyfin).`);
    const changed = plan.synced.length;
    const parts = [changed > 0 ? `${changed} ${changed > 1 ? 'visionnages mis à jour' : 'visionnage mis à jour'}` : 'Déjà à jour', unresolved.length > 0 ? `${unresolved.length} ${unresolved.length > 1 ? 'titres non reconnus' : 'titre non reconnu'}` : ''];
    setStatus({ uid, busy: false, message: parts.filter(Boolean).join(' · ') });
    return { success: true, connected: true, changed };
  } catch (error) {
    const switched = auth.currentUser?.uid !== uid;
    const message = error instanceof JellyfinError || error instanceof JellyfinDisconnectedError ? error.message
      : `Synchro Jellyfin impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}`;
    appLogger.warn('sync', `[Jellyfin] ${message}`);
    setStatus(switched || error instanceof JellyfinDisconnectedError ? null : { uid, busy: false, message, error: true });
    if (!silent && !switched) useToastStore.getState().showToast(message, 'error');
    return { success: false, connected: true, changed: 0, error: message };
  } finally {
    stopWatchingUser();
  }
}

/** SEENIT-JELLYFIN-002 : une seule synchro Jellyfin par compte, et jamais en même temps qu'une synchro Plex. */
export function performJellyfinSync(options: { delta?: boolean; silent?: boolean } = {}): Promise<JellyfinSyncResult> {
  const { delta = true, silent = false } = options;
  const uid = auth.currentUser?.uid;
  if (!uid) return Promise.resolve({ success: false, connected: false, changed: 0, error: 'Utilisateur non connecté' });
  const running = active.get(uid);
  if (running) return running;
  const promise = withLibraryImportLock(uid, () => runJellyfinSync(uid, delta, silent)).finally(() => active.delete(uid));
  active.set(uid, promise);
  return promise;
}
