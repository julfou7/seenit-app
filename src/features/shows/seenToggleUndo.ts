import type { Show } from '../../types';

/**
 * #804 : état exact que « Annuler » rétablit après un Vu / Non vu depuis la fiche (épisode, saison ou film).
 * Le marquage change aussi le statut (`watching` / `completed`), la date du dernier Vu, le prochain épisode et
 * l'archivage automatique : l'annulation les remet tous tels qu'ils étaient avant le geste. Le favori n'en fait pas
 * partie : seul le Vu d'un film le retire, et c'est l'annulation du film qui le rétablit.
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
