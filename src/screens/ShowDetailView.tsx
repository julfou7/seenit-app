import { arrSyncKey, notifyArrWrite, useArrSnapshot, useArrSyncStore } from '../store/arrSyncStore';
import { mergeSonarrEpisodes, sonarrUpcomingBySeason, withSonarrSeasons } from '../features/shows/sonarrUpcomingEpisodes';
import { resolveCanonicalSeriesBridge } from '../features/downloads/sonarrCanonicalIdentity';
import { DialogLayer } from '../components/ui/DialogLayer';
import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { tmdb, isMovieAtCinema, isMovieUpcoming } from '../features/shows/tmdb';
import { ChevronLeft, Heart, MoreVertical, Play, RefreshCw, RotateCcw, Ban, Trash2, Share2, ArchiveRestore } from 'lucide-react';
import { DownloadMark } from '../components/SeenItLogo';
import { cn, getTodayStr, openExternalUrl } from '../lib/utils';
import { auth } from '../lib/firebase';
import { EpisodeDetailModal } from './EpisodeDetailModal';
import { PersonProfile as PersonDetailModal } from '../components/PersonProfile';
import { TrailerModal } from '../components/TrailerModal';
import { useShowsStore } from '../store/showsStore';
import { useToastStore } from '../store/toastStore';
import { useDownloadConfigStore } from '../store/downloadConfigStore';
import { isDownloadFeatureEnabled } from '../features/downloads/downloadFeatureVisibility';
import { getFormattedProviderLogo, PLEX_LOGO_SVG } from '../utils/providerLogos';
import { originalBroadcasterRow } from '../features/providers/passiveProviderState';
import { openPlexWatchUrl } from '../features/plex/syncPlex';
import { RedditSection } from '../components/community/RedditSection';
import { FriendMediaCard } from '../components/friends/FriendBits';
import { buildRedditMovieSearchQuery } from '../components/community/redditEpisodeSearch';
import { getProviderLinkPresentation } from '../features/providers/providerLink';
import { pickHeroProvider } from '../features/providers/heroProvider';
import { seasonAverages, seasonAveragesView, formatRating, reliableTitleRating } from '../features/shows/detailPlanning';
import { frenchGenres } from '../features/shows/frenchLabels';
import { DetailChip, DetailHero, DetailSynopsis, GoldCta, RoundHeaderButton, WhereToWatchCard, type WhereToWatchProvider } from './mediaDetail/detailUi';
import { CastRows, RelationList, RelationsLoading, ThemesCard } from './mediaDetail/detailSections';
import { SeasonAverageChart, SeasonPanel, SeasonPills, SeriesProgressCard, seasonsOf } from './mediaDetail/seriesSections';
import { MovieEndCard, VerifiedSimilarRail } from './mediaDetail/movieSections';
import type { ShowDetailViewModel } from './mediaDetail/showDetailViewModel';
import { isInactivityArchive } from '../features/shows/seriesRevival';
import { DownloadModeBanner, DownloadModeBar, DownloadModeToggle, isEpisodePickable, isEpisodeProgrammable, seasonModeStates } from './mediaDetail/downloadMode';
import { SeenItRing } from '../components/SeenItLogo';
import { episodeDownloadPresentation } from '../features/downloads/episodeDownloadPresentation';
import type { DownloadQualityChoice } from '../features/downloads/downloadLaunch';
import { episodePresenceKey } from '../features/downloads/episodePresenceKey';
import { MovieDownloadButton, MovieDownloadTrack, MovieUndecidedTrack, type FilmDownloadState } from './mediaDetail/movieDownloadMode';
import { removeRecentImport } from '../features/downloads/recentImports';
import { downloadGroup } from '../features/downloads/downloadGroups';
import { availabilityHint } from '../features/downloads/downloadAvailability';
import { useShellMode } from '../features/navigation/desktopShell';
import { seriesAirStatus, type SeriesAirTone } from '../features/shows/seriesAirStatus';

interface ShowDetailViewProps {
  model: ShowDetailViewModel;
}

const DownloadModal = lazy(() => import('../components/DownloadModal').then(module => ({ default: module.DownloadModal })));
// #879 — Page « Version précise » chargée au premier usage (services C411/Sonarr hors du chunk de la fiche).
const PreciseVersionPage = lazy(() => import('./mediaDetail/PreciseVersionPage'));
/** #879 — épisode coché en mode téléchargement ; `future` : à programmer pour sa sortie. */
type PickedEpisode = { season: number; episode: number; future: boolean };

// Retour terrain v1.4.292 : le statut de diffusion redevient une pastille lisible (SEENIT-UX-023).
const AIR_TONE_CLASS: Record<SeriesAirTone, string> = { airing: 'text-emerald-300 shadow-[inset_0_0_0_1px_rgba(52,211,153,0.45)]', renewed: 'text-[#F2C36B] shadow-[inset_0_0_0_1px_rgba(229,169,61,0.5)]', ongoing: 'text-sky-200', ended: 'text-zinc-300', canceled: 'text-rose-300 shadow-[inset_0_0_0_1px_rgba(251,113,133,0.45)]' };

export function formatDuration(minutes?: number | null): string {
  if (!minutes || minutes <= 0) return '';
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours > 0 ? `${hours} h ${String(rest).padStart(2, '0')}` : `${rest} min`;
}

/**
 * SEENIT-UX-019 — Fiches série et film au style du prototype : un seul défilement (plus d'onglets),
 * hero titré en or, carte de progression, saisons en pastilles, Où regarder en lignes, Personnages,
 * relations en frise et « Similaires, et pourquoi » (films). Les actions de cycle de vie restent dans ⋮.
 */
export function ShowDetailView({ model }: ShowDetailViewProps) {
  const { areThemesExpanded, backdropUrl, collectionData, collectionLoading, originBroadcaster, downloadTargetEpisode, downloadTargetSeason, dropShow, effectiveTmdbId, epStatus, expandedSeason, followShow, handleAnimatedBack, handleDeleteShow, handleShare, handleSyncSingle, handleWatchNextEpisode, hasSeenMedia, hasTrailer, isDownloadModalOpen, isExiting, isRefreshingPlex, isSeries, isSyncingSingle, isSynopsisExpanded, isUnreleased, keywords, loadSeason, mainScrollRef, nextEp, onShowClick, openEpisodeModal, openPersonModal, plexMediaInfo, posterPath, providers, providersFailed, ratingInfo, refreshPlexAvailability, releaseYear, remainingTimeMinutes, requestedMediaKey, restoreShow, resumeShow, rewatchShow, seasonsCache, seenCount, selectedEpisode, selectedPersonId, setAreThemesExpanded, setDownloadTargetEpisode, setDownloadTargetSeason, setIsDownloadModalOpen, setIsSynopsisExpanded, setSeasonsCache, setSelectedEpisode, setSelectedPersonId, setShowMenu, setTrailerModalVideos, show, showMenu, showToast, sortedProviders, title, tmdbDetails, toggleEpisodeSeen, toggleFavorite, toggleMovieSeen, togglePlanToWatchMovie, toggleSeasonSeen, totalEpisodes, trailerModalVideos, universeData, userPlatforms, ytVideos } = model;
  const libraryShows = useShowsStore(state => state.shows);
  const downloadsEnabled = useDownloadConfigStore(isDownloadFeatureEnabled);
  const desktopShell = useShellMode() === 'desktop';
  const movieAvailable = !isSeries && Boolean(model.presence.radarrHasFile || model.presence.plexInfo?.available);
  const redditVisibleTitle = tmdbDetails?.name || tmdbDetails?.title || show?.title || '';
  const redditMovieOriginalTitle = tmdbDetails?.original_title || show?.originalTitle || null;
  const isAtCinema = !isSeries && (isMovieAtCinema(tmdbDetails) || isMovieAtCinema(show));
  const isUpcomingMovie = !isSeries && !isAtCinema && (isMovieUpcoming(tmdbDetails) || isMovieUpcoming(show));
  const redditMovieQuery = buildRedditMovieSearchQuery({ movieTitle: redditVisibleTitle, originalMovieTitle: redditMovieOriginalTitle });
  const resolveRedditMovieQuery = async () => {
    if (isSeries || !effectiveTmdbId) return redditMovieQuery;
    const englishTitleResult = await tmdb.getEnglishMediaTitle(Number(effectiveTmdbId), 'movie');
    return buildRedditMovieSearchQuery({ movieTitle: redditVisibleTitle, communityMovieTitle: englishTitleResult.ok ? englishTitleResult.value : null, originalMovieTitle: redditMovieOriginalTitle });
  };

  const tmdbSeasons = useMemo(() => seasonsOf(tmdbDetails), [tmdbDetails]);
  // #908 : sous Téléchargements, les épisodes à venir que Sonarr connaît avant TMDB complètent la série exacte (TMDB prime).
  const programmedItems = useArrSnapshot()?.programmed?.items;
  // Fiche ouverte sans passer par Téléchargements : relire le calendrier Sonarr s'il manque ou date (> 5 min).
  useEffect(() => { if (isSeries && downloadsEnabled) void useArrSyncStore.getState().sync({ maxAgeMs: 5 * 60_000 }); }, [isSeries, downloadsEnabled]);
  const sonarrUpcoming = useMemo(() => isSeries && downloadsEnabled ? sonarrUpcomingBySeason(programmedItems, { tmdbId: Number(effectiveTmdbId), tvdbId: resolveCanonicalSeriesBridge(effectiveTmdbId, tmdbDetails)?.tvdbId }) : new Map(), [isSeries, downloadsEnabled, programmedItems, effectiveTmdbId, tmdbDetails]);
  const seasons = useMemo(() => withSonarrSeasons(tmdbSeasons, sonarrUpcoming), [tmdbSeasons, sonarrUpcoming]);
  const episodesOf = (season: number) => mergeSonarrEpisodes(seasonsCache[season]?.episodes, sonarrUpcoming.get(season));
  const averages = useMemo(() => seasonAverages(tmdbDetails?.seasons), [tmdbDetails?.seasons]);
  const averagesView = seasonAveragesView(tmdbSeasons.length, averages.length);
  const runtimeFallback = Number(tmdbDetails?.episode_run_time?.[0]) || 45;
  const genres: Array<{ id: number; name: string }> = frenchGenres(tmdbDetails?.genres); // « Reality » → « Téléréalité »
  const year = (tmdbDetails?.first_air_date || tmdbDetails?.release_date || show?.firstAirDate || '').slice(0, 4);
  const rawStatus = isSeries ? (tmdbDetails?.status || show?.status) : null;
  const airStatus = isSeries ? seriesAirStatus(tmdbDetails) : null;
  const lastYear = (tmdbDetails?.last_air_date || '').slice(0, 4);
  const years = isSeries && year && lastYear && lastYear !== year && (rawStatus === 'Ended' || rawStatus === 'Canceled') ? `${year}–${lastYear}` : year;
  const seasonCount = tmdbDetails?.number_of_seasons || seasons.length;
  const metaHead = (isSeries ? [years, seasonCount ? `${seasonCount} saison${seasonCount > 1 ? 's' : ''}` : ''] : [year, formatDuration(tmdbDetails?.runtime)]).filter(Boolean).join(' · ');
  // Retour terrain du 18/11 : les genres du haut de fiche s'ouvrent sur tous les genres et les thèmes secondaires,
  // qui ne sont plus répétés sous le synopsis.
  const genreText = genres.slice(0, 2).map(genre => genre.name).join(', ') || (keywords.length ? 'Thèmes' : '');
  const canOpenThemes = genres.length > 2 || keywords.length > 0;
  const meta = <>{metaHead}{metaHead && genreText ? ' · ' : ''}{canOpenThemes ? <button type="button" data-open-themes onClick={() => setAreThemesExpanded((expanded: boolean) => !expanded)} aria-expanded={areThemesExpanded} aria-controls="detail-themes" aria-label={`${genreText} : ${areThemesExpanded ? 'masquer' : 'voir'} tous les genres et thèmes`} className="relative font-semibold text-zinc-100 underline decoration-dotted decoration-zinc-400 underline-offset-4 before:absolute before:-inset-x-1 before:-inset-y-3 before:content-['']">{genreText}<span aria-hidden="true" className="ml-1 text-[#F2C36B]">{areThemesExpanded ? '▴' : '▾'}</span></button> : genreText}</>;
  // Retour v1.4.301 : une note TMDB sur une poignée de votes n'est pas affichée (« notes insuffisantes »).
  const titleRating = reliableTitleRating(tmdbDetails?.vote_average, tmdbDetails?.vote_count);
  const tmdbRating = titleRating.value !== null ? formatRating(titleRating.value) : null;

  const openPlex = () => { void openPlexWatchUrl(show || { id: show?.id, tmdbId: effectiveTmdbId, imdbId: tmdbDetails?.external_ids?.imdb_id || tmdbDetails?.imdb_id || show?.imdbId, title: (title !== 'Chargement...' ? title : '') || tmdbDetails?.title || tmdbDetails?.name, originalTitle: tmdbDetails?.original_title || tmdbDetails?.original_name || show?.originalTitle, year: releaseYear, mediaType: isSeries ? 'tv' : 'movie' }); };
  const openProvider = (provider: WhereToWatchProvider) => {
    if (provider.isPlex) return openPlex();
    const link = getProviderLinkPresentation({ providerId: provider.provider_id, providerName: provider.provider_name, title, fallbackLink: providers?.link || '#' });
    if (link.url && link.url !== '#') openExternalUrl(link.url);
  };
  // SEENIT-PROVIDER-003 : un seul diffuseur à côté du bouton principal (réglages, sinon Plex).
  const heroProvider: WhereToWatchProvider | undefined = pickHeroProvider<WhereToWatchProvider>(sortedProviders, userPlatforms);
  const providerTile = (provider: WhereToWatchProvider) => {
    const logo = provider.isPlex ? PLEX_LOGO_SVG : getFormattedProviderLogo(provider.logo_path, provider.provider_name);
    return <button type="button" key={`tile-${provider.provider_id}`} onClick={() => openProvider(provider)} aria-label={`Ouvrir ${provider.isPlex ? 'Plex' : provider.provider_name}`} className="w-[52px] h-[52px] shrink-0 rounded-[15px] overflow-hidden bg-zinc-800 shadow-[0_0_0_1px_rgba(255,255,255,0.12)] active:scale-95">{logo ? <img src={logo} alt="" className="w-full h-full object-cover" /> : <span className="text-[12px] font-bold">{provider.provider_name.slice(0, 2)}</span>}</button>;
  };

  const nextKey = isSeries && nextEp ? `${nextEp.season_number}x${nextEp.episode_number}` : null;
  const seriesCta = (() => {
    if (!show) return <GoldCta label="Suivre la série" onClick={followShow} />;
    if (show.status === 'dropped') return <GoldCta label="Reprendre la série" onClick={resumeShow} />;
    // Retour du 27/11 : une série archivée pour inactivité n'est pas finie ; « Revoir » remettrait tout à zéro.
    if (isInactivityArchive(show)) return <GoldCta label={<span className="inline-flex items-center gap-2"><ArchiveRestore size={18} />Désarchiver</span>} sub="Reprendre où tu en étais" ariaLabel="Désarchiver la série" onClick={restoreShow} />;
    if (show.isArchived) return <GoldCta tone="done" label="Revoir la série" onClick={rewatchShow} />;
    if (!epStatus) return <GoldCta tone="done" label="✓ Série à jour" ariaLabel="Série à jour sur la diffusion" />;
    if (epStatus.isUpcoming) return <GoldCta tone="neutral" label={epStatus.label} sub="Ouvrir l’épisode" onClick={handleWatchNextEpisode} />;
    // Le bouton or ouvre le prochain épisode à voir (retour terrain du 03/11) ; le marquage se fait dans sa fiche.
    const code = `S${String(nextEp.season_number).padStart(2, '0')} | E${String(nextEp.episode_number).padStart(2, '0')}`;
    return <GoldCta label={`Voir ${code}`} sub={[nextEp.name, `${nextEp.runtime || runtimeFallback} min`].filter(Boolean).join(' · ')} ariaLabel={`Ouvrir l’épisode ${code}${nextEp.name ? ` : ${nextEp.name}` : ''}`} onClick={handleWatchNextEpisode} />;
  })();

  // #859 : un seul bouton à états pour le film, avec les tuiles diffuseur et Plex comme la série. Suivre,
  // puis Marquer vu (ou « Pas encore sorti »), puis le logo Vu de SeenIt (anneau or + coche, retour terrain
  // du 07/11 : plus de « ✓ Vu · annuler »). Toucher annule toujours le Vu. Ne plus suivre reste dans le menu ⋮.
  const movieFollowed = !isSeries && Boolean(show) && show?.status !== 'dropped';
  const movieCta = (() => {
    if (hasSeenMedia) return <GoldCta tone="done" label={<span data-movie-seen className="inline-flex items-center gap-2"><SeenItRing size={30} />Vu</span>} ariaLabel="Vu, toucher pour annuler" onClick={toggleMovieSeen} />;
    if (!movieFollowed) return <GoldCta label="Suivre le film" onClick={togglePlanToWatchMovie} />;
    if (isUnreleased) return <GoldCta tone="neutral" label="Pas encore sorti" sub="Film suivi" onClick={() => showToast('Ce film n’est pas encore sorti.', 'info')} />;
    return <GoldCta label="Marquer vu" sub="Film suivi" onClick={toggleMovieSeen} />;
  })();

  const selectedSeason = seasons.find(season => season.season_number === expandedSeason) || null;
  const selectedEpisodes = selectedSeason ? episodesOf(selectedSeason.season_number) : null;
  // #879 — Mode téléchargement : la fiche reste propre, la sélection d'épisodes est une surcouche.
  const [downloadMode, setDownloadMode] = useState(false);
  // #879 multi-saison : la sélection est gardée d'une saison à l'autre (clé « saison x épisode »).
  const [picked, setPicked] = useState<Map<string, PickedEpisode>>(() => new Map());
  const [preciseTarget, setPreciseTarget] = useState<{ season: number; episode: number } | null>(null);
  const canUseDownloadMode = isSeries && downloadsEnabled && Boolean(effectiveTmdbId);
  const modeToday = getTodayStr();
  const modeSeason = selectedSeason?.season_number ?? null;
  const episodePresentation = (episode: number, aired: boolean) => episodeDownloadPresentation(episode, aired, Boolean(modeSeason !== null && model.presence.episodesHasFile?.[episodePresenceKey(modeSeason, episode)]), modeSeason !== null ? model.getEpisodeDownload(effectiveTmdbId || undefined, tmdbDetails?.external_ids?.tvdb_id || show?.tvdbId, modeSeason, episode) : null, Boolean(modeSeason !== null && model.presence.episodesMonitored?.[episodePresenceKey(modeSeason, episode)]));
  // Pas de mémorisation : la file en direct (lue par une fonction stable du store) doit être relue à chaque rendu.
  const modeStates = modeSeason === null ? [] : seasonModeStates(selectedEpisodes, episode => Boolean(show?.seenEpisodes?.includes(`${modeSeason}x${episode}`)), episodePresentation, modeToday);
  // Sorti sans fichier : à télécharger maintenant ; à venir non surveillé : à programmer pour sa sortie (bleu).
  const selectableEpisodes = modeStates.filter(entry => isEpisodePickable(entry.state)).map(entry => entry.episode);
  const futureEpisodes = new Set(modeStates.filter(entry => isEpisodeProgrammable(entry.state)).map(entry => entry.episode));
  const activeDownloads = modeStates.filter(entry => entry.state === 'active').length;
  // Retour terrain du 07/11 : entrer dans le mode amène l'épisode où on en est au centre de l'écran, et
  // toucher un segment du bandeau amène sa ligne. La demande reste en attente tant que la ligne n'est pas
  // rendue (saison encore en chargement) et se rejoue à l'arrivée des épisodes ; quitter le mode l'annule.
  const [episodeScroll, setEpisodeScroll] = useState<{ episode: number; id: number } | null>(null);
  const requestEpisodeScroll = (episode: number) => setEpisodeScroll(previous => ({ episode, id: (previous?.id || 0) + 1 }));
  useEffect(() => {
    if (!episodeScroll) return;
    const frame = requestAnimationFrame(() => {
      const row = mainScrollRef.current?.querySelector<HTMLElement>(`[data-episode-row="${episodeScroll.episode}"]`);
      if (!row) return;
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      row.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
      setEpisodeScroll(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [episodeScroll, mainScrollRef, selectedEpisodes]);
  const enterDownloadMode = () => {
    if (!canUseDownloadMode) return;
    const nextInSeason = nextEp && nextEp.season_number === modeSeason ? nextEp.episode_number : null;
    const next = nextInSeason !== null && selectableEpisodes.includes(nextInSeason) ? [nextInSeason] : [];
    setPicked(new Map(next.map(episode => [episodePresenceKey(modeSeason!, episode), { season: modeSeason!, episode, future: futureEpisodes.has(episode) }])));
    setDownloadMode(true);
    const target = nextInSeason ?? selectableEpisodes[0] ?? modeStates.find(entry => entry.state !== 'seen')?.episode;
    if (target !== undefined) requestEpisodeScroll(target);
  };
  const exitDownloadMode = () => { setDownloadMode(false); setPicked(new Map()); setEpisodeScroll(null); };
  const toggleDownloadMode = () => (downloadMode ? exitDownloadMode() : enterDownloadMode());
  const pickedEpisodes = new Set([...picked.values()].filter(entry => entry.season === modeSeason).map(entry => entry.episode));
  const togglePickedEpisode = (episode: number) => { if (modeSeason === null) return; const season = modeSeason; const future = futureEpisodes.has(episode); setPicked(previous => { const next = new Map(previous); const key = episodePresenceKey(season, episode); if (next.has(key)) next.delete(key); else next.set(key, { season, episode, future }); return next; }); };
  const allPicked = selectableEpisodes.length > 0 && selectableEpisodes.every(episode => pickedEpisodes.has(episode));
  const toggleAllHere = () => { if (modeSeason === null) return; const season = modeSeason; setPicked(previous => { const next = new Map(previous); for (const episode of selectableEpisodes) { const key = episodePresenceKey(season, episode); if (allPicked) next.delete(key); else next.set(key, { season, episode, future: futureEpisodes.has(episode) }); } return next; }); };
  const pickSegment = (episode: number) => { if (selectableEpisodes.includes(episode)) togglePickedEpisode(episode); requestEpisodeScroll(episode); };
  // Changer d'onglet ferme le mode comme toute superposition.
  useEffect(() => {
    const close = () => { setDownloadMode(false); setPicked(new Map()); };
    window.addEventListener('app-close-modals', close);
    return () => window.removeEventListener('app-close-modals', close);
  }, []);
  // Maquette DlFilm — mode téléchargement du film : un bouton ⬇ à côté du bouton principal, la barre
  // compacte des séries (1080p / 4K, Version précise) et le suivi du film dans la fiche avec « Annuler ».
  // Un film à venir se programme (bleu) : Radarr le récupère dès sa sortie, sans recherche immédiate.
  const canUseFilmMode = !isSeries && downloadsEnabled && Boolean(effectiveTmdbId);
  const [filmMode, setFilmMode] = useState(false);
  const filmUpcoming = !isSeries && (isUnreleased || isUpcomingMovie);
  const filmItem = model.movieDownload && Number(model.movieDownload.tmdbId) === Number(effectiveTmdbId) ? model.movieDownload : null;
  const filmGroup = filmItem ? downloadGroup(filmItem) : null;
  const filmState: FilmDownloadState = filmMode ? 'mode' : filmGroup === 'active' ? 'active' : filmGroup === 'waiting' ? 'waiting' : !movieAvailable && model.presence.radarrMonitored && filmUpcoming ? 'programmed' : 'idle';
  const filmTrackRef = React.useRef<HTMLDivElement>(null);
  // Retour terrain du 10/11 : un film « À décider » (dans Radarr, non surveillé, sans fichier) est dit sur la fiche.
  const filmUndecided = canUseFilmMode && filmState === 'idle' && !movieAvailable && model.presence.radarrUndecided === true;
  const removeUndecidedFilm = async () => {
    const toast = useToastStore.getState().showToast;
    const media = { tmdbId: Number(effectiveTmdbId), mediaType: 'movie' as const };
    // Revue Codex #938 : portée (compte + serveur Radarr) capturée avant la lecture et revérifiée avant le retrait.
    const scope = arrSyncKey();
    try {
      // Identifiant relu sur le serveur actuel juste avant le retrait (jamais une copie d'un autre serveur).
      const { useMediaPresenceStore } = await import('../store/mediaPresenceStore');
      const fresh = await useMediaPresenceStore.getState().checkPresence({ tmdbId: effectiveTmdbId, mediaType: 'movie', forceRefresh: true });
      const arrId = Number(fresh?.radarrMovieId);
      if (!fresh?.radarrUndecided || !(arrId > 0)) { notifyArrWrite(media); return; }
      if (arrSyncKey() !== scope) { toast({ title, action: 'La configuration a changé : rien n’a été retiré.', posterPath: show?.posterPath, media }, 'info'); notifyArrWrite(media); return; }
      await removeRecentImport(useDownloadConfigStore.getState(), { kind: 'movie', key: `m${arrId}`, arrId, tmdbId: media.tmdbId, title, date: 0 });
      notifyArrWrite(media);
      toast({ title, action: 'Retiré de Radarr', posterPath: show?.posterPath, media }, 'info');
    } catch (error: unknown) {
      toast({ title, action: error instanceof Error && error.message ? error.message : 'Retrait impossible. Réessaie.', posterPath: show?.posterPath, media }, 'error');
    }
  };
  useEffect(() => {
    const close = () => setFilmMode(false);
    window.addEventListener('app-close-modals', close);
    return () => window.removeEventListener('app-close-modals', close);
  }, []);
  // Présence confirmée (Plex ou Radarr) pendant que la barre est ouverte : le mode se ferme, rien ne part.
  useEffect(() => { if (movieAvailable) setFilmMode(false); }, [movieAvailable]);
  const pressFilmButton = () => {
    if (filmState === 'idle' || filmState === 'mode') { setFilmMode(!filmMode); return; }
    filmTrackRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  /**
   * Retour terrain du 08/11 : un lancement pendant la vérification Plex/Radarr/Sonarr l'attend en silence
   * (un seul toast par lancement) au lieu d'être refusé ; `null` si personne n'a répondu, et rien n'est lancé.
   */
  const settledPresence = async (mediaType: 'movie' | 'tv') => {
    if (!model.presence.loading) return model.presence;
    const { waitForSettledPresence } = await import('../store/mediaPresenceStore');
    const presence = await waitForSettledPresence(effectiveTmdbId!, mediaType);
    if (!presence) useToastStore.getState().showToast({ title, action: 'Vérification impossible, réessaie.', posterPath: show?.posterPath }, 'error');
    return presence;
  };
  /** SEENIT-DOWNLOAD-025 : programmer sa sortie, c'est aussi demander le téléchargement : le titre entre dans le suivi. */
  const followProgrammed = (mediaType: 'movie' | 'tv') => void import('../features/shows/followDownloadedMedia')
    .then(({ followDownloadedMedia }) => followDownloadedMedia({ mediaType, tmdbId: effectiveTmdbId || undefined, title, posterPath: show?.posterPath })).catch(() => undefined);
  const launchFilm = async (quality: DownloadQualityChoice) => {
    setFilmMode(false);
    if (!effectiveTmdbId) return;
    const qualityLabel = quality === '4k' ? '4K' : '1080p';
    if (!filmUpcoming) {
      // Retour terrain du 02/12 (Jumanji jamais apparu) : la demande est visible dès l'appui, pendant la vérification
      // Plex/Radarr, et ne disparaît jamais sans le dire (`runFilmLaunch`). Même envoi que la popup ensuite.
      const config = useDownloadConfigStore.getState();
      const posterPath = show?.posterPath || tmdbDetails?.poster_path || undefined;
      const notify = (action: string, kind: 'download' | 'success' | 'error' | 'info' = 'download') => useToastStore.getState().showToast({ title, action, posterPath }, kind);
      if (!isDownloadFeatureEnabled(config) || !config.radarrUrl || !config.radarrApiKey) { notify('Configure Radarr dans les réglages des téléchargements.', 'error'); return; }
      const [{ runFilmLaunch }, lifecycle, { launchArrDownload }, { useLiveDownloadStore }] = await Promise.all([
        import('../features/downloads/filmLaunch'), import('../features/downloads/downloadLifecycle'),
        import('../features/downloads/downloadLaunch'), import('../store/liveDownloadStore')]);
      const imdbId = tmdbDetails?.external_ids?.imdb_id || show?.imdbId;
      await runFilmLaunch({
        isBusy: () => Boolean(model.hasActiveDownloadInScope?.({ mediaType: 'movie', tmdbId: Number(effectiveTmdbId) })),
        begin: () => lifecycle.beginDownloadRequest({ title, movieTitle: title, mediaType: 'movie', tmdbId: effectiveTmdbId, imdbId, posterPath,
          downloadClient: 'Radarr', statusText: 'Demande prise en compte • vérification de la disponibilité…', releaseTitle: `${title} • ${qualityLabel}`, quality: qualityLabel }),
        readPresence: async () => {
          const presence = model.presence.loading
            ? await (await import('../store/mediaPresenceStore')).waitForSettledPresence(effectiveTmdbId, 'movie')
            : model.presence;
          return presence && { radarrHasFile: presence.radarrHasFile, plexAvailable: presence.plexInfo?.available, plexServer: presence.plexInfo?.serverName };
        },
        // Revue Codex #1127 : « Annuler » garde la carte en `cancelled` ; seule une demande encore `submitting` part.
        isStillRequested: requestId => useLiveDownloadStore.getState().downloads.some(item => item.id === requestId && item.status === 'submitting'),
        fail: lifecycle.failDownloadRequest,
        dismiss: lifecycle.dismissDownloadRequest,
        notify,
        launch: async requestId => { await launchArrDownload({ config: useDownloadConfigStore.getState(), mediaType: 'movie', title, year: releaseYear || undefined, tmdbId: effectiveTmdbId, imdbId, posterPath, qualityPreference: quality, notify, requestId }); }
      });
      return;
    }
    const presence = await settledPresence('movie');
    if (!presence) return;
    // Comme la popup (alreadyAvailable) : un film déjà présent, même seulement dans Plex, n'est jamais programmé.
    if (presence.radarrHasFile || presence.plexInfo?.available) { useToastStore.getState().showToast({ title, action: 'Déjà disponible : rien n’a été lancé.', posterPath: show?.posterPath }, 'info'); return; }
    if (model.hasActiveDownloadInScope?.({ mediaType: 'movie', tmdbId: Number(effectiveTmdbId) })) { useToastStore.getState().showToast({ title, action: 'Déjà en cours de téléchargement.', posterPath: show?.posterPath }, 'info'); return; }
    const { programArrMovie } = await import('../features/downloads/movieProgramming');
    const outcome = await programArrMovie({ title, tmdbId: effectiveTmdbId, imdbId: tmdbDetails?.external_ids?.imdb_id || show?.imdbId, year: releaseYear ? Number(releaseYear) : undefined, qualityPreference: quality, readConfig: () => useDownloadConfigStore.getState() });
    if (outcome.interrupted) return;
    const toast = useToastStore.getState().showToast;
    if (outcome.failure) { toast({ title, action: outcome.failure, posterPath: show?.posterPath }, 'error'); return; }
    if (outcome.programmed) followProgrammed('movie');
    toast({ title, action: outcome.present ? 'Déjà présent dans Radarr.' : `Programmé pour sa sortie · ${qualityLabel}`, posterPath: show?.posterPath }, outcome.present ? 'info' : 'success');
    // SEENIT-DOWNLOAD-016 : l'état Sonarr/Radarr synchronisé (Programmés) est relu avec la fiche.
    notifyArrWrite();
    void refreshPlexAvailability();
  };
  const cancelFilm = async () => {
    const toast = useToastStore.getState().showToast;
    if (filmState === 'programmed' && effectiveTmdbId) {
      const { unprogramArrMovie } = await import('../features/downloads/movieProgramming');
      const outcome = await unprogramArrMovie({ tmdbId: effectiveTmdbId, readConfig: () => useDownloadConfigStore.getState() });
      if (outcome.interrupted) return;
      toast({ title, action: outcome.done ? 'N’est plus programmé.' : outcome.failure || 'Annulation non confirmée.', posterPath: show?.posterPath }, outcome.done ? 'info' : 'error');
      if (outcome.done) { notifyArrWrite(); void refreshPlexAvailability(); }
      return;
    }
    if (!filmItem) return;
    const removed = Boolean(await model.removeMovieDownload?.(filmItem));
    toast({ title, action: removed ? (filmState === 'waiting' ? 'Attente annulée.' : 'Téléchargement annulé.') : 'Annulation non confirmée.', posterPath: show?.posterPath }, removed ? 'info' : 'error');
  };
  const [filmPrecise, setFilmPrecise] = useState(false);

  const episodeCode = (season: number, episode: number) => `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
  const pickedList = [...picked.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
  const pickedSeasons = new Set(pickedList.map(entry => entry.season)).size;
  // Retour terrain du 16/11 : une saison où rien ne se coche (tout est déjà là ou programmé) le dit au lieu d'inviter à cocher.
  const nothingToPick = !pickedList.length && modeStates.length > 0 && !selectableEpisodes.length;
  // Revue Codex #1075 : des épisodes encore en cours ne font pas une saison « à jour ».
  const activeLeft = modeStates.filter(entry => entry.state === 'active').length;
  const pickedTitle = nothingToPick ? (activeLeft ? `Saison ${modeSeason} en cours` : `Saison ${modeSeason} à jour`) : !pickedList.length ? 'Coche des épisodes' : pickedList.length === 1
    ? `${episodeCode(pickedList[0].season, pickedList[0].episode)} · ${(seasonsCache[pickedList[0].season]?.episodes as Array<{ episode_number: number; name?: string }> | undefined)?.find(entry => entry.episode_number === pickedList[0].episode)?.name || `Épisode ${pickedList[0].episode}`}`
    : `${pickedList.length} épisodes${pickedSeasons > 1 ? ` · ${pickedSeasons} saisons` : ''}`;
  const pickedNow = pickedList.filter(entry => !entry.future);
  const pickedFuture = pickedList.filter(entry => entry.future);
  const bySeason = (entries: PickedEpisode[]) => entries.reduce((groups, entry) => groups.set(entry.season, [...(groups.get(entry.season) || []), entry.episode]), new Map<number, number[]>());
  // Retour terrain du 09/11 : « 6 maintenant · en quelle … » était coupé. Texte court et lisible en entier
  // (« 2 maintenant · 1 à la sortie ») : les boutons 1080p et 4K posent déjà la question de la qualité.
  const pickedDetail = nothingToPick ? (activeLeft ? `${activeLeft} épisode${activeLeft > 1 ? 's' : ''} en téléchargement, rien d’autre à cocher.` : 'Tout est déjà téléchargé ou programmé.') : !pickedList.length ? 'Coche un épisode.'
    : [pickedNow.length ? `${pickedNow.length} maintenant` : '', pickedFuture.length ? `${pickedFuture.length} à la sortie` : ''].filter(Boolean).join(' · ');
  /** Lance les épisodes cochés avec les mêmes gardes que la popup : rien n'est remplacé ni relancé en double. */
  const launchPickedEpisodes = async (quality: DownloadQualityChoice) => {
    if (!pickedList.length || !effectiveTmdbId) return;
    const config = useDownloadConfigStore.getState();
    if (!isDownloadFeatureEnabled(config)) return;
    // Chargé au premier lancement : les services Sonarr restent hors du chunk de la fiche.
    const { launchArrEpisodeBatch } = await import('../features/downloads/downloadLaunch');
    if (!(config.sonarrUrl && config.sonarrApiKey)) { useToastStore.getState().showToast({ title, action: 'Sonarr n’est pas configuré pour ce média.', posterPath: show?.posterPath }, 'error'); return; }
    const nowCount = pickedNow.length;
    const toDownload = bySeason(pickedNow);
    const toProgram = bySeason(pickedFuture);
    // La barre se ferme avant l'attente éventuelle de la présence : un second appui ne relance rien.
    exitDownloadMode();
    const presence = await settledPresence('tv');
    if (!presence) return;
    const qualityLabel = quality === '4k' ? '4K' : '1080p';
    const single = nowCount === 1 && !pickedFuture.length;
    // Programmation d'abord, attendue : la série n'est jamais ajoutée deux fois en parallèle par le lot immédiat.
    // Portée commune aux deux phases : compte et serveur Sonarr du lancement, relus avant chaque saison.
    const scope = `${auth.currentUser?.uid || ''}\n${config.sonarrUrl}\n${config.sonarrApiKey}`;
    const sameScope = () => { const current = useDownloadConfigStore.getState(); return isDownloadFeatureEnabled(current) && `${auth.currentUser?.uid || ''}\n${current.sonarrUrl}\n${current.sonarrApiKey}` === scope; };
    for (const [season, episodes] of toProgram) { if (!sameScope() || await programPickedEpisodes(season, episodes, quality, nowCount)) return; }
    if (!nowCount) return;
    // Lot mixte : la programmation a déjà résumé « N ajoutés · M programmés » dans son unique toast.
    if (!single && !toProgram.size) useToastStore.getState().showToast({ title, action: `${nowCount} épisode${nowCount > 1 ? 's' : ''} lancé${nowCount > 1 ? 's' : ''} · ${qualityLabel}`, posterPath: show?.posterPath }, 'download');
    // Une saison après l'autre, dans l'ordre ; chaque lot relit compte, gate et serveur avant chaque épisode.
    for (const [season, episodes] of toDownload) {
      if (!sameScope()) return;
      const { interrupted } = await launchArrEpisodeBatch({
      title, year, tmdbId: effectiveTmdbId,
      tvdbId: tmdbDetails?.external_ids?.tvdb_id || show?.tvdbId, imdbId: tmdbDetails?.external_ids?.imdb_id || show?.imdbId,
      posterPath: show?.posterPath || undefined, season, episodes, qualityPreference: quality,
      readConfig: () => useDownloadConfigStore.getState(),
      // Mêmes gardes que la popup : un fichier présent n'est jamais remplacé, pas de double lancement.
      skip: episode => Boolean(presence.episodesHasFile?.[episodePresenceKey(season, episode)]) || Boolean(model.hasActiveDownloadInScope?.({ mediaType: 'tv', tmdbId: Number(effectiveTmdbId), seasonNumber: season, episodeNumber: episode })),
      // Un seul toast par lancement : celui de l'épisode seul, ou le bilan du lot ci-dessus ; la suite est dans Télécharger.
      notify: (episode, action, toastType = 'download') => { if (single) useToastStore.getState().showToast({ title, subtitle: `S${season} | E${episode}`, action, posterPath: show?.posterPath }, toastType); }
      });
      if (interrupted) return;
    }
  };
  /** #879 — Les épisodes à venir cochés en bleu sont surveillés par Sonarr, qui les télécharge à leur sortie. */
  /** Renvoie vrai si la programmation a été interrompue (compte, gate ou serveur changé). */
  const programPickedEpisodes = async (season: number, episodes: number[], quality: DownloadQualityChoice, launchedNow: number): Promise<boolean> => {
    const { programArrEpisodes, programmingSummary } = await import('../features/downloads/episodeProgramming');
    const outcome = await programArrEpisodes({
      title, tmdbId: effectiveTmdbId!, tvdbId: tmdbDetails?.external_ids?.tvdb_id || show?.tvdbId, imdbId: tmdbDetails?.external_ids?.imdb_id || show?.imdbId,
      season, episodes, qualityPreference: quality, readConfig: () => useDownloadConfigStore.getState()
    });
    if (outcome.interrupted) return true;
    // Retour terrain du 08/11 : un seul toast par lancement, qui résume la programmation (et les épisodes
    // lancés en même temps) ; un échec partiel ou un épisode pas encore annoncé y est ajouté, pas empilé.
    const toast = useToastStore.getState().showToast;
    const plural = (count: number, word: string) => `${count > 1 ? 'Épisodes' : 'Épisode'} ${word}`;
    const unannounced = outcome.unannounced.length ? `${plural(outcome.unannounced.length, outcome.unannounced.join(', '))} pas encore annoncé${outcome.unannounced.length > 1 ? 's' : ''}` : '';
    if (!outcome.programmed.length) {
      if (outcome.failure || unannounced) toast({ title, action: outcome.failure || `${unannounced} dans Sonarr : réessaie plus tard.`, posterPath: show?.posterPath }, outcome.failure ? 'error' : 'info');
      return false;
    }
    const single = episodes.length === 1 && !launchedNow;
    const notes = [outcome.failure ? `${plural(outcome.failed.length, outcome.failed.join(', '))} non programmé${outcome.failed.length > 1 ? 's' : ''}` : '', unannounced].filter(Boolean);
    toast({ title, subtitle: single ? `S${season} | E${episodes[0]}` : undefined, action: [single ? `Programmé pour sa sortie · ${quality === '4k' ? '4K' : '1080p'}` : programmingSummary(launchedNow, outcome.programmed.length, quality), ...notes].join(' · '), posterPath: show?.posterPath }, notes.length ? 'info' : 'success');
    // Relit la présence : les épisodes programmés passent en « Programmé ».
    if (outcome.programmed.length) { followProgrammed('tv'); notifyArrWrite(); void refreshPlexAvailability(); }
    return false;
  };
  const openPreciseVersion = () => {
    if (pickedNow.length !== 1 || !effectiveTmdbId) return;
    const target = { season: pickedNow[0].season, episode: pickedNow[0].episode };
    exitDownloadMode();
    setPreciseTarget(target);
  };
  const seasonVideos = selectedSeason ? (seasonsCache[selectedSeason.season_number]?.videos?.results || []).filter((video: { site?: string }) => video.site === 'YouTube') : [];
  const castPayloadKnown = isSeries ? Boolean(tmdbDetails?.aggregate_credits || tmdbDetails?.credits) : Boolean(tmdbDetails?.credits);
  const cast = (tmdbDetails?.aggregate_credits?.cast || tmdbDetails?.credits?.cast || []);
  const collectionIds = useMemo(() => new Set<number>((collectionData?.parts || []).map((part: { id: number }) => Number(part.id))), [collectionData]);
  const relationOpen = (part: { id: number; media_type?: string; title?: string }) => onShowClick && onShowClick(part.id, part.media_type === 'tv' || part.media_type === 'movie' ? part.media_type : part.title ? 'movie' : 'tv');
  const menuItem = 'w-full min-h-[52px] px-3.5 py-2 text-left text-[15.5px] font-bold flex items-center gap-3 active:bg-white/5';
  const menuSub = (text: string) => <span className="block mt-px text-[12.5px] font-medium text-zinc-400">{text}</span>;

  // #467 : sur la PWA grand écran, la fiche passe sur deux colonnes ; le mobile garde son ordre exact.
  const detailLead = <>
      {areThemesExpanded && <ThemesCard genres={genres} keywords={keywords} />}
      {/* #857 : note, âge et bande-annonce en tête, au-dessus du bouton principal (film comme série). */}
      <div className="flex flex-wrap gap-1.5 min-h-7">
        {!tmdbDetails ? <><div className="h-7 w-20 rounded-lg bg-zinc-800/80 animate-pulse" /><div className="h-7 w-14 rounded-lg bg-zinc-800/80 animate-pulse" /></> : <>
          {isAtCinema && <DetailChip className="text-[#F2C36B] shadow-[inset_0_0_0_1px_rgba(229,169,61,0.5)]">🎟 Au cinéma</DetailChip>}
          {isUpcomingMovie && <DetailChip className="text-[#F2C36B]">À venir</DetailChip>}
          {airStatus && <DetailChip className={AIR_TONE_CLASS[airStatus.tone]} aria-label={`Série ${airStatus.label.toLowerCase()}${airStatus.detail ? `, ${airStatus.detail}` : ''}`}><strong>{airStatus.label}</strong>{airStatus.detail && <small className="text-[11px] font-semibold opacity-75">· {airStatus.detail}</small>}</DetailChip>}
          {tmdbRating && <DetailChip>★ {tmdbRating} TMDB</DetailChip>}
          {titleRating.insufficient && <DetailChip className="text-zinc-400">Notes TMDB insuffisantes</DetailChip>}
          <DetailChip className={ratingInfo.colorClass} aria-label={ratingInfo.provenance ? `${ratingInfo.label}, classification ${ratingInfo.provenance}` : ratingInfo.label} title={ratingInfo.provenance ? `${ratingInfo.provenance} · ${ratingInfo.label}` : ratingInfo.label}><strong>{ratingInfo.label}</strong>{ratingInfo.provenance && <small className="text-[9px] font-semibold opacity-65">{ratingInfo.provenance}</small>}</DetailChip>
          {hasTrailer && <button type="button" onClick={() => setTrailerModalVideos(ytVideos)} className="inline-flex h-7 min-h-7 items-center gap-1 rounded-lg bg-[#18181b] px-2.5 text-[12px] font-bold text-zinc-100 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]"><Play size={12} className="fill-current" />Bande-annonce</button>}
        </>}
      </div>
  </>;
  const detailActions = <>
      {isSeries ? <SeriesProgressCard seenCount={seenCount} totalEpisodes={totalEpisodes} remainingMinutes={remainingTimeMinutes} seasons={tmdbSeasons} show={show}>{seriesCta}{heroProvider && providerTile(heroProvider)}{canUseDownloadMode && show && <DownloadModeToggle active={downloadMode} badge={activeDownloads} onToggle={toggleDownloadMode} />}</SeriesProgressCard>
        : <div className="flex gap-2">{movieCta}{heroProvider && providerTile(heroProvider)}{canUseFilmMode && !movieAvailable && <MovieDownloadButton state={filmState} progress={Number(filmItem?.progress) || 0} upcoming={filmUpcoming} onPress={pressFilmButton} />}</div>}
      {!isSeries && !hasSeenMedia && !isUnreleased && !isAtCinema && <MovieEndCard runtime={tmdbDetails?.runtime} />}
      {filmUndecided && <MovieUndecidedTrack onRemove={removeUndecidedFilm} />}
      {/* SEENIT-SOCIAL-001 : où en sont les amis, sans spoiler, et « Recommander à » un ami qui ne l'a pas. */}
      <FriendMediaCard mediaType={isSeries ? 'tv' : 'movie'} tmdbId={effectiveTmdbId} title={title || show?.title || ''} myShow={show} totalEpisodes={isSeries ? totalEpisodes : undefined} posterPath={posterPath || tmdbDetails?.poster_path} />
      {canUseFilmMode && (filmState === 'active' || filmState === 'waiting' || filmState === 'programmed') && <div ref={filmTrackRef}><MovieDownloadTrack state={filmState} quality={filmItem?.quality} progress={Number(filmItem?.progress) || 0} timeleft={filmItem?.timeleft} waitingHint={filmItem ? availabilityHint(filmItem.availability) : undefined} onCancel={cancelFilm} /></div>}
  </>;
  const detailSynopsis = <>
      {tmdbDetails ? <DetailSynopsis text={tmdbDetails.overview || 'Aucun synopsis disponible.'} expanded={isSynopsisExpanded} onToggle={() => setIsSynopsisExpanded(!isSynopsisExpanded)} /> : <div className="space-y-2 animate-pulse" aria-hidden="true"><div className="h-3.5 w-full rounded bg-zinc-800/80" /><div className="h-3.5 w-4/5 rounded bg-zinc-800/80" /></div>}
  </>;
  const detailSeasons = <>
      {isSeries && <>
        {averagesView === 'chart' && <SeasonAverageChart averages={averages} />}
        <SeasonPills seasons={seasons} averages={averagesView === 'tiles' ? averages : undefined} nextKey={nextKey} episodesOf={episodesOf} show={show} selected={expandedSeason} onSelect={season => { if (season !== expandedSeason) void loadSeason(season); }}
          downloading={canUseDownloadMode && downloadMode ? season => Boolean(model.hasActiveDownloadInScope?.({ mediaType: 'tv', tmdbId: Number(effectiveTmdbId), seasonNumber: season })) : undefined} />
        {downloadMode && selectedSeason && <DownloadModeBanner season={selectedSeason.season_number} states={modeStates} progress={episode => model.getEpisodeDownload(effectiveTmdbId || undefined, tmdbDetails?.external_ids?.tvdb_id || show?.tvdbId, selectedSeason.season_number, episode)?.progress} picked={pickedEpisodes} allPicked={allPicked} canPick={selectableEpisodes.length > 0} onToggleAll={toggleAllHere} onSegment={pickSegment} />}
        {selectedSeason && <SeasonPanel season={selectedSeason} averageShownAbove={averagesView !== 'none' && averages.some(entry => entry.season === selectedSeason.season_number)} episodes={selectedEpisodes}show={show} nextKey={nextKey} runtimeFallback={runtimeFallback} onToggleSeason={event => toggleSeasonSeen(event, selectedSeason.season_number, selectedSeason.episode_count || 0)} onToggleEpisode={(event, episode) => toggleEpisodeSeen(event, selectedSeason.season_number, episode)} onOpenEpisode={episode => openEpisodeModal(selectedSeason.season_number, episode)} onSeasonTrailer={seasonVideos.length ? () => setTrailerModalVideos(seasonVideos) : undefined}
          downloadMode={canUseDownloadMode ? { active: downloadMode, picked: pickedEpisodes, onToggle: togglePickedEpisode } : null}
          episodesHasFile={model.presence.episodesHasFile} episodesMonitored={model.presence.episodesMonitored}
          getEpisodeDownload={episode => model.getEpisodeDownload(effectiveTmdbId || undefined, tmdbDetails?.external_ids?.tvdb_id || show?.tvdbId, selectedSeason.season_number, episode)} />}
      </>}
  </>;
  const detailWhere = <>
      <WhereToWatchCard providers={sortedProviders} loading={plexMediaInfo === null || providers === null} userPlatforms={userPlatforms} title={title} fallbackLink={providers?.link} onOpenPlex={openPlex} onRefreshPlex={() => void refreshPlexAvailability()} refreshing={isRefreshingPlex} canRefresh={Boolean(effectiveTmdbId)} origin={originalBroadcasterRow(originBroadcaster, tmdbDetails?.homepage)} emptyLabel={isUnreleased ? 'Bientôt disponible' : 'Pas encore disponible en streaming en France.'} failed={providersFailed} />
  </>;
  const detailTail = <>
      {isSeries && <CastRows cast={cast} isSeries totalEpisodes={totalEpisodes || Number(tmdbDetails?.number_of_episodes) || 0} loading={!tmdbDetails || !castPayloadKnown} onOpenPerson={openPersonModal} />}
      {collectionData?.parts?.length > 0 && <RelationList title={tmdbDetails?.belongs_to_collection?.name || 'Ordre de visionnage'} subtitle="Ordre de visionnage" parts={collectionData.parts} currentKey={requestedMediaKey} shows={libraryShows} timeline onOpen={relationOpen} />}
      {universeData?.parts?.length > 0 && <RelationList title={universeData.parts[0]?.seenitRelationKind === 'franchise' ? 'Dans la même franchise' : 'Dans le même univers'} parts={universeData.parts} currentKey={requestedMediaKey} shows={libraryShows} timeline={false} onOpen={relationOpen} />}
      {collectionLoading && <RelationsLoading />}
      {!isSeries && <VerifiedSimilarRail movie={tmdbDetails} excludedIds={collectionIds} onOpen={movieId => onShowClick && onShowClick(movieId, 'movie')} />}
      {!isSeries && <CastRows cast={cast} isSeries={false} totalEpisodes={0} loading={!tmdbDetails || !castPayloadKnown} onOpenPerson={openPersonModal} />}
      <RedditSection query={isSeries ? `${redditVisibleTitle} series discussion` : redditMovieQuery} resolveQuery={isSeries ? undefined : resolveRedditMovieQuery} isLocked={false} title="Discussions Reddit" description="Retrouvez les avis, théories et spoilers de la communauté." />
      {(downloadMode || filmMode) && <div aria-hidden="true" className="h-24" />}
  </>;
  return (
    <div ref={mainScrollRef} style={{ transform: isExiting ? 'translateX(100%)' : undefined }} className="flex-1 overflow-y-auto bg-[#09090b] text-white relative pb-nav w-full h-full transition-transform duration-300 ease-out">
      <div className="sticky top-0 z-40 h-0">
        <div className="seenit-sheet-header absolute inset-x-3.5 flex justify-between">
          <button type="button" onPointerUp={(e) => { e.preventDefault(); e.stopPropagation(); handleAnimatedBack(); }} onClick={(e) => { e.stopPropagation(); if (e.detail === 0) handleAnimatedBack(); }} aria-label="Retour" className="w-11 h-11 rounded-full bg-[rgba(9,9,11,0.7)] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)] flex items-center justify-center text-white active:scale-95 touch-manipulation select-none"><ChevronLeft size={22} /></button>
          <div className="flex gap-2">
            {hasSeenMedia && <RoundHeaderButton label={show?.isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} onClick={toggleFavorite}><Heart size={20} className={cn(show?.isFavorite ? 'fill-[#E5A93D] text-[#E5A93D]' : 'text-white')} /></RoundHeaderButton>}
            <RoundHeaderButton label="Actions de la fiche" expanded={showMenu} onClick={(e) => { e.stopPropagation(); setShowMenu(!showMenu); }}><MoreVertical size={20} /></RoundHeaderButton>
          </div>
        </div>
      </div>
      {/* #879 : menu ancré sous le bouton ⋮ (plus de feuille qui monte du bas), fermé par un toucher à côté. */}
      {showMenu && <DialogLayer label="Actions de la fiche" onDismiss={() => setShowMenu(false)} className="fixed inset-0 z-50 bg-black/40" onClick={e => { if (e.target === e.currentTarget) setShowMenu(false); }}>
        <div role="menu" aria-label={`Actions pour ${title}`} data-anchored-menu style={{ right: 'max(12px, calc((100vw - 28rem) / 2 + 12px))' }} className="absolute top-[calc(var(--seenit-safe-area-top,env(safe-area-inset-top,0px))+58px)] w-[290px] max-w-[calc(100%-24px)] rounded-[20px] bg-[#1C1C1F] py-1.5 flex flex-col shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12),0_18px_48px_rgba(0,0,0,0.8)] origin-top-right animate-in fade-in zoom-in-95 duration-150 motion-reduce:animate-none">
          {effectiveTmdbId && <button type="button" role="menuitem" onClick={() => { setShowMenu(false); void handleShare(); }} className={cn(menuItem, 'text-zinc-100')}><Share2 size={19} className="shrink-0 text-zinc-400" />Partager la fiche</button>}
          {show && <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setShowMenu(false); handleSyncSingle(); }} disabled={isSyncingSingle} className={cn(menuItem, 'text-zinc-100 disabled:opacity-50')}><RefreshCw size={19} className={cn('shrink-0 text-zinc-400', isSyncingSingle && 'animate-spin')} /><span className="min-w-0">Synchroniser {isSeries ? 'la série' : 'le film'}{menuSub(isSeries ? 'Épisodes et dates' : 'Dates et disponibilités')}</span></button>}
          {/* Accès existant aux téléchargements, inchangé (SEENIT-DOWNLOAD-VISIBILITY-001) */}
          {(!movieAvailable && (isSeries || !model.presence.loading)) ? <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setShowMenu(false); if (canUseDownloadMode) { enterDownloadMode(); return; } if (canUseFilmMode) { setFilmMode(true); return; } setDownloadTargetSeason(undefined); setDownloadTargetEpisode(undefined); setIsDownloadModalOpen(true); }} className={cn(menuItem, 'text-zinc-100')}><DownloadMark size={22} className="shrink-0 text-[#E5A93D]" /><span className="min-w-0">Téléchargement{(canUseDownloadMode || canUseFilmMode) && menuSub(canUseFilmMode ? 'Mode téléchargement du film' : `Mode téléchargement${activeDownloads ? ` · ${activeDownloads} en cours` : ''}`)}</span></button> : <button type="button" role="menuitem" disabled={model.presence.loading} onClick={() => { setShowMenu(false); setIsDownloadModalOpen(true); }} className={cn(menuItem, 'text-zinc-100')}><DownloadMark size={22} className="shrink-0 text-[#E5A93D]" />{model.presence.loading ? 'Vérification de la disponibilité…' : 'Disponible · autre version'}</button>}
          {show && <>
            <span aria-hidden="true" className="mx-3.5 my-1 h-px bg-white/[0.07]" />
            {isInactivityArchive(show) ? <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setShowMenu(false); restoreShow(); }} className={cn(menuItem, 'text-zinc-100')}><ArchiveRestore size={18} className="text-[#F2C36B]" />Désarchiver la série</button>
              : show.isArchived ? <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setShowMenu(false); isSeries ? rewatchShow() : toggleMovieSeen(); }} className={cn(menuItem, 'text-zinc-100')}><RotateCcw size={18} className="text-[#F2C36B]" />{isSeries ? 'Revoir la série' : 'Revoir le film'}</button>
              : show.status === 'dropped' ? <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setShowMenu(false); isSeries ? resumeShow() : togglePlanToWatchMovie(); }} className={cn(menuItem, 'text-zinc-100')}><RotateCcw size={18} className="text-[#F2C36B]" />{isSeries ? 'Reprendre la série' : 'Ajouter à ma liste'}</button>
              : <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setShowMenu(false); isSeries ? dropShow() : togglePlanToWatchMovie(); }} className={cn(menuItem, 'text-zinc-100')}><Ban size={18} className="text-zinc-400" />{isSeries ? 'Abandonner la série' : 'Retirer de ma liste'}</button>}
            <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setShowMenu(false); handleDeleteShow(); }} className={cn(menuItem, 'text-red-300')}><Trash2 size={18} />{isSeries ? 'Supprimer la série' : 'Supprimer le film'}</button>
          </>}
        </div>
      </DialogLayer>}

      <DetailHero imageUrl={backdropUrl || posterPath} title={title} meta={tmdbDetails || year ? meta : null} height={isSeries ? 300 : 380} />

      <div className={desktopShell ? 'mdx-desktop' : 'px-4 pt-1.5 pb-8 flex flex-col gap-3.5'}>
        {desktopShell ? <>
          <div className="mdx-desktop__main">{detailLead}{detailSynopsis}{detailSeasons}{detailTail}</div>
          <aside className="mdx-desktop__aside" aria-label="Suivi et visionnage">{detailActions}{detailWhere}</aside>
        </> : <>{detailLead}{detailActions}{detailSynopsis}{detailSeasons}{detailWhere}{detailTail}</>}
      </div>

      {selectedEpisode && <EpisodeDetailModal show={show} season={selectedEpisode.season} episode={selectedEpisode.episode} tmdbShowTitle={tmdbDetails?.name || tmdbDetails?.title} tmdbShowId={effectiveTmdbId}
        onShowClick={(tmdbId) => { setSelectedEpisode(null); if (window.history.state?.isEpisodeDetailModal || window.history.state?.isModal) window.history.back(); const isSameShow = (effectiveTmdbId && Number(effectiveTmdbId) === Number(tmdbId)) || (show?.tmdbId && Number(show.tmdbId) === Number(tmdbId)) || (show?.id && String(show.id) === String(tmdbId)); if (!isSameShow && onShowClick) setTimeout(() => onShowClick(tmdbId, show?.mediaType || 'tv'), 50); }}
        onClose={() => { setSelectedEpisode(null); if (window.history.state?.isEpisodeDetailModal || window.history.state?.isModal) window.history.back(); }}
        onLoadSeason={async (seasonNum) => { if (!effectiveTmdbId) return null; if (seasonsCache[seasonNum]) return seasonsCache[seasonNum]?.episodes || seasonsCache[seasonNum]; const res = await tmdb.getSeasonDetails(effectiveTmdbId, seasonNum); if (res.ok && res.value) { setSeasonsCache((prev: Record<number, unknown>) => ({ ...prev, [seasonNum]: res.value })); return res.value.episodes || res.value; } return null; }} />}
      {selectedPersonId && <PersonDetailModal personId={selectedPersonId} hint={(() => { const member = cast.find((entry: { id: number }) => entry.id === selectedPersonId); return member ? { name: member.name, profile_path: member.profile_path, character: member.roles?.[0]?.character || member.character } : undefined; })()} origin={show || (effectiveTmdbId ? { id: '', userId: '', tmdbId: Number(effectiveTmdbId), title, mediaType: isSeries ? 'tv' : 'movie', posterPath: posterPath || null, backdropPath: backdropUrl || null, status: 'plan_to_watch', seenEpisodes: [], episodeRecords: {}, isArchived: false, createdAt: 0, updatedAt: 0 } as unknown as typeof show : null)}
        onClose={() => { setSelectedPersonId(null); if (window.history.state?.isPersonDetailModal || window.history.state?.isModal) window.history.back(); }}
        onShowClick={(tmdbId, type) => { setSelectedPersonId(null); if (window.history.state?.isPersonDetailModal || window.history.state?.isModal) window.history.back(); const isSameShow = (effectiveTmdbId && Number(effectiveTmdbId) === Number(tmdbId)) || (show?.tmdbId && Number(show.tmdbId) === Number(tmdbId)) || (show?.id && String(show.id) === String(tmdbId)); if (!isSameShow && onShowClick) setTimeout(() => onShowClick(tmdbId, type || 'movie'), 50); }} />}
      {downloadMode && canUseDownloadMode && <DownloadModeBar title={pickedTitle} detail={pickedDetail} enabled={pickedList.length > 0} onLaunch={quality => { void launchPickedEpisodes(quality); }} onPrecise={pickedNow.length === 1 && !pickedFuture.length ? openPreciseVersion : undefined} onExit={exitDownloadMode} />}
      {filmMode && canUseFilmMode && !movieAvailable && <DownloadModeBar tone={filmUpcoming ? 'sky' : 'gold'} title={filmUpcoming ? 'Programmer' : title} detail={filmUpcoming ? 'Dès sa sortie' : 'En quelle qualité ?'} enabled onLaunch={quality => { void launchFilm(quality); }} onPrecise={filmUpcoming ? undefined : () => { setFilmMode(false); setFilmPrecise(true); }} onExit={() => setFilmMode(false)} />}
      {filmPrecise && canUseFilmMode && <Suspense fallback={<span role="status">Ouverture de la version précise…</span>}><PreciseVersionPage onClose={() => setFilmPrecise(false)} target={{ title, tmdbId: effectiveTmdbId!, imdbId: tmdbDetails?.external_ids?.imdb_id || show?.imdbId, year: releaseYear || undefined, posterPath: show?.posterPath || undefined }} /></Suspense>}
      {trailerModalVideos && <TrailerModal videos={trailerModalVideos} onClose={() => setTrailerModalVideos(null)} />}
      {preciseTarget && downloadsEnabled && effectiveTmdbId && <Suspense fallback={<span role="status">Ouverture de la version précise…</span>}><PreciseVersionPage onClose={() => setPreciseTarget(null)} target={{ title, tmdbId: effectiveTmdbId, tvdbId: tmdbDetails?.external_ids?.tvdb_id || show?.tvdbId, imdbId: tmdbDetails?.external_ids?.imdb_id || show?.imdbId, year: (tmdbDetails?.first_air_date || show?.firstAirDate)?.slice(0, 4), posterPath: show?.posterPath || undefined, ...preciseTarget }} /></Suspense>}
      {isDownloadModalOpen && <Suspense fallback={<span role="status">Ouverture du téléchargement…</span>}><DownloadModal isOpen={isDownloadModalOpen} onClose={() => { setIsDownloadModalOpen(false); setDownloadTargetSeason(undefined); setDownloadTargetEpisode(undefined); }} title={title} originalTitle={tmdbDetails?.original_title || tmdbDetails?.original_name || show?.originalTitle} year={(tmdbDetails?.release_date || tmdbDetails?.first_air_date || show?.firstAirDate)?.slice(0, 4)} mediaType={isSeries ? 'tv' : 'movie'} tmdbId={effectiveTmdbId} tvdbId={tmdbDetails?.external_ids?.tvdb_id || show?.tvdbId} imdbId={tmdbDetails?.external_ids?.imdb_id || show?.imdbId} posterPath={posterPath || tmdbDetails?.poster_path || show?.posterPath} initialSeason={downloadTargetSeason} initialEpisode={downloadTargetEpisode} totalSeasons={tmdbDetails?.number_of_seasons || seasons.length || 1} seasonsData={tmdbDetails?.seasons} onSuccessToast={(msg) => showToast(msg, 'success', show || undefined)} /></Suspense>}
    </div>
  );
}
