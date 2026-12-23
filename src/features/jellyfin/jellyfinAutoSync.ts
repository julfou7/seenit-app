import { PLEX_AUTO_SYNC_INTERVAL_MS, PLEX_AUTO_SYNC_RETRY_MS } from '../plex/plexAutoSync.ts';
import { lastAutoSyncRun } from '../../lib/autoSyncThrottle.ts';
import { readUserScopedJson, writeUserScopedJson } from '../../lib/userIsolation.ts';

/** Ce que l'appareil retient du compte, pour ne pas relire Firestore à chaque ouverture. */
export interface JellyfinHint { connected: boolean; checkedAt: number; lastSync: number | null }

export const JELLYFIN_HINT_FIELD = 'jellyfin_account_v1';
export const readJellyfinHint = (uid: string): JellyfinHint | null => readUserScopedJson<JellyfinHint | null>(uid, JELLYFIN_HINT_FIELD, null);
export const writeJellyfinHint = (uid: string, hint: JellyfinHint): void => { writeUserScopedJson(uid, JELLYFIN_HINT_FIELD, hint); };

/** Dernière synchro sans succès, gardée entre deux ouvertures comme le dernier rapport de Plex. `null` après une réussite. */
export interface JellyfinSyncFailure { message: string; unreachable: boolean }
export const JELLYFIN_FAILURE_FIELD = 'jellyfin_last_failure_v1';
export const readJellyfinFailure = (uid: string): JellyfinSyncFailure | null => readUserScopedJson<JellyfinSyncFailure | null>(uid, JELLYFIN_FAILURE_FIELD, null);
export const writeJellyfinFailure = (uid: string, failure: JellyfinSyncFailure | null): void => { writeUserScopedJson(uid, JELLYFIN_FAILURE_FIELD, failure); };

const DISCOVERY_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * SEENIT-JELLYFIN-002 : même rythme que Plex (6 h après une réussite, 1 h après un échec). Sans compte connu sur cet
 * appareil, une seule lecture par jour vérifie s'il a été connecté ailleurs.
 */
export function isJellyfinAutoSyncDue(hint: JellyfinHint | null, lastAttempt: number | undefined, now: number): boolean {
  if (lastAttempt !== undefined && now - lastAttempt < PLEX_AUTO_SYNC_RETRY_MS) return false;
  if (!hint) return true;
  if (!hint.connected) return now - hint.checkedAt >= DISCOVERY_INTERVAL_MS;
  return !hint.lastSync || now - hint.lastSync >= PLEX_AUTO_SYNC_INTERVAL_MS;
}

const lastRuns = new Map<string, number>();

/** L'essai n'est mémorisé qu'à son vrai départ : fermer l'app pendant l'attente de Plex ne le consomme pas. */
export async function runDueJellyfinSync(uid: string): Promise<void> {
  const now = Date.now();
  if (!isJellyfinAutoSyncDue(readJellyfinHint(uid), lastAutoSyncRun(uid, 'jellyfin', lastRuns.get(uid)), now)) return;
  lastRuns.set(uid, now);
  const { performJellyfinSync } = await import('./jellyfinSyncEngine');
  await performJellyfinSync({ delta: true, automatic: true });
}
