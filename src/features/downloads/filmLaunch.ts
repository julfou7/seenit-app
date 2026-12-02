/**
 * Retour terrain du 02/12 (« Jumanji » lancé depuis la fiche, jamais apparu dans Téléchargements ; un seul envoi reçu
 * par Radarr sur deux appuis) : avant ce module, la fiche attendait jusqu'à 20 s la vérification Plex/Radarr sans
 * rien montrer, puis pouvait s'arrêter sur un simple toast (« Vérification impossible », « Déjà disponible ») sans
 * aucune trace dans l'onglet. Désormais, l'appui crée tout de suite la demande durable (visible dans Téléchargements
 * et sur la fiche), et chaque issue la termine explicitement :
 * - vérification sans réponse → carte « À régler » avec la raison et « Relancer » ;
 * - déjà disponible → demande fermée et toast qui dit où (Plex ou Radarr) ;
 * - annulée pendant la vérification → rien n'est envoyé ;
 * - sinon → envoi par le chemin commun (`launchArrDownload`), qui reprend cette même demande.
 */
export interface FilmPresence { radarrHasFile?: boolean; plexAvailable?: boolean; plexServer?: string }

export type FilmLaunchOutcome = 'launched' | 'busy' | 'available' | 'unverified' | 'cancelled';

export interface FilmLaunchSteps {
  /** Une demande existe déjà pour ce film (lue avant toute création). */
  isBusy: () => boolean;
  /** Crée la demande durable, visible tout de suite ; renvoie son identifiant. */
  begin: () => string;
  /** Présence Plex/Radarr réglée ; `null` si personne n'a répondu à temps. */
  readPresence: () => Promise<FilmPresence | null>;
  /** La demande est-elle encore en attente d'envoi (ni retirée, ni annulée — carte `cancelled` — pendant la vérification) ? */
  isStillRequested: (requestId: string) => boolean;
  fail: (requestId: string, message: string) => void;
  dismiss: (requestId: string, message: string) => void;
  notify: (action: string, kind: 'download' | 'success' | 'error' | 'info') => void;
  launch: (requestId: string) => Promise<void>;
}

export const FILM_PRESENCE_UNVERIFIED = 'Vérification de la disponibilité impossible : Plex et Radarr n’ont pas répondu à temps. Rien n’a été envoyé, relance le téléchargement.';

export function filmAvailableMessage(presence: FilmPresence): string {
  if (presence.radarrHasFile) return 'Déjà disponible dans Radarr : rien n’a été lancé.';
  const server = presence.plexServer?.trim();
  return `Déjà disponible sur Plex${server ? ` (${server})` : ''} : rien n’a été lancé.`;
}

export async function runFilmLaunch(steps: FilmLaunchSteps): Promise<FilmLaunchOutcome> {
  if (steps.isBusy()) {
    steps.notify('Déjà en cours de téléchargement.', 'info');
    return 'busy';
  }
  // Créée avant toute attente : un second appui voit la demande en cours et ne relance rien.
  const requestId = steps.begin();
  let presence: FilmPresence | null;
  try {
    presence = await steps.readPresence();
  } catch {
    presence = null;
  }
  if (!steps.isStillRequested(requestId)) return 'cancelled';
  if (!presence) {
    steps.fail(requestId, FILM_PRESENCE_UNVERIFIED);
    steps.notify('Vérification impossible : la demande attend dans « À régler ».', 'error');
    return 'unverified';
  }
  if (presence.radarrHasFile || presence.plexAvailable) {
    const message = filmAvailableMessage(presence);
    steps.dismiss(requestId, message);
    steps.notify(message, 'info');
    return 'available';
  }
  await steps.launch(requestId);
  return 'launched';
}

/**
 * Revue Codex #1127 : « Relancer » une demande de film (À régler, attente) repasse par la même vérification Plex/Radarr
 * que la fiche, avant de retirer l'ancienne carte : un film disponible seulement sur Plex n'est jamais téléchargé par
 * une relance, et une vérification sans réponse laisse la carte en place.
 */
export type FilmRetryCheck = { ok: true } | { ok: false; message: string; kind: 'info' | 'error' };

export async function checkFilmBeforeRetry(readPresence: () => Promise<FilmPresence | null>): Promise<FilmRetryCheck> {
  let presence: FilmPresence | null;
  try {
    presence = await readPresence();
  } catch {
    presence = null;
  }
  if (!presence) return { ok: false, message: 'Vérification impossible : Plex et Radarr n’ont pas répondu. Rien n’a été relancé.', kind: 'error' };
  if (presence.radarrHasFile || presence.plexAvailable) return { ok: false, message: filmAvailableMessage(presence), kind: 'info' };
  return { ok: true };
}
