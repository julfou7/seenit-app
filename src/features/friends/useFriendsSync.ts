import { useEffect } from 'react';
import { auth } from '../../lib/firebase';
import { useShowsStore } from '../../store/showsStore';
import { useFriendsStore } from './friendsStore';
import { FRIEND_PUSH_EVENT } from './friendPresentation';
import { syncGoogleProfilePhoto } from '../profile/syncGoogleProfilePhoto';

/** Délai avant de republier la carte après une série de coches : une écriture pour plusieurs épisodes. */
const PUBLISH_DEBOUNCE_MS = 60_000;
/**
 * Première publication de ce compte : quelques secondes seulement, sinon un ami qui ferme l'appli juste après
 * avoir ajouté ou accepté quelqu'un n'a aucune carte et paraît « ne pas partager » (retour v1.4.362).
 */
export const FIRST_PUBLISH_DELAY_MS = 3_000;
/** Nouveaux essais bornés après un échec de publication (revue #1128) ; le retour au premier plan réessaie aussi. */
export const PUBLISH_RETRY_DELAYS_MS = [120_000, 300_000, 900_000, 1_800_000] as const;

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
    // La photo Google recopiée d'abord : le premier rafraîchissement la transmet déjà aux amis (retour du 07/12).
    void syncGoogleProfilePhoto(auth.currentUser).then(synced => useFriendsStore.getState().refresh(synced ? { force: true } : undefined));
    const onVisible = () => { if (document.visibilityState === 'visible') void useFriendsStore.getState().refresh(); };
    const onFriendPush = () => void useFriendsStore.getState().refresh({ force: true });
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(FRIEND_PUSH_EVENT, onFriendPush);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener(FRIEND_PUSH_EVENT, onFriendPush); };
  }, [uid]);

  useEffect(() => {
    if (!uid || !enabled || audience < 0 || !initialized) return;
    let cancelled = false, pending = false, attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = async () => {
      timer = undefined;
      const ok = await useFriendsStore.getState().publishCard(useShowsStore.getState().shows);
      if (cancelled) return;
      pending = !ok;
      // Échec : un nouvel essai est programmé, au plus quatre fois ; la signature évite toute écriture en double.
      if (pending && attempt < PUBLISH_RETRY_DELAYS_MS.length) timer = setTimeout(() => { void publish(); }, PUBLISH_RETRY_DELAYS_MS[attempt++]);
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !pending || cancelled) return;
      if (timer) clearTimeout(timer);
      void publish();
    };
    const delay = audience > 0 && useFriendsStore.getState().needsFirstPublish() ? FIRST_PUBLISH_DELAY_MS : PUBLISH_DEBOUNCE_MS;
    timer = setTimeout(() => { void publish(); }, delay);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [uid, enabled, audience, initialized, shows]);
}
