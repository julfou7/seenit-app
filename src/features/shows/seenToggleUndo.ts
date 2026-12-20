import type { Show } from '../../types';

/**
 * #804 : état exact que « Annuler » rétablit après un Vu / Non vu d'épisode ou de saison depuis la fiche.
 * Le marquage change aussi le statut (`watching` / `completed`), la date du dernier Vu, le prochain épisode et
 * l'archivage automatique : l'annulation les remet tous tels qu'ils étaient avant le geste, et aucun autre champ (un
 * favori changé entre-temps reste tel quel). Le film a sa propre annulation, limitée aux champs que son Vu change.
 */
export function seenToggleUndoPatch(previous: Show): Partial<Show> {
  return {
    seenEpisodes: previous.seenEpisodes || [],
    episodeRecords: previous.episodeRecords || {},
    lastWatchedAt: previous.lastWatchedAt ?? null,
    nextEpisodeToWatch: previous.nextEpisodeToWatch ?? null,
    isArchived: previous.isArchived || false,
    status: previous.status,
  };
}
