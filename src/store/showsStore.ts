import { create } from 'zustand';
import { db, auth } from '../lib/firebase';
import { collection, query, getDocs, getDocsFromCache, getDocsFromServer, doc, writeBatch, onSnapshot, type QuerySnapshot } from 'firebase/firestore';
import { type Show } from '../types';
import { handleFirestoreError, OperationType } from '../lib/firebaseErrors';
import { useSyncStore } from './syncStore';
import { appLogger } from './logStore';
import { getNextEpisodeNumber, checkIsUpToDate } from '../lib/utils';
import { createLibraryCacheWriter } from '../features/shows/libraryCacheWriter';
import { coerceProviderAirStatus } from '../features/shows/mediaTrackingState';
import { createListenerReadMeter, meterOneShotRead } from '../lib/firestoreReadMeter';
import { invalidateServerConfirmedLibrary, recordAppliedLibrarySnapshot } from '../features/shows/serverConfirmedLibrary';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import {
  buildLibraryStateSignature,
  purgeLegacyUnscopedUserData,
  readUserScopedJson,
  writeUserScopedJson
} from '../lib/userIsolation';
import { showDocumentData } from '../features/shows/showDocument';

interface ShowsState {
  shows: Show[];
  loading: boolean;
  initialized: boolean;
  setShows: (shows: Show[]) => void;
  setLoading: (loading: boolean) => void;
  setInitialized: (initialized: boolean) => void;
  updateShowOptimistic: (id: string, updates: Partial<Show>) => void;
  removeShowOptimistic: (id: string) => void;
  addShowOptimistic: (show: Show) => void;
  fetchShows: () => Promise<void>;
  uploadAllToCloud: () => Promise<{ success: boolean; count: number; error?: string }>;
}

const SHOWS_CACHE_FIELD = 'shows_v2';
const REALTIME_SNAPSHOT_COALESCE_MS = 750;
const REALTIME_IDLE_TIMEOUT_MS = 1200;
const showSignatureCache = new WeakMap<object, string>();

const loadUserCache = (uid: string): Show[] => {
  const cached = readUserScopedJson<Show[]>(uid, SHOWS_CACHE_FIELD, []);
  return Array.isArray(cached) ? cached : [];
};

const libraryCache = createLibraryCacheWriter<Show[]>({
  currentUid: () => auth.currentUser?.uid,
  write: (uid, shows) => { writeUserScopedJson(uid, SHOWS_CACHE_FIELD, shows); },
});
const saveToLocalStorage = (uid: string | null | undefined, shows: Show[]) => libraryCache.save(uid, shows);
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', libraryCache.flush);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') libraryCache.flush(); });
}
if (Capacitor.isNativePlatform()) {
  void App.addListener('appStateChange', state => { if (!state.isActive) libraryCache.flush(); }).catch(() => { /* Les signaux Web restent disponibles. */ });
}

const getShowReferenceKey = (show: Show): string => {
  const tmdbId = Number(show.tmdbId);
  if (tmdbId && !isNaN(tmdbId)) {
    return `${show.mediaType || 'tv'}_${tmdbId}`;
  }
  return `${show.mediaType || 'tv'}_doc_${show.id || 'unknown'}`;
};

const getShowStateSignature = (show: Show): string => {
  const objectRef = show as unknown as object;
  const cached = showSignatureCache.get(objectRef);
  if (cached) return cached;
  const signature = buildLibraryStateSignature([show as unknown as Record<string, unknown>]);
  showSignatureCache.set(objectRef, signature);
  return signature;
};

function preserveUnchangedShowReferences(currentShows: Show[], nextShows: Show[]): Show[] {
  if (currentShows.length === 0 || nextShows.length === 0) return nextShows;
  const currentByKey = new Map(currentShows.map(show => [getShowReferenceKey(show), show]));

  return nextShows.map(nextShow => {
    const currentShow = currentByKey.get(getShowReferenceKey(nextShow));
    if (!currentShow) return nextShow;
    return getShowStateSignature(currentShow) === getShowStateSignature(nextShow)
      ? currentShow
      : nextShow;
  });
}

function applyMergedShowsState(userId: string, mergedShows: Show[]): boolean {
  if (auth.currentUser?.uid !== userId) return false;

  const currentState = useShowsStore.getState();
  const stableShows = preserveUnchangedShowReferences(currentState.shows, mergedShows);
  const isSameLibrary = stableShows.length === currentState.shows.length
    && stableShows.every((show, index) => show === currentState.shows[index]);

  if (isSameLibrary) {
    if (currentState.loading || !currentState.initialized) {
      useShowsStore.setState({ loading: false, initialized: true });
    }
    return false;
  }

  saveToLocalStorage(userId, stableShows);
  useShowsStore.setState({ shows: stableShows, loading: false, initialized: true });
  return true;
}

function scheduleWhenIdle(callback: () => void): () => void {
  const idleWindow = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof idleWindow.requestIdleCallback === 'function') {
    const handle = idleWindow.requestIdleCallback(callback, { timeout: REALTIME_IDLE_TIMEOUT_MS });
    return () => {
      if (typeof idleWindow.cancelIdleCallback === 'function') {
        idleWindow.cancelIdleCallback(handle);
      }
    };
  }

  const handle = window.setTimeout(callback, 16);
  return () => window.clearTimeout(handle);
}

/**
 * Envoie une liste de séries vers Firestore par lots (batches de 250 docs)
 */
export async function uploadShowsToFirestore(userId: string, shows: Show[]): Promise<{ success: boolean; count: number; error?: string }> {
  if (!shows || shows.length === 0) return { success: true, count: 0 };
  try {
    appLogger.info('sync', `[showsStore] Sauvegarde Cloud Firestore : envoi de ${shows.length} série(s)...`);
    const BATCH_SIZE = 250;
    let totalUploaded = 0;

    for (let i = 0; i < shows.length; i += BATCH_SIZE) {
      const chunk = shows.slice(i, i + BATCH_SIZE);
      const batch = writeBatch(db);

      for (const show of chunk) {
        const showId = show.id || `${show.mediaType || 'tv'}_${show.tmdbId}`;
        const docRef = doc(db, 'users', userId, 'shows', String(showId));
        
        // Nettoyer les propriétés undefined pour Firestore ; jamais de statut TMDB dans `status` (SEENIT-DATA-009)
        const cleanData: Record<string, unknown> = {};
        Object.entries(showDocumentData(coerceProviderAirStatus(show))).forEach(([k, v]) => {
          if (v !== undefined) {
            cleanData[k] = v;
          }
        });
        cleanData.userId = userId;
        cleanData.updatedAt = cleanData.updatedAt || Date.now();

        batch.set(docRef, cleanData, { merge: true });
      }

      await batch.commit();
      totalUploaded += chunk.length;
    }

    appLogger.success('sync', `[showsStore] ✅ ${totalUploaded} série(s) synchronisée(s) vers le Cloud Firestore avec succès !`);
    return { success: true, count: totalUploaded };
  } catch (err: unknown) {
    const errMsg = (err instanceof Error && err.message) || String(err);
    appLogger.error('sync', `[showsStore] ❌ Erreur sauvegarde Cloud Firestore: ${errMsg}`, err);
    return { success: false, count: 0, error: errMsg };
  }
}

/**
 * Fusionne et déduplique intelligemment les séries (en combinant seenEpisodes et records)
 */
function deduplicateAndMergeShows(rawShows: Show[], currentLocalShows: Show[] = []): { mergedShows: Show[]; duplicateDocIds: string[] } {
  const deduplicatedMap = new Map<string, Show>();
  const duplicateDocIds: string[] = [];

  // Fonction utilitaire pour conserver la version la plus récente (règle le bug du "non vu")
  const mergeBasedOnTime = (older: Show, newer: Show): Show => {
    return {
      ...newer,
      // On prend strictement les données du plus récent (qui peut avoir des suppressions d'épisodes)
      seenEpisodes: newer.seenEpisodes,
      episodeRecords: newer.episodeRecords,
      lastWatchedAt: Math.max(newer.lastWatchedAt || 0, older.lastWatchedAt || 0),
      updatedAt: newer.updatedAt || Date.now()
    };
  };

  // 1. D'abord charger tous les rawShows depuis Firestore
  for (const show of rawShows) {
    const tmdbIdNum = Number(show.tmdbId);
    const mType = show.mediaType || 'tv';
    
    if (!tmdbIdNum || isNaN(tmdbIdNum)) {
      deduplicatedMap.set(`${mType}_${show.id || Math.random()}`, show);
      continue;
    }

    const key = `${mType}_${tmdbIdNum}`;
    const existing = deduplicatedMap.get(key);

    if (!existing) {
      deduplicatedMap.set(key, { ...show });
    } else {
      const isExistingNewer = (existing.updatedAt || 0) > (show.updatedAt || 0);
      const olderId = isExistingNewer ? show.id : existing.id;
      if (olderId && show.id !== existing.id) {
        duplicateDocIds.push(olderId);
      }
      deduplicatedMap.set(key, isExistingNewer ? mergeBasedOnTime(show, existing) : mergeBasedOnTime(existing, show));
    }
  }

  // 2. Fusionner avec les séries locales actuelles (seulement si le local est strictement plus récent, ex: hors ligne)
  for (const localShow of currentLocalShows) {
    const tmdbIdNum = Number(localShow.tmdbId);
    const mType = localShow.mediaType || 'tv';
    if (!tmdbIdNum || isNaN(tmdbIdNum) || tmdbIdNum === 114108) continue; // Purge Cinderella 1899

    const key = `${mType}_${tmdbIdNum}`;
    const remoteShow = deduplicatedMap.get(key);

    if (remoteShow) {
      const isLocalNewer = (localShow.updatedAt || 0) > (remoteShow.updatedAt || 0);
      if (isLocalNewer) {
        deduplicatedMap.set(key, mergeBasedOnTime(remoteShow, localShow));
      }
    } else if (rawShows.length === 0) {
      // Si Firestore est complètement vide au premier démarrage, on préserve l'élément local
      deduplicatedMap.set(key, { ...localShow });
    } else {
      // Si Firestore contient déjà des données mais que cet élément n'y est pas,
      // on ne le conserve que s'il s'agit d'un ajout local très récent (< 10 min) pour éviter de ressusciter un élément supprimé ailleurs
      const isVeryRecentLocal = localShow.createdAt && (Date.now() - localShow.createdAt < 10 * 60 * 1000);
      if (isVeryRecentLocal) {
        deduplicatedMap.set(key, { ...localShow });
      }
    }
  }

  // 3. Vérifier que nextEpisodeToWatch ne pointe pas vers un épisode DÉJÀ VU
  const finalShows: Show[] = [];
  for (const show of deduplicatedMap.values()) {
    const seen = show.seenEpisodes || [];
    let nextEp = show.nextEpisodeToWatch;

    if (nextEp && seen.includes(`${nextEp.season_number}x${nextEp.episode_number}`)) {
      if (show.seasonsCache && Array.isArray(show.seasonsCache) && show.seasonsCache.length > 0) {
        const foundNext = getNextEpisodeNumber(show.seasonsCache, seen);
        if (foundNext) {
          nextEp = {
            ...nextEp,
            season_number: foundNext.season,
            episode_number: foundNext.episode,
            air_date: foundNext.episodeData?.air_date || null,
            name: foundNext.episodeData?.name || null,
            still_path: foundNext.episodeData?.still_path || null
          };
        } else {
          nextEp = null;
        }
      } else {
        const total = show.totalAiredEpisodes || show.totalEpisodes || 0;
        if (total > 0 && seen.length >= total) {
          nextEp = null;
        } else if (checkIsUpToDate(show)) {
          nextEp = null;
        } else {
          let maxS = 1;
          let maxE = 0;
          seen.forEach(epKey => {
            const [s, e] = epKey.split('x').map(Number);
            if (!isNaN(s) && !isNaN(e)) {
              if (s > maxS || (s === maxS && e > maxE)) {
                maxS = s;
                maxE = e;
              }
            }
          });
          nextEp = {
            ...nextEp,
            season_number: maxS,
            episode_number: maxE + 1
          };
        }
      }
    }

    finalShows.push(coerceProviderAirStatus({
      ...show,
      nextEpisodeToWatch: nextEp
    }));
  }

  return { mergedShows: finalShows, duplicateDocIds };
}

/**
 * Lecture stricte utilisée par les traitements qui modifient les données.
 * Aucun cache WebView/PWA ni store Zustand ne peut influencer le résultat.
 */
export async function fetchAuthoritativeShowsForUser(userId: string): Promise<Show[]> {
  const showsRef = collection(db, 'users', userId, 'shows');
  const snapshot = await getDocsFromServer(query(showsRef));
  meterOneShotRead(userId, 'shows:authoritative', snapshot);
  const remoteShows: Show[] = [];
  snapshot.forEach((docSnap) => {
    remoteShows.push({ ...docSnap.data(), id: String(docSnap.id) } as Show);
  });
  return deduplicateAndMergeShows(remoteShows).mergedShows;
}

let unsubscribeRealtimeListener: (() => void) | null = null;

export function setupRealtimeShowsListener(userId: string) {
  if (unsubscribeRealtimeListener) {
    unsubscribeRealtimeListener();
    unsubscribeRealtimeListener = null;
  }
  try {
    const showsRef = collection(db, 'users', userId, 'shows');
    invalidateServerConfirmedLibrary();
    let latestSnapshot: QuerySnapshot | null = null;
    let coalesceHandle: number | null = null;
    let cancelIdleWork: (() => void) | null = null;
    let hasAppliedInitialSnapshot = false;
    let lastAppliedShows: Show[] | null = null;

    const cancelScheduledWork = () => {
      if (coalesceHandle !== null) {
        window.clearTimeout(coalesceHandle);
        coalesceHandle = null;
      }
      if (cancelIdleWork) {
        cancelIdleWork();
        cancelIdleWork = null;
      }
    };

    const applySnapshot = (snapshot: QuerySnapshot) => {
      if (auth.currentUser?.uid !== userId) return;
      const remoteShows: Show[] = [];
      snapshot.forEach((docSnap) => {
        remoteShows.push({ ...docSnap.data(), id: String(docSnap.id) } as Show);
      });
      const { mergedShows } = deduplicateAndMergeShows(remoteShows);
      // #843 : seule une bibliothèque issue du serveur peut fonder une décision autoritative (raccourci delta Plex).
      recordAppliedLibrarySnapshot(userId, mergedShows, snapshot.metadata);
      lastAppliedShows = mergedShows;
      applyMergedShowsState(userId, mergedShows);
    };

    const meterReads = createListenerReadMeter(userId, 'shows:listener');
    const scheduleSnapshot = (snapshot: QuerySnapshot) => {
      meterReads(snapshot);
      // Instantané de métadonnées seules (cache → serveur, écriture confirmée) : aucun document n'a changé depuis
      // l'instantané appliqué, donc pas de nouvelle fusion de la bibliothèque, seulement sa confirmation serveur.
      const nothingPending = coalesceHandle === null && cancelIdleWork === null;
      if (lastAppliedShows && nothingPending && snapshot.docChanges().length === 0) {
        latestSnapshot = snapshot;
        recordAppliedLibrarySnapshot(userId, lastAppliedShows, snapshot.metadata);
        return;
      }
      latestSnapshot = snapshot;
      // Tant que cet instantané plus récent n'est pas appliqué, la copie confirmée précédente peut être périmée.
      invalidateServerConfirmedLibrary();

      if (!hasAppliedInitialSnapshot) {
        hasAppliedInitialSnapshot = true;
        applySnapshot(snapshot);
        return;
      }

      cancelScheduledWork();
      coalesceHandle = window.setTimeout(() => {
        coalesceHandle = null;
        const snapshotToApply = latestSnapshot;
        cancelIdleWork = scheduleWhenIdle(() => {
          cancelIdleWork = null;
          if (snapshotToApply) {
            applySnapshot(snapshotToApply);
          }
        });
      }, REALTIME_SNAPSHOT_COALESCE_MS);
    };

    // includeMetadataChanges : le passage du cache local au serveur est signalé même sans document modifié.
    const firestoreUnsubscribe = onSnapshot(showsRef, { includeMetadataChanges: true }, scheduleSnapshot, (err) => {
      invalidateServerConfirmedLibrary();
      appLogger.warn('sync', '[showsStore] Realtime listener interrompu', err);
    });

    unsubscribeRealtimeListener = () => {
      invalidateServerConfirmedLibrary();
      firestoreUnsubscribe();
      cancelScheduledWork();
      latestSnapshot = null;
    };
  } catch (err) {
    appLogger.warn('sync', '[showsStore] Realtime listener impossible à initialiser', err);
  }
}

export const useShowsStore = create<ShowsState>((set, get) => ({
  shows: [],
  loading: true,
  initialized: false,
  setShows: (shows) => {
    set(state => {
      const stableShows = preserveUnchangedShowReferences(state.shows, shows);
      const isSameLibrary = stableShows.length === state.shows.length
        && stableShows.every((show, index) => show === state.shows[index]);
      if (isSameLibrary) return state;
      saveToLocalStorage(auth.currentUser?.uid, stableShows);
      return { shows: stableShows };
    });
  },
  setLoading: (loading) => set({ loading }),
  setInitialized: (initialized) => set({ initialized }),
  
  updateShowOptimistic: (id, updates) => {
    set(state => {
      const updatedShows = state.shows.map(show => 
        show.id === id ? { ...show, ...updates } : show
      );
      saveToLocalStorage(auth.currentUser?.uid, updatedShows);
      return { shows: updatedShows };
    });
  },
  
  removeShowOptimistic: (id) => {
    set(state => {
      const updatedShows = state.shows.filter(show => show.id !== id);
      saveToLocalStorage(auth.currentUser?.uid, updatedShows);
      return { shows: updatedShows };
    });
  },
  
  addShowOptimistic: (show) => {
    set(state => {
      const existingIdx = state.shows.findIndex(s => s.id === show.id || (s.tmdbId && show.tmdbId && s.tmdbId === show.tmdbId && s.mediaType === show.mediaType));
      let updatedShows: Show[];
      if (existingIdx >= 0) {
        updatedShows = state.shows.map((s, idx) => idx === existingIdx ? { ...s, ...show } : s);
      } else {
        updatedShows = [...state.shows, show];
      }
      saveToLocalStorage(auth.currentUser?.uid, updatedShows);
      return { shows: updatedShows };
    });
  },
  
  fetchShows: async () => {
    const user = auth.currentUser;
    if (!user) {
      appLogger.warn('auth', '[showsStore] fetchShows ignoré car aucun utilisateur n\'est connecté');
      return;
    }
    
    appLogger.info('sync', `[showsStore] Début de fetchShows pour l'utilisateur UID: ${user.uid}`);
    
    if (!get().initialized && get().shows.length === 0) {
      set({ loading: true });
    }
    
    try {
      const showsRef = collection(db, 'users', user.uid, 'shows');
      const q = query(showsRef);

      // 1. Tenter de lire depuis le cache local Firestore pour un affichage instantané
      try {
        const cachedSnapshot = await getDocsFromCache(q);
        if (!cachedSnapshot.empty) {
          const cachedShows: Show[] = [];
          cachedSnapshot.forEach((doc) => {
            cachedShows.push({ ...doc.data(), id: String(doc.id) } as Show);
          });
          if (auth.currentUser?.uid === user.uid) {
            const { mergedShows } = deduplicateAndMergeShows(cachedShows, get().shows);
            applyMergedShowsState(user.uid, mergedShows);
          }
        }
      } catch {
        // Cache optionnel
      }

      // 2. Fetch depuis le réseau (FORCÉ DEPUIS LE SERVEUR pour casser le cache PWA)
      let snapshot;
      try {
        snapshot = await getDocsFromServer(q);
      } catch (e: any) {
        snapshot = await getDocs(q);
      }
      meterOneShotRead(user.uid, 'shows:fetchShows', snapshot);
      
      const rawLoadedShows: Show[] = [];
      snapshot.forEach((doc) => {
        rawLoadedShows.push({ ...doc.data(), id: String(doc.id) } as Show);
      });

      if (auth.currentUser?.uid !== user.uid) return;

      // Le serveur gagne toujours après le rendu rapide depuis le cache. Un cache
      // local ne doit jamais ressusciter ni téléverser un média absent du Cloud.
      const { mergedShows, duplicateDocIds } = deduplicateAndMergeShows(rawLoadedShows);
      const signature = buildLibraryStateSignature(mergedShows as Array<Record<string, any>>);

      if (rawLoadedShows.length !== mergedShows.length) {
        appLogger.info('sync', `[showsStore] ${rawLoadedShows.length} documents Firestore reçus -> ${mergedShows.length} médias uniques en mémoire (${rawLoadedShows.length - mergedShows.length} doublons dédupliqués, empreinte ${signature}).`);
      } else {
        appLogger.info('sync', `[showsStore] Chargement terminé : ${mergedShows.length} médias parfaitement synchronisés (empreinte ${signature}).`);
      }

      // Nettoyage en arrière-plan des doublons obsolètes dans Firestore
      if (duplicateDocIds.length > 0) {
        appLogger.info('sync', `[showsStore] Nettoyage en arrière-plan de ${duplicateDocIds.length} document(s) doublon(s) dans Firestore...`);
        try {
          const delBatch = writeBatch(db);
          for (const dupId of duplicateDocIds) {
            delBatch.delete(doc(db, 'users', user.uid, 'shows', dupId));
          }
          await delBatch.commit();
        } catch (delErr) {
          console.warn('[showsStore] Non-critical error cleaning duplicates:', delErr);
        }
      }

      if (auth.currentUser?.uid !== user.uid) return;
      applyMergedShowsState(user.uid, mergedShows);
    } catch (err: any) {
      if (auth.currentUser?.uid !== user.uid) return;
      const errStr = err?.message || String(err);
      appLogger.error('sync', `[showsStore] Erreur fatale lors de fetchShows : ${errStr}`, err);
      
      const isQuotaError = 
        err?.code === 'resource-exhausted' || 
        errStr.toLowerCase().includes('quota exceeded') || 
        errStr.toLowerCase().includes('quota-exceeded') ||
        errStr.toLowerCase().includes('resource-exhausted') ||
        errStr.toLowerCase().includes('resource_exhausted');

      if (isQuotaError) {
        appLogger.warn('sync', '[showsStore] Firestore quota exhausted on fetch.');
        useSyncStore.getState().setQuotaExceeded(true);
      } else {
        handleFirestoreError(err, OperationType.GET, `users/${user.uid}/shows`);
      }
      set({ loading: false });
    }
  },

  uploadAllToCloud: async () => {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, count: 0, error: 'Utilisateur non connecté' };
    }
    const currentShows = get().shows;
    if (currentShows.length === 0) {
      return { success: true, count: 0 };
    }
    return await uploadShowsToFirestore(user.uid, currentShows);
  }
}));

auth.onAuthStateChanged(user => {
  libraryCache.cancel();
  purgeLegacyUnscopedUserData(user?.uid);
  if (unsubscribeRealtimeListener) {
    unsubscribeRealtimeListener();
    unsubscribeRealtimeListener = null;
  }
  useShowsStore.setState({ shows: [], loading: Boolean(user), initialized: false });

  if (user) {
    localStorage.removeItem('explicit_logout');
    const scopedCache = loadUserCache(user.uid);
    if (scopedCache.length > 0) {
      useShowsStore.setState({ shows: scopedCache, loading: false, initialized: true });
    }
    localStorage.setItem('last_active_uid', user.uid);
    // Le listener temps réel fournit déjà le snapshot initial puis tous les deltas.
    // Un fetch serveur parallèle doublerait les lectures de toute la bibliothèque au login.
    setupRealtimeShowsListener(user.uid);
  } else {
    const explicitLogout = localStorage.getItem('explicit_logout') === 'true';
    if (explicitLogout) {
      localStorage.removeItem('last_active_uid');
      localStorage.removeItem('explicit_logout');
    }
    useShowsStore.getState().setLoading(false);
  }
});
