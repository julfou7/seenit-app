import type { LiveDownloadItem } from '../../services/sonarrRadarrLive';
import { hasExplicitDownloadError, isDownloadCompleted } from './downloadStatePolicy.ts';
import { frenchArrMessage } from './arrStatusMessages.ts';
import { trackerRefusalHint } from './trackerRefusal.ts';
import { NO_SOURCE_HINT } from './noSourceStall.ts';

export type DownloadGroup = 'attention' | 'active' | 'waiting' | 'completed' | 'cancelled';
/** Une carte unique ; une panne ou un import en attente ne disparaît jamais derrière 100 %. */
export function downloadGroup(item: Pick<LiveDownloadItem, 'status' | 'progress' | 'errorMessage' | 'importState'>): DownloadGroup {
  if (hasExplicitDownloadError(item) || item.status === 'warning') return 'attention';
  if (item.status === 'cancelled') return 'cancelled';
  if (item.status === 'waiting') return 'waiting';
  if (isDownloadCompleted(item)) return 'completed';
  return 'active';
}

/**
 * Retour terrain du 08/11 : une demande pas encore confiée au client (recherche ou envoi sans progression)
 * s'affiche dans « En attente » avec les releases introuvables, pas dans « En cours ».
 */
export function isPreTransferRequest(item: Pick<LiveDownloadItem, 'status' | 'progress'>): boolean {
  return (item.status === 'searching' || item.status === 'submitting') && !(Number(item.progress) > 0);
}

/**
 * Retour terrain du 08/11 (« Le Chat Chapeauté ») : une demande sans release dont la surveillance Sonarr/Radarr
 * est confirmée est un titre programmé — il partira seul dès qu'une version sortira. Elle s'affiche dans
 * « Programmés », jamais comme une erreur. Une attente non confirmée reste un problème à régler.
 */
export function isWatchedWaitingRequest(item: Pick<LiveDownloadItem, 'status' | 'progress' | 'errorMessage' | 'importState' | 'availability'>): boolean {
  return downloadGroup(item) === 'waiting' && item.availability?.reason === 'no_release' && item.availability.automatic === true;
}

/** Retour terrain du 01/12 : la recherche échoue en « Erreur HTTP 500 » quand qBittorrent est fermé sur le PC. */
export const QBITTORRENT_UNREACHABLE = 'qBittorrent injoignable';
export const QBITTORRENT_UNREACHABLE_HINT = 'qBittorrent ne répond pas : ouvre-le sur ton PC (ou vérifie sa configuration), puis relance la recherche.';
const SEARCH_FAILURE = /^Recherche impossible|HTTP 5\d\d/i;

export function downloadProblem(message: string, context: { qbittorrentUnreachable?: boolean } = {}): { title: string; hint: string } {
  // Le test de connexion de Moi > Connexions sait déjà que qBittorrent ne répond pas : on le dit plutôt qu'une erreur brute.
  if (context.qbittorrentUnreachable && SEARCH_FAILURE.test(message)) return { title: QBITTORRENT_UNREACHABLE, hint: QBITTORRENT_UNREACHABLE_HINT };
  // Retour terrain du 16/11 : refus du tracker (ratio insuffisant…) lu dans qBittorrent.
  if (/^Bloqué par le tracker/.test(message)) return { title: message.replace(/\.$/, ''), hint: trackerRefusalHint(message) };
  // #1077 : transfert sans aucune source depuis longtemps.
  if (/^Aucune source depuis/.test(message)) return { title: message, hint: NO_SOURCE_HINT };
  if (/manual import|import manuel/i.test(message)) return { title: 'Import manuel requis', hint: 'Le fichier est arrivé, mais le client n’a pas confirmé son import. Choisis une autre version ou vérifie l’import dans le client.' };
  if (/not an upgrade|pas une amélioration/i.test(message)) return { title: 'Une version équivalente existe déjà', hint: 'Une version est déjà présente sur Plex. Pour un épisode, « Remplacer la version sur Plex » importe celle-ci à sa place.' };
  // Jamais d'anglais dans la carte (retour terrain du 08/11) : le message du client est traduit.
  return { title: 'Une intervention est nécessaire', hint: frenchArrMessage(message) || 'Vérifie le client de téléchargement ou cherche une autre version.' };
}
