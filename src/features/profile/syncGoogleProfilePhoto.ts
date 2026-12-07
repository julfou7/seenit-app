import { updateProfile, type User } from 'firebase/auth';
import { getProfileAvatarUrl } from './profileAvatar';

/**
 * Retour du 07/12 — comptes déjà créés : la photo Google n'est parfois connue que du fournisseur `google.com`, pas du
 * profil Firebase, donc absente du jeton lu par le backend des amis. On la recopie une fois dans le profil puis on
 * renouvelle le jeton, pour que les amis la voient sans reconnexion. Best effort : un échec garde l'initiale.
 */
export async function syncGoogleProfilePhoto(user: User | null | undefined): Promise<boolean> {
  if (!user || user.photoURL?.trim()) return false;
  const photo = getProfileAvatarUrl(user);
  if (!photo) return false;
  try {
    await updateProfile(user, { photoURL: photo });
    await user.getIdToken(true);
    return true;
  } catch {
    return false;
  }
}
