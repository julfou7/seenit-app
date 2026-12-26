export interface ImportTask {
  id?: string;
  rawTitle: string;
  mediaType: 'tv' | 'movie';
  seenEpisodes?: string[];
  status: 'pending' | 'done' | 'failed';
  createdAt: number;
  error?: string;
}

export interface TrackingProvenance {
  source: 'plex-watchlist';
  mediaIdentity: string;
  importedAt: number;
}

export interface SeasonProgressEvidence {
  total_evidence_version?: number;
  total_checked_at?: number;
  aired_episodes_in_season?: number;
  episode_air_dates?: Record<string, string | null>;
  season_number: number;
  episode_count?: number | null;
  known_episodes_in_season: number;
  last_season_number: number;
  season_total_unknown: boolean;
  last_known_episode_type: string | null;
  last_known_episode_air_date: string | null;
}

/** Prochain épisode annoncé (persisté par la synchronisation) ; les preuves de saison s'y ajoutent. */
export interface UpcomingEpisodePointer extends Partial<SeasonProgressEvidence> {
  season_number?: number;
  episode_number?: number;
  air_date?: string | null;
  name?: string | null;
  still_path?: string | null;
  episode_count?: number | null;
  is_final_season?: boolean;
  series_ended?: boolean;
}

/** Prochain épisode à voir : toujours un épisode précis, saison et numéro connus (#1176). */
export type NextEpisodeToWatchPointer = UpcomingEpisodePointer & { season_number: number; episode_number: number };

export interface PastViewing {
  watchedAt: number;
  watchedTimeKnown?: boolean;
  source?: 'tvtime' | 'seenit' | 'plex' | 'jellyfin';
  runtime?: number;
  episodeTitle?: string;
  /** Date de la fiche faute de mieux : affichée dans l'historique, jamais comptée. */
  undated?: boolean;
  /** Lecture synchronisée puis retirée ou redatée : gardée pour ne pas revenir. */
  removed?: boolean;
}

export interface Show {
  id: string; // Document ID from Firestore
  userId: string;
  tmdbId: number;
  imdbId?: string;
  tvdbId?: number | string;
  title: string;
  originalTitle?: string;
  mediaType: 'tv' | 'movie';
  posterPath: string | null;
  backdropPath: string | null;
  status: 'watching' | 'completed' | 'plan_to_watch' | 'dropped';
  isArchived: boolean;
  /** `manual` : archivage explicite de l'utilisateur, jamais levé par la synchronisation (SEENIT-DATA-008).
   * `inactivity` : archivage automatique d'une série inactive ; `null` une fois levé (#1176). */
  archiveSource?: 'manual' | 'inactivity' | null;
  /** Date de l'archivage automatique pour inactivité (#1176). */
  inactivityArchivedAt?: number;
  isFavorite?: boolean;
  notificationsEnabled?: boolean;
  updatedAt: number;
  createdAt: number;
  seenEpisodes: string[];
  episodeRecords: Record<string, { rating?: number; emotion?: string; watchedAt?: number; [key: string]: unknown }>;
  /** Visionnages antérieurs d'un film (`movie`) ou d'un épisode (`SxE`) revu, hors progression (#1234). */
  pastViewings?: Record<string, PastViewing[]>;
  detailsSyncedAt?: number;
  plexSlug?: string;
  plexGuid?: string;
  plexResolvedFrom?: string;
  plexWatchState?: Record<string, boolean>;
  isSynced?: boolean;
  lastSyncedAt?: number;
  /** Version des règles de dates du calendrier appliquée lors de la dernière synchro (#1176). */
  calendarDatesRevision?: number;
  lastWatchedAt?: number;
  totalEpisodes?: number;
  totalAiredEpisodes?: number;
  firstAirDate?: string;
  seasonsCache?: Array<{ season_number: number; episode_count?: number; poster_path?: string | null; episodes?: import('./features/shows/tmdbClient').TmdbEpisodeDetails[] }> ; // Deprecated, kept only to clean it up from Firestore
  seasonProgress?: Record<string, SeasonProgressEvidence>;
  nextEpisodeToAir?: UpcomingEpisodePointer | null;
  nextEpisodeToWatch?: NextEpisodeToWatchPointer | null;
  /** `null` : TMDB ne connaît aucun diffuseur (écrit tel quel par la synchro, #1176). */
  networks?: Array<{ id?: number; name?: string; logo_path?: string | null }> | null;
  userRating?: number;
  seriesEnded?: boolean;
  tmdbStatus?: string;
  trackingProvenance?: TrackingProvenance;
}
