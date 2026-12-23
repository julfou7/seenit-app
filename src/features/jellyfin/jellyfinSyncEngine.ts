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
import { writeAutoSyncRun } from '../../lib/autoSyncThrottle';
import { PLEX_AUTO_SYNC_INTERVAL_MS } from '../plex/plexAutoSync';
import { writeJellyfinFailure } from './jellyfinAutoSync';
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
const PAUSE_POLL_MS = 250;
const UNRESOLVED_LOG_LIMIT = 20;
/** Comme un serveur Plex éteint : la synchro est reportée, ce n'est pas une erreur. */
const isUnreachable = (error: unknown) => error instanceof JellyfinError && (error.code === 'unreachable' || error.code === 'starting');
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

const setStatus = (status: JellyfinSyncStatus | null) => useJellyfinSyncStatus.setState({ status });

async function runJellyfinSync(uid: string, delta: boolean, automatic: boolean): Promise<JellyfinSyncResult> {
  const publish = (message: string, percent?: number) => setStatus({ uid, busy: true, message, percent });
  const assertUser = () => { if (auth.currentUser?.uid !== uid) throw new Error('Compte SeenIt modifié pendant la synchronisation'); };
  const abort = new AbortController();
  // Pause demandée depuis l'accueil : entre deux requêtes ou deux écritures, jamais au milieu.
  const waitForResume = async () => {
    while (useJellyfinSyncStatus.getState().pausedUid === uid) {
      abort.signal.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, PAUSE_POLL_MS));
    }
    assertUser();
  };
  const stopWatchingUser = auth.onAuthStateChanged(user => { if (user?.uid !== uid) abort.abort(new Error('Compte SeenIt modifié pendant la synchronisation')); });
  setStatus(null);
  let linked = false;
  const succeed = (message: string, serverName: string) => {
    writeJellyfinFailure(uid, null);
    setStatus({ uid, busy: false, message });
    useToastStore.getState().showToast(`Synchronisation Jellyfin terminée • ${serverName}`, 'success', undefined, undefined, 7000);
  };
  try {
    assertUser();
    if (automatic) writeAutoSyncRun(uid, 'jellyfin');
    const account = await loadJellyfinAccount(uid);
    if (!account) return { success: false, connected: false, changed: 0, error: 'Aucun compte Jellyfin associé' };
    linked = true;
    // Déjà synchronisé il y a moins de 6 h, ici ou sur un autre appareil.
    if (automatic && account.lastSyncTimestamp && Date.now() - account.lastSyncTimestamp < PLEX_AUTO_SYNC_INTERVAL_MS) {
      writeJellyfinFailure(uid, null);
      return { success: true, connected: true, changed: 0 };
    }
    publish(delta ? 'Lecture des visionnages récents…' : 'Lecture de ta bibliothèque Jellyfin…');
    const session = await openJellyfinSession(uid, account);
    const read: JellyfinRead = async (path, query) => { await waitForResume(); return readJellyfin(session, path, query, abort.signal); };
    const startedAt = Date.now();
    // Sans synchro complète réussie, il n'y a pas de point de départ : tout est lu.
    const isDelta = delta && account.playCursor !== null;
    const since = isDelta ? (account.playCursor as number) - JELLYFIN_DELTA_OVERLAP_MS : null;
    // Avancement de la seule synchro complète : une rapide n'a pas de total connu, donc pas de pourcentage.
    const share = (from: number, to: number, done: number, total: number) => isDelta || total <= 0 ? undefined : Math.round(from + (to - from) * Math.min(1, done / total));
    const progress = (label: string, from: number, to: number) => (done: number, total: number) => publish(`${label} (${done.toLocaleString('fr-FR')}/${total.toLocaleString('fr-FR')})`, share(from, to, done, total));
    const collected = await collectJellyfinPlayed(read, account.userId, since, progress('Lecture des titres vus', 0, 50));
    const known = new Set(account.recentPlays);
    const played = isDelta ? collected.filter(item => !known.has(jellyfinPlayKey(item))) : collected;
    const cursor = { lastSyncTimestamp: startedAt, ...planJellyfinCursor(collected, account.playCursor, startedAt) };
    assertUser();

    if (isDelta && played.length === 0) {
      await commitJellyfinCursor(uid, account, cursor);
      succeed('Déjà à jour', account.serverName);
      return { success: true, connected: true, changed: 0 };
    }

    // Firestore est l'unique source de décision, comme pour Plex.
    const shows = await fetchAuthoritativeShowsForUser(uid);
    assertUser();
    useShowsStore.getState().setShows(shows);
    // L'identité du serveur et du compte : une réinstallation, où tout est « non vu », ne retire rien.
    const owner = sha256Hex(`${account.serverId}:${account.userId}`).slice(0, 8);
    const unplayedRaw = !isDelta && hasJellyfinOwnedProgress(shows, owner) ? await collectJellyfinUnplayed(read, account.userId, progress('Lecture des titres non vus', 50, 65)) : [];
    const [playedItems, unplayedItems] = [await attachJellyfinSeriesIds(read, account.userId, played), await attachJellyfinSeriesIds(read, account.userId, unplayedRaw)];
    assertUser();

    publish('Reconnaissance des titres…', isDelta ? undefined : 65);
    const library = new Set(shows.map(show => `${show.mediaType === 'movie' ? 'movie' : 'tv'}:${Number(show.tmdbId)}`));
    const resolved = new Map<string, number | null>(), titles = new Map<string, JellyfinTitle>(), pending = new Map<string, JellyfinItem>();
    const inLibrary = (item: JellyfinItem) => item.ids.tmdbId !== null && library.has(`${item.mediaType}:${item.ids.tmdbId}`);
    for (const item of playedItems) {
      if (inLibrary(item)) resolved.set(identityOf(item), item.ids.tmdbId);
      else if (item.mediaType === 'movie' || (item.season !== null && item.episodes.length > 0)) pending.set(identityOf(item), item);
    }
    let recognized = 0;
    await runPlexTasksWithConcurrency([...pending], 4, async ([identity, item]) => {
      abort.signal.throwIfAborted();
      await waitForResume();
      const title = await resolveTitle(item);
      resolved.set(identity, title?.tmdbId ?? null);
      if (title) titles.set(`${item.mediaType}:${title.tmdbId}`, title);
      progress('Reconnaissance des titres', 65, 90)(recognized += 1, pending.size);
    });
    // Un « non vu » ne concerne que des titres déjà suivis : sans identifiant TMDB direct, il est résolu par la même voie.
    const unplayedPending = new Map(unplayedItems.filter(item => !resolved.has(identityOf(item)) && item.ids.tmdbId === null && (item.ids.imdbId || item.ids.tvdbId)).map(item => [identityOf(item), item]));
    await runPlexTasksWithConcurrency([...unplayedPending], 4, async ([identity, item]) => {
      abort.signal.throwIfAborted();
      await waitForResume();
      resolved.set(identity, (await resolveTitle(item))?.tmdbId ?? null);
    });

    const plan = planJellyfinSync({
      shows, played: playedItems, unplayed: unplayedItems, owner, uid, now: Date.now(),
      tmdbIdOf: item => resolved.has(identityOf(item)) ? resolved.get(identityOf(item)) ?? null : item.ids.tmdbId,
      titleOf: (mediaType, tmdbId) => titles.get(`${mediaType}:${tmdbId}`) ?? null,
      newId: () => doc(collection(db, `users/${uid}/shows`)).id,
    });

    if (plan.changed.size > 0) {
      publish('Enregistrement…', isDelta ? undefined : 95);
      const baseline = new Map(shows.map(show => [show.id, show]));
      const entries = [...plan.changed.values()];
      for (let index = 0; index < entries.length; index += WRITE_CHUNK) {
        const chunk = entries.slice(index, index + WRITE_CHUNK);
        await waitForResume();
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
    succeed(parts.filter(Boolean).join(' · '), account.serverName);
    return { success: true, connected: true, changed };
  } catch (error) {
    const switched = auth.currentUser?.uid !== uid;
    const message = error instanceof JellyfinError || error instanceof JellyfinDisconnectedError ? error.message
      : `Synchro Jellyfin impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}`;
    appLogger.warn('sync', `[Jellyfin] ${message}`);
    const reported = linked && !switched && !(error instanceof JellyfinDisconnectedError);
    if (reported) writeJellyfinFailure(uid, { message, unreachable: isUnreachable(error) });
    setStatus(reported ? { uid, busy: false, message, error: true } : null);
    // Même règle que Plex : une synchro automatique ne signale pas un serveur éteint, seulement une vraie erreur.
    if (!switched && (!automatic || (linked && !isUnreachable(error)))) useToastStore.getState().showToast(message, 'error');
    return { success: false, connected: true, changed: 0, error: message };
  } finally {
    stopWatchingUser();
    if (useJellyfinSyncStatus.getState().pausedUid === uid) useJellyfinSyncStatus.setState({ pausedUid: null });
  }
}

/** SEENIT-JELLYFIN-002 : une seule synchro Jellyfin par compte, et jamais en même temps qu'une synchro Plex. */
export function performJellyfinSync(options: { delta?: boolean; automatic?: boolean } = {}): Promise<JellyfinSyncResult> {
  const { delta = true, automatic = false } = options;
  const uid = auth.currentUser?.uid;
  if (!uid) return Promise.resolve({ success: false, connected: false, changed: 0, error: 'Utilisateur non connecté' });
  const running = active.get(uid);
  if (running) return running;
  // Effacé aussitôt par `runJellyfinSync` quand la voie est libre : il ne reste affiché que pendant l'attente.
  setStatus({ uid, busy: true, message: 'En attente de la fin de la synchro Plex…' });
  const promise = withLibraryImportLock(uid, () => runJellyfinSync(uid, delta, automatic)).finally(() => active.delete(uid));
  active.set(uid, promise);
  return promise;
}
