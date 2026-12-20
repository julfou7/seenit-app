import type { ProgrammedItem } from '../downloads/programmedCalendar';

/**
 * #908 : Sonarr (TVDB) connaît parfois les épisodes à venir d'une saison et leurs dates avant TMDB (retour terrain du
 * 08/11, Harry Potter). Sous le réglage Téléchargements, la fiche complète la saison avec les épisodes Sonarr de la
 * série exacte : rapprochement par TMDB ID, sinon par le TVDB ID du pont TMDB → TVDB, puis saison et numéro, jamais
 * par le titre. Les épisodes connus de TMDB priment toujours ; un épisode Sonarr reste marqué comme tel.
 */
export const SONARR_UNTITLED_EPISODE = 'Titre à venir';

export type SonarrUpcomingEpisode = { episode_number: number; name: string; air_date: string; still_path: null; seenitSource: 'sonarr' };
export type SonarrSeries = { tmdbId?: number | null; tvdbId?: number | null };

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
};

/** Jour local `AAAA-MM-JJ` d'une date Sonarr (un jour seul reste tel quel), comme les dates TMDB des épisodes. */
function airDay(date: string | undefined): string | null {
  if (!date) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const time = Date.parse(date);
  if (!Number.isFinite(time)) return null;
  const local = new Date(time);
  return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
}

function sameSeries(item: Extract<ProgrammedItem, { kind: 'episode' }>, series: SonarrSeries): boolean {
  const tmdbId = positive(series.tmdbId), tvdbId = positive(series.tvdbId);
  const itemTmdb = positive(item.tmdbId), itemTvdb = positive(item.tvdbId);
  // Un TMDB ID Sonarr différent désigne une autre série, même si le TVDB ID coïncide.
  if (itemTmdb) return itemTmdb === tmdbId;
  return Boolean(itemTvdb && tvdbId && itemTvdb === tvdbId);
}

/** Épisodes Sonarr à venir (hors `wanted`) et datés de la série exacte, par saison (saisons > 0), triés par numéro, sans doublon. */
export function sonarrUpcomingBySeason(items: readonly ProgrammedItem[] | null | undefined, series: SonarrSeries): Map<number, SonarrUpcomingEpisode[]> {
  const bySeason = new Map<number, Map<number, SonarrUpcomingEpisode>>();
  for (const item of items || []) {
    // Un épisode `wanted` (wanted/missing) est déjà sorti : la fiche ne complète que les épisodes à venir.
    if (item.kind !== 'episode' || item.wanted || !sameSeries(item, series)) continue;
    const season = positive(item.season), episode = positive(item.episode), day = airDay(item.date);
    if (!season || !episode || !day) continue;
    const episodes = bySeason.get(season) || new Map<number, SonarrUpcomingEpisode>();
    if (!episodes.has(episode)) episodes.set(episode, { episode_number: episode, name: SONARR_UNTITLED_EPISODE, air_date: day, still_path: null, seenitSource: 'sonarr' });
    bySeason.set(season, episodes);
  }
  return new Map([...bySeason].map(([season, episodes]) => [season, [...episodes.values()].sort((a, b) => a.episode_number - b.episode_number)]));
}

/** Liste d'épisodes de la saison : ceux de TMDB d'abord (ils priment), complétés des seuls numéros que TMDB n'a pas. */
export function mergeSonarrEpisodes<T extends { episode_number: number }>(tmdbEpisodes: readonly T[] | null | undefined, sonarr: readonly SonarrUpcomingEpisode[] | undefined): Array<T | SonarrUpcomingEpisode> | null {
  if (!sonarr?.length) return tmdbEpisodes ? [...tmdbEpisodes] : null;
  const known = new Set((tmdbEpisodes || []).map(episode => episode.episode_number));
  const added = sonarr.filter(episode => !known.has(episode.episode_number));
  if (!added.length) return tmdbEpisodes ? [...tmdbEpisodes] : null;
  return [...(tmdbEpisodes || []), ...added].sort((a, b) => a.episode_number - b.episode_number);
}

/** Saisons de la fiche : celles de TMDB, plus une saison annoncée pour chaque saison que seul Sonarr connaît. */
export function withSonarrSeasons<T extends { season_number: number }>(tmdbSeasons: readonly T[], sonarr: ReadonlyMap<number, readonly SonarrUpcomingEpisode[]>): Array<T | { season_number: number; episode_count: 0; air_date: string | null; seenitSource: 'sonarr' }> {
  const known = new Set(tmdbSeasons.map(season => season.season_number));
  const added = [...sonarr].filter(([season]) => !known.has(season)).map(([season, episodes]) => ({ season_number: season, episode_count: 0 as const, air_date: episodes[0]?.air_date || null, seenitSource: 'sonarr' as const }));
  if (!added.length) return [...tmdbSeasons];
  return [...tmdbSeasons, ...added].sort((a, b) => a.season_number - b.season_number);
}
