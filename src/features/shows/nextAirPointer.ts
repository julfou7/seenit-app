import type { Show, UpcomingEpisodePointer } from '../../types.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type DatedEpisode = UpcomingEpisodePointer & { season_number: number; episode_number: number; air_date: string };

/** Épisodes vus au format « 1x3 », quelle que soit l'écriture enregistrée (« 1x3 », « S1E3 »). */
export function seenEpisodeKeys(show: Pick<Show, 'seenEpisodes'>): Set<string> {
  return new Set((show.seenEpisodes || []).flatMap(key => {
    const match = /^(?:s\s*)?(\d+)\s*(?:x|e)\s*(\d+)$/i.exec(key.trim());
    return match ? [`${Number(match[1])}x${Number(match[2])}`] : [];
  }));
}

function datedPointer(pointer: UpcomingEpisodePointer | null | undefined): DatedEpisode | null {
  const season = Number(pointer?.season_number), episode = Number(pointer?.episode_number), date = pointer?.air_date;
  if (!Number.isInteger(season) || season < 1 || !Number.isInteger(episode) || episode < 1) return null;
  return typeof date === 'string' && ISO_DATE.test(date) ? { ...pointer, season_number: season, episode_number: episode, air_date: date } : null;
}

/**
 * Prochain épisode d'une série (#1237) : celui enregistré tant qu'il n'est ni passé ni déjà vu. Synchronisé le jour
 * d'une sortie, il reste sur l'épisode du jour ; la suite est alors lue dans les dates connues de la saison, sans
 * rien inventer. Sinon la série disparaissait d'À venir jusqu'à la sortie suivante.
 */
export function resolveNextEpisodeToAir(show: Pick<Show, 'nextEpisodeToAir' | 'seasonProgress' | 'seenEpisodes'>, today: string): DatedEpisode | null {
  const seen = seenEpisodeKeys(show);
  const isAhead = (episode: DatedEpisode) => episode.air_date >= today && !seen.has(`${episode.season_number}x${episode.episode_number}`);
  const stored = datedPointer(show.nextEpisodeToAir);
  if (stored && isAhead(stored)) return stored;
  return Object.entries(show.seasonProgress || {})
    .flatMap(([season, proof]) => Object.entries(proof?.episode_air_dates || {})
      .map(([episode, air_date]) => datedPointer({ season_number: Number(season), episode_number: Number(episode), air_date })))
    .filter((episode): episode is DatedEpisode => episode !== null && isAhead(episode))
    .sort((a, b) => a.air_date.localeCompare(b.air_date) || a.season_number - b.season_number || a.episode_number - b.episode_number)[0] || null;
}
