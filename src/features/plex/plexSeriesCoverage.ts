import { buildPlexMediaUrl } from './plexAvailabilityCache.ts';

/**
 * #255 : couverture Plex d'une série, sans requête par épisode.
 *
 * - `none`      : aucune disponibilité connue (rien à afficher) ;
 * - `unknown`   : la série est sur Plex mais le nombre d'épisodes présents n'est pas connu ;
 * - `partial`   : moins d'épisodes présents que d'épisodes déjà diffusés (TMDB, hors spéciaux) ;
 * - `available` : au moins autant d'épisodes que diffusés. Jamais présenté comme « complet » :
 *   Plex compte aussi les spéciaux, le décompte seul ne prouve pas que chaque épisode est là.
 */
export type PlexSeriesCoverageState = 'none' | 'unknown' | 'partial' | 'available';

export interface PlexSeriesCoverage {
  state: PlexSeriesCoverageState;
  label: string | null;
}

interface TmdbSeasonLike { season_number?: number | null; episode_count?: number | null }
interface TmdbShowLike {
  seasons?: readonly TmdbSeasonLike[] | null;
  last_episode_to_air?: { season_number?: number | null; episode_number?: number | null } | null;
}

/** Épisodes déjà diffusés (hors saison 0), ou `null` si TMDB ne permet pas de le savoir. */
export function countAiredEpisodes(show: TmdbShowLike | null | undefined): number | null {
  const last = show?.last_episode_to_air;
  const lastSeason = Number(last?.season_number);
  const lastEpisode = Number(last?.episode_number);
  if (!Number.isInteger(lastSeason) || lastSeason < 1 || !Number.isInteger(lastEpisode) || lastEpisode < 1) return null;
  const seasons = Array.isArray(show?.seasons) ? show.seasons : [];
  let total = 0;
  for (let season = 1; season < lastSeason; season += 1) {
    const count = Number(seasons.find(item => Number(item?.season_number) === season)?.episode_count);
    if (!Number.isInteger(count) || count < 0) return null;
    total += count;
  }
  return total + lastEpisode;
}

const episodesLabel = (count: number) => `${count} épisode${count > 1 ? 's' : ''}`;

export function describePlexSeriesCoverage(
  info: { available?: boolean; episodeCount?: number } | null | undefined,
  airedEpisodes: number | null,
): PlexSeriesCoverage {
  if (!info?.available) return { state: 'none', label: null };
  const count = info.episodeCount;
  if (!Number.isInteger(count) || (count as number) < 0) return { state: 'unknown', label: null };
  const present = count as number;
  if (airedEpisodes !== null && airedEpisodes > 0 && present < airedEpisodes) {
    return { state: 'partial', label: `${present} épisode${present > 1 ? 's' : ''} sur ${airedEpisodes}` };
  }
  return { state: 'available', label: episodesLabel(present) };
}

/** #255 : n'accepte qu'une couverture bien formée ; toute anomalie laisse la couverture inconnue. */
export function readPlexEpisodeCoverage(data: unknown): { episodeCount?: number; episodes?: string[]; episodeKeys?: Record<string, string> } {
  const source = data as { episodeCount?: unknown; episodes?: unknown; episodeKeys?: unknown } | null;
  const count = source?.episodeCount;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return {};
  const episodes = Array.isArray(source?.episodes) && source.episodes.length === count
    && source.episodes.every(value => typeof value === 'string' && /^\d{1,3}:\d{1,4}$/.test(value))
    ? source.episodes as string[]
    : undefined;
  if (!episodes) return { episodeCount: count };
  const episodeKeys = readEpisodeKeys(source?.episodeKeys, episodes);
  return episodeKeys ? { episodeCount: count, episodes, episodeKeys } : { episodeCount: count, episodes };
}

/** #255 : chaque clé doit désigner un épisode présent et chaque valeur un `ratingKey` Plex bien formé. */
function readEpisodeKeys(value: unknown, episodes: readonly string[]): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const present = new Set(episodes);
  const keys: Record<string, string> = {};
  for (const [episode, ratingKey] of Object.entries(value as Record<string, unknown>)) {
    if (!present.has(episode) || typeof ratingKey !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(ratingKey)) return undefined;
    keys[episode] = ratingKey;
  }
  return Object.keys(keys).length > 0 ? keys : undefined;
}

/**
 * #255 : URL Plex de l'épisode précis sur le serveur où la série a été trouvée, ou `null` sans preuve exacte
 * (jamais l'URL de la série à la place de l'épisode).
 */
export function getPlexEpisodeUrl(
  info: { available?: boolean; serverId?: string; episodeKeys?: Record<string, string> } | null | undefined,
  season: number,
  episode: number,
): string | null {
  const ratingKey = info?.available && info.serverId ? info.episodeKeys?.[`${season}:${episode}`] : undefined;
  return ratingKey ? buildPlexMediaUrl(info!.serverId!, ratingKey) : null;
}

/**
 * #255 : couverture d'un épisode précis. `true`/`false` seulement avec la liste exacte du serveur ;
 * `null` quand elle est inconnue (aucune conclusion autorisée).
 */
export function isPlexEpisodePresent(info: { available?: boolean; episodes?: string[] } | null | undefined, season: number, episode: number): boolean | null {
  if (!info?.available || !Array.isArray(info.episodes)) return null;
  return info.episodes.includes(`${season}:${episode}`);
}

/**
 * #255 : une entrée positive de série sans lecture de couverture (reconstruite par la synchro Plex) déclenche
 * une seule vérification réseau, uniquement depuis un parcours autorisé à interroger le réseau (fiche).
 */
export function needsPlexSeriesCoverage(
  cached: { available?: boolean; coverageCheckedAt?: number } | null | undefined,
  mediaType: 'movie' | 'tv',
  networkAllowed: boolean,
): boolean {
  return networkAllowed && mediaType === 'tv' && Boolean(cached?.available) && !Number.isFinite(cached?.coverageCheckedAt);
}

/** #1207 : délai minimal avant de relire une couverture qui contredit Sonarr (Plex peut mettre un moment à scanner). */
export const PLEX_COVERAGE_RECHECK_MS = 2 * 60 * 1000;

/**
 * #1207 : vrai quand Sonarr a le fichier d'un épisode que la couverture Plex en cache dit absent, et que cette
 * couverture date de plus de {@link PLEX_COVERAGE_RECHECK_MS}. La fiche relit alors une fois la couverture
 * au lieu de masquer Plex jusqu'à l'expiration du cache positif (24 h).
 */
export function hasStalePlexEpisodeCoverage(
  info: { available?: boolean; episodes?: string[]; coverageCheckedAt?: number } | null | undefined,
  episodesHasFile: Record<string, boolean> | undefined,
  now: number,
): boolean {
  if (!info?.available || !Array.isArray(info.episodes) || !Number.isFinite(info.coverageCheckedAt)) return false;
  if (now - (info.coverageCheckedAt as number) < PLEX_COVERAGE_RECHECK_MS) return false;
  const onPlex = new Set(info.episodes);
  return Object.entries(episodesHasFile ?? {}).some(([key, hasFile]) => {
    const match = hasFile ? /^(\d+)x(\d+)$/.exec(key) : null;
    return Boolean(match) && !onPlex.has(`${Number(match![1])}:${Number(match![2])}`);
  });
}
