import { useFriendsStore } from '../features/friends/friendsStore';

/**
 * Retour du 07/12 : l'accès aux amis quitte l'en-tête d'À voir pour Moi > Amis. Une demande d'ami reçue reste
 * visible partout grâce à cette pastille sur l'onglet Moi (même pastille que Télécharger).
 */
export function FriendsNavBadge() {
  const enabled = useFriendsStore(state => state.enabled);
  const incoming = useFriendsStore(state => state.overview?.incoming.length ?? 0);
  if (!enabled || incoming <= 0) return null;
  return <span className="navigation-download-dot" data-kind="friends" data-counted={incoming > 1} data-friends-nav-badge="" aria-hidden="true">
    {incoming > 1 ? incoming : ''}
  </span>;
}
