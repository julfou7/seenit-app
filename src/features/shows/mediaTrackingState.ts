import type { Show } from '../../types';

export type TrackableMedia = Partial<Show> & Pick<Show, 'status'>;

const TRACKING_STATUSES: ReadonlySet<string> = new Set<Show['status']>(['watching', 'completed', 'plan_to_watch', 'dropped']);
const PROVIDER_AIR_STATUSES: ReadonlySet<string> = new Set(['Ended', 'Canceled']);

export function isTrackingStatus(value: unknown): value is Show['status'] {
  return typeof value === 'string' && TRACKING_STATUSES.has(value);
}

/**
 * SEENIT-DATA-009 : `status` décrit le suivi de l'utilisateur, jamais l'état de diffusion TMDB.
 * Un ancien import a écrit `Ended`/`Canceled` dans `status` : la valeur est convertie en suivi
 * (`completed` si à jour ou sans prochain épisode, sinon `watching`) et conservée dans `tmdbStatus`.
 */
export function coerceProviderAirStatus<T extends Partial<Show>>(media: T): T {
  const raw: unknown = media.status;
  if (typeof raw !== 'string' || !PROVIDER_AIR_STATUSES.has(raw)) return media;
  const total = media.totalEpisodes || media.totalAiredEpisodes || 0;
  const seen = media.seenEpisodes?.length || 0;
  const isUpToDate = total > 0 && seen >= total;
  const status: Show['status'] = isUpToDate || !media.nextEpisodeToWatch ? 'completed' : 'watching';
  return { ...media, status, tmdbStatus: media.tmdbStatus || raw };
}

export function hasRecordedMediaProgress(media: Partial<Show>): boolean {
  if (Array.isArray(media.seenEpisodes) && media.seenEpisodes.length > 0) return true;
  if (media.episodeRecords && Object.keys(media.episodeRecords).length > 0) return true;
  return false;
}

export function isExplicitPendingRewatch(media: Partial<Show>): boolean {
  if (media.mediaType !== 'tv' || media.status !== 'watching') return false;
  if (hasRecordedMediaProgress(media)) return false;

  const next = media.nextEpisodeToWatch;
  const lastWatchedAt = Number(media.lastWatchedAt || 0);
  return Number.isFinite(lastWatchedAt)
    && lastWatchedAt > 0
    && Number(next?.season_number) === 1
    && Number(next?.episode_number) === 1;
}

export function shouldNormalizeInitialTrackingState(media: Partial<Show>): boolean {
  return media.status === 'watching'
    && !hasRecordedMediaProgress(media)
    && !isExplicitPendingRewatch(media);
}

export function normalizeTrackedMediaState<T extends TrackableMedia>(media: T): T {
  const coerced = coerceProviderAirStatus(media);
  if (!shouldNormalizeInitialTrackingState(coerced)) return coerced;
  return { ...coerced, status: 'plan_to_watch' } as T;
}
