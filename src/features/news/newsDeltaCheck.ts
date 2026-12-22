/**
 * #437 : actualités sans attendre la resynchro complète d'une série.
 *
 * La synchro des détails ne relit une série que lorsqu'un épisode connu est sorti, ou tous les 7 jours (14 pour
 * une série terminée). Une annulation, une fin de série ou une nouvelle saison annoncée pouvait donc mettre une
 * semaine à entrer dans le fil. Ce contrôle léger lit seulement la fiche TMDB (un appel, sans les saisons) des
 * séries suivies qui ne seraient pas resynchronisées, au plus une fois par 12 h et par série, et ne resynchronise
 * que celles dont un champ porteur d'actualité a changé.
 */

/** Une série n'est recontrôlée qu'après ce délai, depuis son dernier contrôle comme depuis sa dernière synchro. */
export const NEWS_DELTA_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
/** Borne d'appels TMDB par passage : la bibliothèque est parcourue par rotation, la plus ancienne d'abord. */
export const NEWS_DELTA_MAX_CHECKS = 40;
/** Clé locale (scopée par compte) des derniers contrôles. */
export const NEWS_DELTA_STORAGE_FIELD = 'news-delta-checks';

export interface NewsDeltaShow {
  id: string;
  mediaType?: string;
  status?: string;
  tmdbId?: number | string;
  tmdb_id?: number | string;
  lastSyncedAt?: number;
  tmdbStatus?: string;
  totalEpisodes?: number;
  nextEpisodeToAir?: { season_number?: number; episode_number?: number; air_date?: string | null } | null;
}

export interface NewsDeltaDetails {
  status?: string;
  number_of_episodes?: number;
  next_episode_to_air?: { season_number?: number; episode_number?: number; air_date?: string | null } | null;
}

export type NewsDeltaChecks = Record<string, number>;

const tmdbIdOf = (show: NewsDeltaShow) => Number(show.tmdbId || show.tmdb_id);

/**
 * Séries à contrôler : séries suivies (hors abandonnées) déjà synchronisées une fois, non retenues par la synchro
 * de ce passage, ni synchronisées ni contrôlées depuis 12 h. Les moins récemment contrôlées passent d'abord.
 */
export function selectNewsDeltaCandidates<T extends NewsDeltaShow>(
  shows: readonly T[],
  alreadySyncing: ReadonlySet<string>,
  checks: NewsDeltaChecks,
  now: number,
  max = NEWS_DELTA_MAX_CHECKS,
): T[] {
  const lastSeen = (show: T) => Math.max(Number(show.lastSyncedAt) || 0, Number(checks[show.id]) || 0);
  return shows
    .filter(show => show.mediaType === 'tv' && show.status !== 'dropped' && !alreadySyncing.has(show.id))
    .filter(show => Number.isInteger(tmdbIdOf(show)) && tmdbIdOf(show) > 0 && Boolean(show.tmdbStatus))
    .filter(show => now - lastSeen(show) >= NEWS_DELTA_CHECK_INTERVAL_MS)
    .sort((a, b) => lastSeen(a) - lastSeen(b))
    .slice(0, Math.max(0, max));
}

const samePointer = (stored: NewsDeltaShow['nextEpisodeToAir'], fresh: NewsDeltaDetails['next_episode_to_air']) =>
  Number(stored?.season_number) === Number(fresh?.season_number)
  && Number(stored?.episode_number) === Number(fresh?.episode_number)
  && (stored?.air_date || null) === (fresh?.air_date || null);

/**
 * Vrai quand la fiche TMDB contredit ce que la série a gardé de sa dernière synchro sur un champ qui produit une
 * actualité : statut (annulée, terminée, renouvelée), prochain épisode annoncé ou nombre d'épisodes. Un champ absent
 * de la réponse TMDB ne prouve aucun changement.
 */
export function hasNewsWorthyChange(show: NewsDeltaShow, details: NewsDeltaDetails | null | undefined): boolean {
  if (!details) return false;
  if (details.status && details.status !== show.tmdbStatus) return true;
  if (details.next_episode_to_air?.air_date && !samePointer(show.nextEpisodeToAir, details.next_episode_to_air)) return true;
  const episodes = Number(details.number_of_episodes);
  return Number.isInteger(episodes) && episodes > 0 && Number.isFinite(show.totalEpisodes) && episodes !== show.totalEpisodes;
}

/** Garde seulement les contrôles encore utiles (séries présentes, moins de 30 jours) pour borner le stockage local. */
export function pruneNewsDeltaChecks(checks: NewsDeltaChecks, showIds: ReadonlySet<string>, now: number): NewsDeltaChecks {
  const kept: NewsDeltaChecks = {};
  for (const [id, at] of Object.entries(checks || {})) {
    if (showIds.has(id) && Number.isFinite(at) && now - at < 30 * 24 * 60 * 60 * 1000) kept[id] = at;
  }
  return kept;
}
