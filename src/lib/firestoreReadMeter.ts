import { appLogger } from '../store/logStore';
import {
  FIRESTORE_READ_BRAKE_THRESHOLD,
  countOneShotServerReads,
  createListenerReadCounter,
  readFirestoreReadMeter,
  recordFirestoreServerReads,
} from './firestoreReadBudget.ts';

type OneShotSnapshot = Parameters<typeof countOneShotServerReads>[0];
type ListenerSnapshot = Parameters<ReturnType<typeof createListenerReadCounter>>[0];

/** SEENIT-COST-001 (#23) : compte des lectures serveur et journalise une seule fois chaque seuil du jour, avec ses sources. */
export function meterFirestoreReads(uid: string | null | undefined, source: string, count: number): void {
  const crossed = recordFirestoreServerReads(uid, source, count);
  if (!crossed) return;
  const { total, bySource } = readFirestoreReadMeter(uid);
  const details = { total, bySource };
  if (crossed === 'brake') {
    appLogger.error('sync', `[Firestore] Budget de lectures atteint (${FIRESTORE_READ_BRAKE_THRESHOLD}) : synchronisations automatiques en pause jusqu'à 9 h`, details);
  } else {
    appLogger.warn('sync', `[Firestore] Budget de lectures : ${total} lectures serveur aujourd'hui sur cet appareil`, details);
  }
}

export function meterOneShotRead(uid: string | null | undefined, source: string, snapshot: OneShotSnapshot): void {
  meterFirestoreReads(uid, source, countOneShotServerReads(snapshot));
}

/**
 * À appeler sur chaque instantané d'un listener ouvert avec `includeMetadataChanges: true` (un compteur par
 * abonnement) : sans cette option, la confirmation serveur d'un cache inchangé n'est jamais émise et sa relecture
 * facturée resterait invisible (revue Codex #1126). Renvoie vrai pour un instantané de métadonnées seules après le
 * premier : l'appelant l'ignore, car aucun document n'a changé.
 */
export function createListenerReadMeter(uid: string | null | undefined, source: string): (snapshot: ListenerSnapshot) => boolean {
  const count = createListenerReadCounter();
  let delivered = false;
  return snapshot => {
    meterFirestoreReads(uid, source, count(snapshot));
    // Sans métadonnées (doublure), rien ne prouve un instantané de métadonnées seules : il est traité.
    const metadataOnly = delivered && Boolean(snapshot?.metadata) && snapshot.docChanges().length === 0;
    delivered = true;
    return metadataOnly;
  };
}
