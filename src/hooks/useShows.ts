import { useCallback, useEffect } from "react";
import { db, auth } from '../lib/firebase';
import { collection, query, doc, setDoc, updateDoc, deleteDoc, getDocs, where } from 'firebase/firestore';
import { type Show } from '../types';
import { useShowsStore } from '../store/showsStore';
import { handleFirestoreError, OperationType } from '../lib/firebaseErrors';
import { useSyncStore } from '../store/syncStore';
import {
  normalizeTrackedMediaState,
  shouldNormalizeInitialTrackingState,
} from '../features/shows/mediaTrackingState';
import { showDocumentData } from '../features/shows/showDocument';

const LEGACY_NORMALIZATION_BATCH_SIZE = 20;
const scheduledLegacyNormalizations = new Set<string>();

// Une même version de la bibliothèque n'est scannée qu'une fois, quel que soit le nombre de
// composants abonnés (cartes À venir, Historique, Explorer…) : le scan était refait par instance.
const scannedLibraries = new WeakSet<Show[]>();

function isQuotaError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return code === 'resource-exhausted' || ['quota exceeded', 'quota-exceeded', 'resource-exhausted', 'resource_exhausted'].some(marker => message.includes(marker));
}

function useLegacyShowNormalization(shows: Show[], loading: boolean) {
  const updateShowOptimistic = useShowsStore(state => state.updateShowOptimistic);
  const fetchShows = useShowsStore(state => state.fetchShows);

  useEffect(() => {
    const user = auth.currentUser;
    if (!user || loading || scannedLibraries.has(shows)) return;
    scannedLibraries.add(shows);

    const candidates = shows
      .filter(show => Boolean(show.id) && shouldNormalizeInitialTrackingState(show))
      .filter(show => !scheduledLegacyNormalizations.has(`${user.uid}:${show.id}`))
      .slice(0, LEGACY_NORMALIZATION_BATCH_SIZE);

    if (candidates.length === 0) return;

    for (const show of candidates) {
      const key = `${user.uid}:${show.id}`;
      scheduledLegacyNormalizations.add(key);
      const updatedAt = Date.now();
      updateShowOptimistic(show.id, { status: 'plan_to_watch', updatedAt });

      const docRef = doc(db, 'users', user.uid, 'shows', show.id);
      void updateDoc(docRef, { status: 'plan_to_watch', updatedAt }).catch((err: unknown) => {
        fetchShows();
        if (isQuotaError(err)) useSyncStore.getState().setQuotaExceeded(true);
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}/shows/${show.id}`);
      });
    }
  }, [shows, loading, updateShowOptimistic, fetchShows]);
}

/**
 * Actions sur la bibliothèque, sans abonnement à son contenu : un composant qui ne fait qu'écrire
 * (toast Annuler, cartes, App) ne se re-rend plus à chaque changement d'une autre fiche.
 */
export function useShowActions() {
  const addShowOptimistic = useShowsStore(state => state.addShowOptimistic);
  const updateShowOptimistic = useShowsStore(state => state.updateShowOptimistic);
  const removeShowOptimistic = useShowsStore(state => state.removeShowOptimistic);
  const fetchShows = useShowsStore(state => state.fetchShows);

  const addShow = useCallback(async (showData: Omit<Show, 'id' | 'userId'>) => {
    if (!auth.currentUser) throw new Error("Not authenticated");
    
    // Vérifier si un document avec le même tmdbId et mediaType existe déjà
    const currentShows = useShowsStore.getState().shows;
    const existingShow = currentShows.find(s => 
      s.tmdbId && showData.tmdbId && 
      Number(s.tmdbId) === Number(showData.tmdbId) && 
      (s.mediaType || 'tv') === (showData.mediaType || 'tv')
    );

    if (existingShow && existingShow.id) {
      // Mettre à jour le document existant plutôt que créer un doublon.
      // La progression déjà connue participe à la décision d'état canonique.
      const normalized = normalizeTrackedMediaState({ ...existingShow, ...showData });
      const cleanData: Record<string, unknown> = {};
      Object.entries(showData).forEach(([key, val]) => {
        cleanData[key] = val === undefined ? null : val;
      });
      if (normalized.status !== showData.status) cleanData.status = normalized.status;

      updateShowOptimistic(existingShow.id, cleanData);
      const docRef = doc(db, 'users', auth.currentUser.uid, 'shows', existingShow.id);
      await updateDoc(docRef, cleanData);
      return existingShow.id;
    }

    const showsRef = collection(db, 'users', auth.currentUser.uid, 'shows');
    const docRef = doc(showsRef);
    const normalizedShowData = normalizeTrackedMediaState(showData);
    
    // #1176 : un champ absent reste absent ; le convertir en `null` faisait mentir le type `Show`.
    const cleanData: Record<string, unknown> = {};
    Object.entries(normalizedShowData).forEach(([key, val]) => {
      if (val !== undefined) cleanData[key] = val;
    });

    const newShow = { id: docRef.id, ...cleanData, userId: auth.currentUser.uid } as Show;
    addShowOptimistic(newShow);

    try {
      await setDoc(docRef, showDocumentData(newShow));
      return docRef.id;
    } catch (err: any) {
      removeShowOptimistic(docRef.id);
      const errStr = err?.message || String(err);
      if (
        err?.code === 'resource-exhausted' || 
        errStr.toLowerCase().includes('quota exceeded') || 
        errStr.toLowerCase().includes('quota-exceeded') ||
        errStr.toLowerCase().includes('resource-exhausted') ||
        errStr.toLowerCase().includes('resource_exhausted')
      ) {
        useSyncStore.getState().setQuotaExceeded(true);
      }
      handleFirestoreError(err, OperationType.CREATE, `users/${auth.currentUser.uid}/shows`);
      throw err;
    }
  }, [addShowOptimistic, removeShowOptimistic, updateShowOptimistic]);

  const updateShow = useCallback(async (id: string, updates: Partial<Show>) => {
    if (!auth.currentUser) throw new Error("Not authenticated");

    const currentShow = useShowsStore.getState().shows.find(show => show.id === id);
    const mergedShow = currentShow ? { ...currentShow, ...updates } : null;
    const normalized = mergedShow ? normalizeTrackedMediaState(mergedShow) : null;
    const normalizedUpdates: Partial<Show> = normalized && mergedShow && normalized.status !== mergedShow.status
      ? { ...updates, status: normalized.status }
      : updates;
    
    // Perform optimistic update
    updateShowOptimistic(id, normalizedUpdates);
    
    const docRef = doc(db, 'users', auth.currentUser.uid, 'shows', id);
    
    const cleanUpdates: any = {};
    Object.entries(normalizedUpdates).forEach(([key, val]) => {
      cleanUpdates[key] = val === undefined ? null : val;
    });

    try {
      await updateDoc(docRef, cleanUpdates);
    } catch (err: any) {
      // Revert optimistic update by re-fetching shows
      fetchShows();
      const errStr = err?.message || String(err);
      if (
        err?.code === 'resource-exhausted' || 
        errStr.toLowerCase().includes('quota exceeded') || 
        errStr.toLowerCase().includes('quota-exceeded') ||
        errStr.toLowerCase().includes('resource-exhausted') ||
        errStr.toLowerCase().includes('resource_exhausted')
      ) {
        useSyncStore.getState().setQuotaExceeded(true);
      }
      handleFirestoreError(err, OperationType.UPDATE, `users/${auth.currentUser.uid}/shows/${id}`);
      throw err;
    }
  }, [updateShowOptimistic, fetchShows]);

  const deleteShow = useCallback(async (id: string) => {
    if (!auth.currentUser) throw new Error("Not authenticated");
    
    removeShowOptimistic(id);
    
    const docRef = doc(db, 'users', auth.currentUser.uid, 'shows', id);

    try {
      await deleteDoc(docRef);
    } catch (err: any) {
      // Revert optimistic update
      fetchShows();
      const errStr = err?.message || String(err);
      if (
        err?.code === 'resource-exhausted' || 
        errStr.toLowerCase().includes('quota exceeded') || 
        errStr.toLowerCase().includes('quota-exceeded') ||
        errStr.toLowerCase().includes('resource-exhausted') ||
        errStr.toLowerCase().includes('resource_exhausted')
      ) {
        useSyncStore.getState().setQuotaExceeded(true);
      }
      handleFirestoreError(err, OperationType.DELETE, `users/${auth.currentUser.uid}/shows/${id}`);
      throw err;
    }
  }, [removeShowOptimistic, fetchShows]);

  const getShowByTmdbId = useCallback(async (tmdbId: number): Promise<Show | null> => {
    if (!auth.currentUser) return null;
    const showsRef = collection(db, 'users', auth.currentUser.uid, 'shows');
    const q = query(showsRef, where('tmdbId', '==', tmdbId));
    try {
      const snapshot = await getDocs(q);
      if (!snapshot.empty) {
        const doc = snapshot.docs[0];
        return { ...doc.data(), id: String(doc.id) } as Show;
      }
      return null;
    } catch (err: any) {
      const errStr = err?.message || String(err);
      if (
        err?.code === 'resource-exhausted' || 
        errStr.toLowerCase().includes('quota exceeded') || 
        errStr.toLowerCase().includes('quota-exceeded') ||
        errStr.toLowerCase().includes('resource-exhausted') ||
        errStr.toLowerCase().includes('resource_exhausted')
      ) {
        useSyncStore.getState().setQuotaExceeded(true);
      }
      handleFirestoreError(err, OperationType.LIST, `users/${auth.currentUser.uid}/shows`);
      return null;
    }
  }, []);

  return { addShow, updateShow, deleteShow, getShowByTmdbId };
}

export function useShows() {
  const shows = useShowsStore(state => state.shows);
  const loading = useShowsStore(state => state.loading);
  useLegacyShowNormalization(shows, loading);
  return { shows, loading, ...useShowActions() };
}
