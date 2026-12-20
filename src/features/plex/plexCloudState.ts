import { db } from '../../lib/firebase';
import { doc, getDocFromServer, runTransaction } from 'firebase/firestore';
import { mergePlexResolutionCaches } from './plexStorage';
import { isPlexTokenRevoked, PlexTokenRevokedError } from './plexTokenRevocation';

export async function loadPlexCloudState(userId: string): Promise<Record<string, unknown>> {
  const snapshot = await getDocFromServer(doc(db, 'users', userId, 'settings', 'plex'));
  return snapshot.exists() ? snapshot.data() : {};
}

export async function persistPlexCloudState(
  userId: string,
  values: { lastSyncTimestamp?: number; resolutionCache?: Record<string, unknown>; watchlistFingerprint?: string; expectedAuthToken?: string }
): Promise<void> {
  const plexRef = doc(db, 'users', userId, 'settings', 'plex');
  await runTransaction(db, async (transaction) => {
    const currentSnapshot = await transaction.get(plexRef);
    const current = currentSnapshot.exists() ? currentSnapshot.data() : {};
    // #1145 : Plex déconnecté depuis le début de la synchro → rien n'est réécrit (pas de settings/plex recréé sans jeton).
    if (values.expectedAuthToken !== undefined && isPlexTokenRevoked(current, values.expectedAuthToken)) throw new PlexTokenRevokedError();
    const next: Record<string, unknown> = {};

    if (values.lastSyncTimestamp !== undefined) {
      next.lastSyncTimestamp = Math.max(
        Number(current.lastSyncTimestamp) || 0,
        values.lastSyncTimestamp
      );
    }
    if (values.resolutionCache) {
      next.resolutionCache = mergePlexResolutionCaches(
        current.resolutionCache || {},
        values.resolutionCache
      );
    }

    // Empreinte de la dernière Watchlist entièrement traitée (SEENIT-PLEX-011).
    if (values.watchlistFingerprint) next.watchlistFingerprint = values.watchlistFingerprint;

    // #1171 : `merge: true` fusionnait la map champ par champ, si bien que les entrées retirées par le
    // plafond du cache de résolution restaient dans le document. Chaque champ écrit remplace le précédent.
    transaction.set(plexRef, next, { mergeFields: Object.keys(next) });
  });
}
