import { executeArrInteractiveGet, executeArrInteractivePost } from '../../services/sonarrRadarrTransport';
import type { LiveDownloadItem } from '../../services/sonarrRadarrLive';
import { useDownloadConfigStore } from '../../store/downloadConfigStore';
import { useToastStore } from '../../store/toastStore';
import { useLiveDownloadStore } from '../../store/liveDownloadStore';
import { notifyArrWrite } from '../../store/arrSyncStore';
import { isDownloadFeatureEnabled } from './downloadFeatureVisibility';
import { forceReplacementImport, forgetReplacement, isBlockedByExistingFile, readReplacementIntents, replacementIntentFor } from './plexVersionReplacement';

/**
 * #1204 — Branche l'import forcé sur Sonarr (même transport que « Autre version ») : un appui explicite sur
 * « Remplacer la version sur Plex », ou automatiquement pour un remplacement demandé depuis la fiche épisode.
 */
const inFlight = new Set<string>();
const attempted = new Set<string>();

export async function replacePlexVersion(item: LiveDownloadItem, automatic = false): Promise<boolean> {
  const key = String(item.downloadId || item.id);
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  const config = useDownloadConfigStore.getState();
  const title = item.seriesTitle || item.title;
  const subtitle = item.seasonNumber != null && item.episodeNumber != null ? `S${item.seasonNumber} | E${item.episodeNumber}` : undefined;
  try {
    await forceReplacementImport(config, item, { get: executeArrInteractiveGet, post: executeArrInteractivePost });
    if (item.tmdbId && item.seasonNumber != null && item.episodeNumber != null) {
      forgetReplacement({ tmdbId: Number(item.tmdbId), season: item.seasonNumber, episode: item.episodeNumber });
    }
    notifyArrWrite({ tmdbId: item.tmdbId, tvdbId: item.tvdbId, mediaType: 'tv' });
    useToastStore.getState().showToast({ title, subtitle, action: 'Nouvelle version en cours d’import : elle remplace celle de Plex', posterPath: item.posterPath }, 'success');
    return true;
  } catch (cause) {
    // Un essai automatique raté laisse la carte « À régler » et son bouton explicite ; il n'est pas répété en boucle.
    useToastStore.getState().showToast({ title, subtitle, action: `${automatic ? 'Remplacement automatique impossible' : 'Remplacement impossible'} : ${cause instanceof Error ? cause.message : 'Sonarr ne répond pas.'}`, posterPath: item.posterPath }, 'error');
    return false;
  } finally {
    inFlight.delete(key);
  }
}

/** Force une seule fois par session chaque transfert bloqué qui correspond à un remplacement demandé. */
export function watchPlexReplacements(downloads: readonly LiveDownloadItem[]): void {
  if (!isDownloadFeatureEnabled(useDownloadConfigStore.getState())) return;
  const intents = readReplacementIntents();
  if (!intents.length) return;
  for (const item of downloads) {
    const key = String(item.downloadId || item.id);
    if (attempted.has(key) || !replacementIntentFor(item, intents)) continue;
    attempted.add(key);
    void replacePlexVersion(item, true);
  }
}

/** Branché une fois par l'application (chargement différé) : chaque lecture des transferts est examinée. */
export function startPlexReplacementWatch(): () => void {
  let previous: readonly LiveDownloadItem[] | null = null;
  const check = (downloads: readonly LiveDownloadItem[]) => {
    if (downloads === previous) return;
    previous = downloads;
    if (downloads.some(isBlockedByExistingFile)) watchPlexReplacements(downloads);
  };
  check(useLiveDownloadStore.getState().downloads);
  return useLiveDownloadStore.subscribe(state => check(state.downloads));
}
