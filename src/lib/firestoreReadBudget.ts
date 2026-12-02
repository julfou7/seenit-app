import { readUserScopedJson, writeUserScopedJson } from './userIsolation.ts';

/**
 * SEENIT-COST-001 (#23) : nuit du 27 au 28/11/2026, l'APK a lu environ 165 000 documents Firestore en cinq heures,
 * sans action de l'utilisateur, soit plus de trois fois le quota gratuit de la journée (50 000 lectures). Le SDK ne
 * donne pas le nombre de lectures facturées : ce compteur l'estime par appareil et par jour de quota (minuit, heure
 * du Pacifique), par source, et freine les synchronisations automatiques avant que l'appareil seul atteigne le quota.
 */
export const FIRESTORE_READ_WARN_THRESHOLD = 20_000;
export const FIRESTORE_READ_BRAKE_THRESHOLD = 40_000;

const FIELD = 'firestore_read_meter_v1';
const QUOTA_TIME_ZONE = 'America/Los_Angeles';

export interface FirestoreReadMeterState {
  day: string;
  total: number;
  bySource: Record<string, number>;
  warned?: boolean;
  braked?: boolean;
}

export type FirestoreReadThreshold = 'warn' | 'brake';

/** Jour du quota gratuit Firestore : il repart à minuit, heure du Pacifique. */
export function firestoreQuotaDay(now = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: QUOTA_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

export function readFirestoreReadMeter(uid: string | null | undefined, now = Date.now()): FirestoreReadMeterState {
  const day = firestoreQuotaDay(now);
  const stored = readUserScopedJson<FirestoreReadMeterState | null>(uid, FIELD, null);
  if (!stored || stored.day !== day || !Number.isFinite(stored.total)) return { day, total: 0, bySource: {} };
  return { ...stored, bySource: { ...stored.bySource } };
}

/**
 * Ajoute des lectures serveur estimées et renvoie le seuil franchi par cet ajout (au plus une fois par jour et par
 * seuil), pour que l'appelant ne journalise qu'une fois.
 */
export function recordFirestoreServerReads(uid: string | null | undefined, source: string, count: number, now = Date.now()): FirestoreReadThreshold | null {
  if (!uid || !Number.isFinite(count) || count <= 0) return null;
  const state = readFirestoreReadMeter(uid, now);
  state.total += count;
  state.bySource[source] = (state.bySource[source] ?? 0) + count;
  let crossed: FirestoreReadThreshold | null = null;
  if (!state.braked && state.total >= FIRESTORE_READ_BRAKE_THRESHOLD) {
    state.braked = true;
    state.warned = true;
    crossed = 'brake';
  } else if (!state.warned && state.total >= FIRESTORE_READ_WARN_THRESHOLD) {
    state.warned = true;
    crossed = 'warn';
  }
  writeUserScopedJson(uid, FIELD, state);
  return crossed;
}

/** Vrai quand les lectures du jour de quota ont atteint le frein : les synchronisations automatiques attendent le lendemain. */
export function isFirestoreReadBrakeEngaged(uid: string | null | undefined, now = Date.now()): boolean {
  return Boolean(uid) && readFirestoreReadMeter(uid, now).total >= FIRESTORE_READ_BRAKE_THRESHOLD;
}

interface MeteredSnapshot {
  readonly size: number;
  readonly metadata: { readonly fromCache: boolean };
  docChanges(): readonly unknown[];
}

/** Lecture ponctuelle (getDocs / getDocsFromServer) : chaque document servi par le serveur est une lecture. */
export function countOneShotServerReads(snapshot: Pick<MeteredSnapshot, 'size' | 'metadata'>): number {
  // Un instantané sans métadonnées (doublure de test) n'est pas une lecture serveur prouvée.
  if (!snapshot?.metadata || snapshot.metadata.fromCache) return 0;
  return Math.max(Number(snapshot.size) || 0, 1);
}

/**
 * Listener : un instantané servi par le cache ne coûte rien. Le premier instantané serveur après le cache (ouverture,
 * reconnexion) est compté en entier, car Firestore refacture toute la requête après 30 minutes de déconnexion ; les
 * suivants ne comptent que les documents modifiés. L'estimation est volontairement haute, jamais basse.
 */
export function createListenerReadCounter(): (snapshot: MeteredSnapshot) => number {
  let resyncing = true;
  return snapshot => {
    if (!snapshot?.metadata) return 0;
    if (snapshot.metadata.fromCache) {
      resyncing = true;
      return 0;
    }
    if (resyncing) {
      resyncing = false;
      return Math.max(snapshot.size, 1);
    }
    return snapshot.docChanges().length;
  };
}
