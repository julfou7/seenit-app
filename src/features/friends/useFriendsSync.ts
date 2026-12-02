import { useEffect } from 'react';
import { auth } from '../../lib/firebase';
import { useShowsStore } from '../../store/showsStore';
import { useFriendsStore } from './friendsStore';

/** Délai avant de republier la carte après une série de coches : une écriture pour plusieurs épisodes. */
const PUBLISH_DEBOUNCE_MS = 60_000;

/**
 * SEENIT-SOCIAL-001 — Rafraîchit les amis à l'ouverture et au retour au premier plan (au plus toutes les 20 min)
 * et republie la carte d'activité quand la bibliothèque change.
 */
export function useFriendsSync(): void {
  const uid = auth.currentUser?.uid ?? null;
  const enabled = useFriendsStore(state => state.enabled);
  // Nombre de personnes qui peuvent lire la carte : un nouvel ami déclenche une publication.
  const audience = useFriendsStore(state => state.overview ? state.overview.friends.length + state.overview.incoming.length + state.overview.outgoing.length : -1);
  const shows = useShowsStore(state => state.shows);
  const initialized = useShowsStore(state => state.initialized);

  useEffect(() => {
    useFriendsStore.getState().hydrate(uid);
    if (!uid) return;
    void useFriendsStore.getState().refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') void useFriendsStore.getState().refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [uid]);

  useEffect(() => {
    if (!uid || !enabled || audience < 0 || !initialized) return;
    const timer = setTimeout(() => { void useFriendsStore.getState().publishCard(useShowsStore.getState().shows); }, PUBLISH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [uid, enabled, audience, initialized, shows]);
}
