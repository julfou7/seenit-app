import type { Show } from '../../types';
import { appLogger } from '../../store/logStore';
import { readUserScopedJson, writeUserScopedJson } from '../../lib/userIsolation';
import { auth } from '../../lib/firebase';
import { tmdb } from '../shows/tmdb';
import { useSyncStore } from '../../store/syncStore';
import { hasNewsWorthyChange, NEWS_DELTA_STORAGE_FIELD, pruneNewsDeltaChecks, selectNewsDeltaCandidates, type NewsDeltaChecks } from './newsDeltaCheck';

/**
 * #437 : contrôle léger des séries que la synchro ne relirait pas avant des jours. Une fiche TMDB par série,
 * au plus une fois par 12 h et 40 séries par passage ; une panne fournisseur laisse la série pour le passage suivant.
 */
export async function selectShowsWithNewsDelta<T extends Show & { tmdb_id?: number }>(userUid: string, shows: T[], alreadySyncing: T[]): Promise<T[]> {
  const now = Date.now();
  const checks = pruneNewsDeltaChecks(readUserScopedJson<NewsDeltaChecks>(userUid, NEWS_DELTA_STORAGE_FIELD, {}), new Set(shows.map(show => String(show.id))), now);
  const candidates = selectNewsDeltaCandidates(shows.map(show => ({ ...show, id: String(show.id) })), new Set(alreadySyncing.map(show => String(show.id))), checks, now);
  const changed = new Set<string>();
  for (const candidate of candidates) {
    if (useSyncStore.getState().isQuotaExceeded || auth.currentUser?.uid !== userUid) break;
    const details = await tmdb.getMediaDetails(Number(candidate.tmdbId || candidate.tmdb_id), 'tv', true);
    if (!details.ok) continue;
    checks[candidate.id] = Date.now();
    if (hasNewsWorthyChange(candidate, details.value)) changed.add(candidate.id);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  writeUserScopedJson(userUid, NEWS_DELTA_STORAGE_FIELD, checks);
  if (changed.size) appLogger.info('system', `[SyncWorker] Actualités : ${changed.size} série(s) modifiée(s) sur TMDB, resynchronisation ciblée.`);
  return shows.filter(show => changed.has(String(show.id)));
}
