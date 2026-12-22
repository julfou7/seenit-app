import { create } from 'zustand';
import { useDownloadConfigStore } from './downloadConfigStore';
import { executeGet, cleanUrl } from '../services/sonarrRadarr';
import { checkPlexAvailability, PlexMediaInfo } from '../features/plex/plexAvailability';
import { hasStalePlexEpisodeCoverage } from '../features/plex/plexSeriesCoverage';
import { isDownloadFeatureEnabled } from '../features/downloads/downloadFeatureVisibility';
import { episodePresenceKey } from '../features/downloads/episodePresenceKey';

/** Champs d'un épisode Sonarr lus par la présence (#879, typés au lieu de `any`). */
type SonarrEpisodeLike = { seasonNumber: number; episodeNumber: number; hasFile?: boolean; monitored?: boolean };
type RadarrMovieLike = { id?: number; tmdbId?: number | string; imdbId?: string; hasFile?: boolean; monitored?: boolean };
type SonarrSeriesLike = { id?: number; tvdbId?: number | string; tmdbId?: number | string; imdbId?: string; monitored?: boolean };
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../lib/firebase';

export interface MediaPresenceData {
  loading: boolean;
  hasFile: boolean;
  radarrHasFile?: boolean;
  sonarrHasFile?: boolean;
  seasonsHasFile: Record<number, boolean>;
  episodesHasFile: Record<string, boolean>;
  /** #879 — épisodes surveillés dans Sonarr (programmés), même clé « saison x épisode ». */
  episodesMonitored?: Record<string, boolean>;
  /** Maquette DlFilm — film surveillé par Radarr sans fichier : programmé pour sa sortie. */
  radarrMonitored?: boolean;
  /**
   * Retour terrain du 10/11 (SEENIT-DOWNLOAD-023) : film présent dans Radarr, non surveillé et sans fichier —
   * « À décider ». La fiche le dit, comme un film programmé ; `radarrMovieId` sert au retrait (même serveur).
   */
  radarrUndecided?: boolean;
  radarrMovieId?: number;
  plexInfo?: PlexMediaInfo;
  lastChecked: number;
}

interface MediaPresenceStore {
  presenceCache: Record<string, MediaPresenceData>;
  radarrMoviesCache: { data: RadarrMovieLike[]; timestamp: number; scopeKey: string } | null;
  sonarrSeriesCache: { data: SonarrSeriesLike[]; timestamp: number; scopeKey: string } | null;

  getPresence: (tmdbId?: number | string, mediaType?: 'movie' | 'tv', title?: string) => MediaPresenceData | undefined;

  checkPresence: (params: {
    tmdbId?: number | string;
    tvdbId?: number | string;
    imdbId?: string;
    title?: string;
    originalTitle?: string;
    year?: number | string;
    mediaType: 'movie' | 'tv';
    forceRefresh?: boolean;
    refreshPlexServers?: boolean;
  }) => Promise<MediaPresenceData>;
}

let mediaPresenceEpoch = 0;

function getDownloadPresenceScope(): string {
  const config = useDownloadConfigStore.getState();
  if (!isDownloadFeatureEnabled(config)) return 'downloads-hidden';
  return `${cleanUrl(config.radarrUrl)}|${cleanUrl(config.sonarrUrl)}`;
}

export const useMediaPresenceStore = create<MediaPresenceStore>((set, get) => ({
  presenceCache: {},
  radarrMoviesCache: null,
  sonarrSeriesCache: null,

  getPresence: (tmdbId, mediaType = 'movie', title) => {
    if (!tmdbId) return undefined;
    const configScope = getDownloadPresenceScope();
    const key = `${auth.currentUser?.uid || 'signed-out'}|${configScope}|${mediaType}:${tmdbId}`;
    return get().presenceCache[key];
  },

  checkPresence: async (params) => {
    const {
      tmdbId,
      tvdbId,
      imdbId,
      title = '',
      originalTitle,
      year,
      mediaType,
      forceRefresh = false,
      refreshPlexServers = false
    } = params;

    const config = useDownloadConfigStore.getState();
    const downloadsEnabled = isDownloadFeatureEnabled(config);
    const requestEpoch = mediaPresenceEpoch;
    const requestUid = auth.currentUser?.uid || null;
    const configScope = downloadsEnabled
      ? `${cleanUrl(config.radarrUrl)}|${cleanUrl(config.sonarrUrl)}`
      : 'downloads-hidden';
    const canonicalId = tmdbId || tvdbId || imdbId || 'sans-identifiant';
    const cacheKey = `${requestUid || 'signed-out'}|${configScope}|${mediaType}:${canonicalId}`;
    const now = Date.now();
    const existing = get().presenceCache[cacheKey];

    if (canonicalId === 'sans-identifiant') {
      return {
        loading: false,
        hasFile: false,
        seasonsHasFile: {},
        episodesHasFile: {},
        lastChecked: now
      };
    }

    if (!forceRefresh && existing) {
      const ttl = (existing.hasFile || existing.plexInfo?.available) ? 5 * 60 * 1000 : 30 * 1000;
      if (now - existing.lastChecked < ttl) {
        return existing;
      }
    }

    if (!existing) {
      set((state) => ({
        presenceCache: {
          ...state.presenceCache,
          [cacheKey]: {
            loading: true,
            hasFile: false,
            seasonsHasFile: {},
            episodesHasFile: {},
            lastChecked: now
          }
        }
      }));
    }

    const plexPromise = checkPlexAvailability({
      tmdbId,
      tvdbId,
      imdbId,
      title,
      originalTitle,
      year,
      mediaType,
      forceRefresh,
      refreshServers: refreshPlexServers,
      networkMode: 'active'
    }).catch(() => ({ available: false, lastChecked: now } as PlexMediaInfo));

    let radarrHasFile = false;
    let radarrMonitored = false;
    let radarrUndecided = false;
    let radarrMovieId: number | undefined;
    let sonarrHasFile = false;
    const seasonsHasFile: Record<number, boolean> = {};
    const episodesHasFile: Record<string, boolean> = {};
    const episodesMonitored: Record<string, boolean> = {};

    if (downloadsEnabled && mediaType === 'movie' && config.radarrUrl && config.radarrApiKey) {
      try {
        const radarrBase = cleanUrl(config.radarrUrl);
        const headers = { 'X-Api-Key': config.radarrApiKey, 'Accept': 'application/json' };

        const radarrScopeKey = `${requestUid}|${cleanUrl(config.radarrUrl)}|${config.radarrApiKey}`;
        let moviesList = get().radarrMoviesCache?.scopeKey === radarrScopeKey ? get().radarrMoviesCache?.data || [] : [];
        const isCacheValid = get().radarrMoviesCache?.scopeKey === radarrScopeKey
          && (now - get().radarrMoviesCache!.timestamp < 30 * 1000);

        if (forceRefresh || !isCacheValid || moviesList.length === 0) {
          moviesList = await executeGet(`${radarrBase}/api/v3/movie`, headers).catch(() => []);
          if (Array.isArray(moviesList) && requestEpoch === mediaPresenceEpoch && auth.currentUser?.uid === requestUid) {
            set({ radarrMoviesCache: { data: moviesList, timestamp: now, scopeKey: radarrScopeKey } });
          }
        }

        if (Array.isArray(moviesList)) {
          const match = moviesList.find((m: RadarrMovieLike) => {
            if (tmdbId && m.tmdbId && Number(m.tmdbId) === Number(tmdbId)) return true;
            if (imdbId && m.imdbId && String(m.imdbId).toLowerCase() === String(imdbId).toLowerCase()) return true;
            return false;
          });

          if (match) {
            radarrHasFile = !!match.hasFile;
            radarrMonitored = match.monitored === true && !match.hasFile;
            radarrUndecided = match.monitored !== true && !match.hasFile;
            radarrMovieId = Number(match.id) > 0 ? Number(match.id) : undefined;
          }
        }
      } catch {
        // Présence Radarr inconnue : le média reste « non présent », sans bruit dans la console.
      }
    }

    if (downloadsEnabled && mediaType === 'tv' && config.sonarrUrl && config.sonarrApiKey) {
      try {
        const sonarrBase = cleanUrl(config.sonarrUrl);
        const headers = { 'X-Api-Key': config.sonarrApiKey, 'Accept': 'application/json' };

        const sonarrScopeKey = `${requestUid}|${cleanUrl(config.sonarrUrl)}|${config.sonarrApiKey}`;
        let seriesList = get().sonarrSeriesCache?.scopeKey === sonarrScopeKey ? get().sonarrSeriesCache?.data || [] : [];
        const isCacheValid = get().sonarrSeriesCache?.scopeKey === sonarrScopeKey
          && (now - get().sonarrSeriesCache!.timestamp < 30 * 1000);

        if (forceRefresh || !isCacheValid || seriesList.length === 0) {
          seriesList = await executeGet(`${sonarrBase}/api/v3/series`, headers).catch(() => []);
          if (Array.isArray(seriesList) && requestEpoch === mediaPresenceEpoch && auth.currentUser?.uid === requestUid) {
            set({ sonarrSeriesCache: { data: seriesList, timestamp: now, scopeKey: sonarrScopeKey } });
          }
        }

        if (Array.isArray(seriesList)) {
          const match = seriesList.find((s: SonarrSeriesLike) => {
            if (tvdbId && s.tvdbId && Number(s.tvdbId) === Number(tvdbId)) return true;
            if (tmdbId && s.tmdbId && Number(s.tmdbId) === Number(tmdbId)) return true;
            if (imdbId && s.imdbId && String(s.imdbId).toLowerCase() === String(imdbId).toLowerCase()) return true;
            return false;
          });

          if (match && match.id) {
            const episodes: SonarrEpisodeLike[] = await executeGet(`${sonarrBase}/api/v3/episode?seriesId=${match.id}`, headers).catch(() => []);
            if (Array.isArray(episodes) && episodes.length > 0) {
              const episodesBySeason: Record<number, SonarrEpisodeLike[]> = {};

              episodes.forEach((ep) => {
                const sNum = ep.seasonNumber;
                const eNum = ep.episodeNumber;
                episodesHasFile[episodePresenceKey(sNum, eNum)] = !!ep.hasFile;
                // Programmé seulement si Sonarr récupérera vraiment l'épisode : série ET épisode surveillés.
                episodesMonitored[episodePresenceKey(sNum, eNum)] = ep.monitored === true && match.monitored !== false;

                if (sNum > 0) {
                  if (!episodesBySeason[sNum]) episodesBySeason[sNum] = [];
                  episodesBySeason[sNum].push(ep);
                }
              });

              Object.entries(episodesBySeason).forEach(([sNumStr, epList]) => {
                const sNum = Number(sNumStr);
                if (epList.length > 0) {
                  seasonsHasFile[sNum] = epList.every((ep) => ep.hasFile === true);
                }
              });

              const allMainEps = episodes.filter((ep) => ep.seasonNumber > 0);
              if (allMainEps.length > 0) {
                sonarrHasFile = allMainEps.every((ep) => ep.hasFile === true);
              }
            }
          }
        }
      } catch {
        // Présence Sonarr inconnue : le média reste « non présent », sans bruit dans la console.
      }
    }

    let plexInfo = await plexPromise;
    // #1207 : un épisode arrivé après la dernière lecture de couverture ne doit pas masquer Plex pendant 24 h.
    if (downloadsEnabled && mediaType === 'tv' && !forceRefresh && hasStalePlexEpisodeCoverage(plexInfo, episodesHasFile, Date.now())) {
      const staleInfo = plexInfo;
      plexInfo = await checkPlexAvailability({
        tmdbId, tvdbId, imdbId, title, originalTitle, year, mediaType, forceRefresh: true, networkMode: 'active'
      }).catch(() => staleInfo);
    }

    const finalData: MediaPresenceData = {
      loading: false,
      hasFile: (downloadsEnabled && (radarrHasFile || sonarrHasFile)) || !!plexInfo.available,
      radarrHasFile: downloadsEnabled ? radarrHasFile : false,
      sonarrHasFile: downloadsEnabled ? sonarrHasFile : false,
      seasonsHasFile: downloadsEnabled ? seasonsHasFile : {},
      episodesHasFile: downloadsEnabled ? episodesHasFile : {},
      episodesMonitored: downloadsEnabled ? episodesMonitored : {},
      radarrMonitored: downloadsEnabled ? radarrMonitored : false,
      radarrUndecided: downloadsEnabled ? radarrUndecided : false,
      ...(downloadsEnabled && radarrMovieId ? { radarrMovieId } : {}),
      plexInfo,
      lastChecked: now
    };

    if (requestEpoch !== mediaPresenceEpoch || auth.currentUser?.uid !== requestUid) {
      return {
        loading: false,
        hasFile: false,
        seasonsHasFile: {},
        episodesHasFile: {},
        lastChecked: Date.now()
      };
    }

    set((state) => ({
      presenceCache: {
        ...state.presenceCache,
        [cacheKey]: finalData
      }
    }));

    return finalData;
  }
}));

/**
 * Retour terrain du 08/11 (« Le Chat Chapeauté ») : un lancement pendant la vérification de présence était
 * refusé par un toast « réessaie » tronqué, et rien ne partait. Le lancement attend désormais la fin de la
 * vérification : renvoie la présence vérifiée, ou `null` si Plex, Radarr ou Sonarr n'ont pas répondu à temps
 * (rien n'est alors lancé, un fichier présent n'est jamais remplacé).
 */
export function waitForSettledPresence(tmdbId: number | string, mediaType: 'movie' | 'tv', timeoutMs = 20_000): Promise<MediaPresenceData | null> {
  const read = () => useMediaPresenceStore.getState().getPresence(tmdbId, mediaType);
  const current = read();
  if (current && !current.loading) return Promise.resolve(current);
  return new Promise(resolve => {
    let unsubscribe = () => {};
    const timer = setTimeout(() => { unsubscribe(); resolve(null); }, timeoutMs);
    unsubscribe = useMediaPresenceStore.subscribe(() => {
      const next = read();
      if (!next || next.loading) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(next);
    });
  });
}

function resetMediaPresenceState() {
  mediaPresenceEpoch += 1;
  useMediaPresenceStore.setState({
    presenceCache: {},
    radarrMoviesCache: null,
    sonarrSeriesCache: null
  });
}

if (typeof window !== 'undefined') {
  onAuthStateChanged(auth, resetMediaPresenceState);

  useDownloadConfigStore.subscribe((state, previousState) => {
    if (isDownloadFeatureEnabled(state) !== isDownloadFeatureEnabled(previousState)) {
      resetMediaPresenceState();
    }
  });
}
