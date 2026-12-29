import type { SeasonProgressEvidence, Show } from '../../types';

type ConfirmedSeasonEvidence = SeasonProgressEvidence & { total_evidence_version: 2 | 3 | 4 | 5; total_checked_at?: number };
export function isCurrentSeasonProgress(evidence: SeasonProgressEvidence | undefined): evidence is ConfirmedSeasonEvidence {
  return Boolean(evidence && Object.hasOwn(evidence, 'episode_count') && 'total_evidence_version' in evidence && [2, 3, 4, 5].includes(Number(evidence.total_evidence_version)));
}

const DAY_MS = 86_400_000;
/** Saison au total inconnu dont le dernier épisode connu vient de sortir : TMDB la complète souvent dans les jours qui suivent. */
const FRESH_SEASON_WINDOW_MS = 30 * DAY_MS;
const FRESH_SEASON_RECHECK_MS = 12 * 3_600_000;

/**
 * Délai avant de revérifier une saison au total inconnu. Retour terrain du 17/12 (La Cage) : le jour de sortie,
 * TMDB ne listait que S02E01 ; vu chez Ludo, la série semblait finie et attendait 7 jours avant de découvrir
 * S02E02-E05, absente de « Continuer à regarder ». Une saison fraîche est revérifiée toutes les 12 h.
 */
function unknownTotalRecheckMs(evidence: SeasonProgressEvidence, now: number): number {
  // Codex #1148 : une finale datée sans total (`season_total_unknown: false`) est une saison finie, pas une suite à découvrir.
  if (evidence.season_total_unknown !== true) return 7 * DAY_MS;
  const lastAired = evidence.last_known_episode_air_date;
  const airedMs = typeof lastAired === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lastAired) ? new Date(lastAired + 'T00:00:00').getTime() : NaN;
  return airedMs <= now && now - airedMs <= FRESH_SEASON_WINDOW_MS ? FRESH_SEASON_RECHECK_MS : 7 * DAY_MS;
}

/** Répare une seule fois les anciennes preuves qui confondaient liste et total. */
export function needsSeasonProgressRefresh(show: Pick<Show, 'seasonProgress' | 'nextEpisodeToWatch' | 'nextEpisodeToAir'>, now = Date.now()): boolean {
  return Object.values(show.seasonProgress || {}).some(evidence => !isCurrentSeasonProgress(evidence) || Number(evidence.total_evidence_version) < 5 || evidence.episode_count == null && (!evidence.total_checked_at || now - evidence.total_checked_at >= unknownTotalRecheckMs(evidence, now)))
    || [show.nextEpisodeToWatch, show.nextEpisodeToAir].some(pointer => Number(pointer?.season_number) > 0
      && !isCurrentSeasonProgress(show.seasonProgress?.[String(pointer.season_number)]));
}

interface EpisodeEvidence { episode_number?: number; episode_type?: string | null; air_date?: string | null }
interface SeasonEvidence { season_number: number; episode_count?: number; episodes?: EpisodeEvidence[] }

/** A release boundary bypasses the 12h worker cooldown, without a new polling loop. */
export function hasSeasonReleaseDue(show: Pick<Show, 'seasonProgress' | 'nextEpisodeToAir' | 'lastSyncedAt'>, now = Date.now()): boolean {
  const midnight = (date: unknown): number => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00').getTime() : NaN;
  const isDue = (boundary: number) => boundary <= now && boundary > (show.lastSyncedAt || 0);
  // #1237 : synchronisée le jour de la sortie, la série garde l'épisode du jour comme prochain épisode. Elle est
  // relue une fois le lendemain, sinon elle attendrait la sortie suivante pour retrouver sa place dans À venir.
  const pointerExpiry = new Date(midnight(show.nextEpisodeToAir?.air_date));
  pointerExpiry.setDate(pointerExpiry.getDate() + 1);
  return isDue(pointerExpiry.getTime())
    || [show.nextEpisodeToAir?.air_date, ...Object.values(show.seasonProgress || {}).flatMap(proof => Object.values(proof.episode_air_dates || {}))]
      .some(date => isDue(midnight(date)));
}

/** Métadonnées publiques compactes conservées lorsque seasonsCache est supprimé. */
export function buildSeasonProgressEvidence(seasons: readonly SeasonEvidence[], ended: boolean, today = new Date().toLocaleDateString('sv-SE')): Record<string, ConfirmedSeasonEvidence> {
  const lastSeason = seasons.reduce((maximum, season) => Math.max(maximum, season.season_number), 0);
  return Object.fromEntries(seasons.map(season => {
    const last = (season.episodes || []).reduce<EpisodeEvidence | null>((latest, episode) =>
      Number(episode.episode_number) > Number(latest?.episode_number || 0) ? episode : latest, null);
    const total = typeof season.episode_count === 'number' && Number.isInteger(season.episode_count) && season.episode_count > 0 && season.episode_count <= 10_000 ? season.episode_count : null;
    const known = Math.max(total || 0, last?.episode_number || 0);
    const datedFinale = last?.episode_type === 'finale' && /^\d{4}-\d{2}-\d{2}$/.test(last.air_date || '') && Number(last.episode_number) >= known;
    const confirmed = total !== null && (total > 1 || ended || season.season_number < lastSeason || last?.episode_type === 'finale');
    return [String(season.season_number), {
      total_evidence_version: 5, total_checked_at: Date.now(),
      ...(season.episodes?.length ? { aired_episodes_in_season: season.episodes.filter(episode => episode.air_date && episode.air_date <= today).length,
        episode_air_dates: Object.fromEntries(season.episodes.filter(episode => Number(episode.episode_number) > 0).map(episode => [String(episode.episode_number), episode.air_date || null])) } : {}),
      season_number: season.season_number, episode_count: confirmed ? total : null, known_episodes_in_season: known,
      last_season_number: lastSeason,
      season_total_unknown: !confirmed && !datedFinale,
      last_known_episode_type: last?.episode_type || null,
      last_known_episode_air_date: last?.air_date || null,
    } satisfies ConfirmedSeasonEvidence];
  }));
}
