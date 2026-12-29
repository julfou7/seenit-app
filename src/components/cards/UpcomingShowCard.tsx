import React, { useEffect, useRef, useState } from 'react';
import { Calendar, Bell } from 'lucide-react';
import { type Show } from '../../types';
import { auth } from '../../lib/firebase';
import { EPISODE_REMINDER_CHANGED_EVENT, readEpisodeReminder, writeEpisodeReminder } from '../../features/notifications/episodeReminder';
import { useToastStore } from '../../store/toastStore';
import { useShowActions } from '../../hooks/useShows';
import { useShowsStore } from '../../store/showsStore';
import { cn, getTodayStr, getCalendarDaysDiff, getEpisodeRelativeAirDate } from '../../lib/utils';
import { getFormattedProviderLogo } from '../../utils/providerLogos';
import { usePassiveWatchProvider } from '../../hooks/usePassiveWatchProvider';
import { SeriesEpisodeCard, type SeriesCardAction } from './SeriesEpisodeCard';
import { buildMovieCollectionProgress, type CollectionPart } from '../../features/watchlist/movieCollectionProgress';
import { loadMovieCollection } from '../../features/watchlist/movieCollectionLoader';
import { resolveNextEpisodeToAir } from '../../features/shows/nextAirPointer';
import { appLogger } from '../../store/logStore';

export interface UpcomingEpisodeInfo {
  season_number: number;
  episode_number: number;
  name?: string;
  air_date: string; // "YYYY-MM-DD"
  still_path?: string | null;
}

const NO_LIBRARY: Show[] = [];

export function getUpcomingEpisodeInfo(s: Show): UpcomingEpisodeInfo | null {
  if (!s || s.isArchived || s.status === 'dropped') {
    return null;
  }

  const todayStr = getTodayStr();

  // If it's a movie with a future release date
  if (s.mediaType === 'movie') {
    if (s.firstAirDate && s.firstAirDate >= todayStr) {
      const diffDays = getCalendarDaysDiff(s.firstAirDate);
      // Masquer les films prévus à plus d'un an (> 365 jours) pour éviter d'encombrer l'onglet "À Venir"
      if (diffDays > 365) {
        return null;
      }
      return {
        season_number: 1,
        episode_number: 1,
        name: 'Film',
        air_date: s.firstAirDate,
      };
    }
    return null;
  }

  const candidates: UpcomingEpisodeInfo[] = [];

  // #1237 : l'épisode enregistré, ou la prochaine date connue de la saison s'il est passé ou déjà vu.
  const nextToAir = resolveNextEpisodeToAir(s, todayStr);
  if (nextToAir && getCalendarDaysDiff(nextToAir.air_date) <= 365) {
    candidates.push({
      season_number: nextToAir.season_number,
      episode_number: nextToAir.episode_number,
      name: nextToAir.name ?? undefined,
      air_date: nextToAir.air_date,
      still_path: nextToAir.still_path,
    });
  }

  // Check nextEpisodeToWatch
  if (s.nextEpisodeToWatch?.air_date) {
    if (s.nextEpisodeToWatch.air_date >= todayStr) {
      const diffDays = getCalendarDaysDiff(s.nextEpisodeToWatch.air_date);
      if (diffDays <= 365) {
        candidates.push({
          season_number: s.nextEpisodeToWatch.season_number,
          episode_number: s.nextEpisodeToWatch.episode_number,
          name: s.nextEpisodeToWatch.name,
          air_date: s.nextEpisodeToWatch.air_date,
          still_path: s.nextEpisodeToWatch.still_path,
        });
      }
    }
  }

  if (candidates.length === 0) return null;

  // Pick the candidate with the earliest air_date >= todayStr
  candidates.sort((a, b) => new Date(a.air_date + 'T00:00:00').getTime() - new Date(b.air_date + 'T00:00:00').getTime());
  return candidates[0];
}

interface Props {
  key?: React.Key;
  show: Show;
  onShowClick?: (id: string, mediaType?: 'tv' | 'movie') => void;
  onEpisodeClick: (show: Show, seasonNumber: number, episodeNumber: number) => void;
  actions?: SeriesCardAction[];
  compact?: boolean;
  ensureTracked?: () => Promise<Show>;
  /** Épisode imposé (« Ça revient ») au lieu du prochain épisode calculé. */
  episode?: UpcomingEpisodeInfo;
  /** Carrousel de l'accueil ou liste (onglet À venir). */
  layout?: 'rail' | 'list';
  /** Mention ajoutée après la date (« 8 à rattraper » dans « Ça revient »). */
  note?: string;
}

export const UpcomingShowCard = React.memo(function UpcomingShowCard({ show, onShowClick, onEpisodeClick, actions, compact, ensureTracked, episode, layout, note }: Props) {
  const ep = episode ?? (compact && show.firstAirDate ? { season_number: 1, episode_number: 1, air_date: show.firstAirDate, name: 'Épisode 1' } : getUpcomingEpisodeInfo(show));
  if (!ep) return null;
  return <UpcomingShowCardContent key={`${show.mediaType}:${show.tmdbId}:${ep.season_number}x${ep.episode_number}`} show={show} ep={ep} onShowClick={onShowClick} onEpisodeClick={onEpisodeClick} actions={actions} compact={compact} ensureTracked={ensureTracked} layout={layout} note={note} />;
});

function UpcomingShowCardContent({ show, ep, onShowClick, onEpisodeClick, actions, compact, ensureTracked, layout, note }: Props & { ep: UpcomingEpisodeInfo }) {
  // Même état que les autres cloches : les rappels réels de la série (décision du 09/11, #910).
  const [isReminderSet, setIsReminderSet] = useState<boolean>(() => readEpisodeReminder(show, ep));
  // Revue Codex #1099 : une cloche basculée ailleurs (fiche série, fiche épisode) se relit ici.
  useEffect(() => {
    const sync = () => setIsReminderSet(readEpisodeReminder(show, ep));
    window.addEventListener(EPISODE_REMINDER_CHANGED_EVENT, sync);
    return () => window.removeEventListener(EPISODE_REMINDER_CHANGED_EVENT, sync);
  }, [show, ep]);
  const [loadingReminder, setLoadingReminder] = useState(false);
  const reminderFlight = useRef(false);
  const [optimisticReminder, setOptimisticReminder] = useState<boolean | null>(null);
  const displayedReminder = optimisticReminder ?? isReminderSet;
  const showToast = useToastStore(state => state.showToast);
  const { updateShow } = useShowActions();
  const [visible, setVisible] = useState(false);
  const [collection, setCollection] = useState<CollectionPart[]>([]);
  // Seule une carte film avec collection lit la bibliothèque : les autres ne se re-rendent plus à chaque Vu.
  const shows = useShowsStore(state => show.mediaType === 'movie' && collection.length > 0 ? state.shows : NO_LIBRARY);
  useEffect(() => {
    if (!visible || compact || show.mediaType !== 'movie') return;
    let current = true;
    void loadMovieCollection(show.tmdbId).then(parts => { if (current) setCollection(parts); }).catch(() => {});
    return () => { current = false; };
  }, [show.tmdbId, show.mediaType, visible, compact]);

  const performReminder = async (target: Show, ownerUid: string, nextState: boolean) => {
    // Écriture partagée avec la fiche série et la fiche épisode (episodeReminder).
    // La cloche réagit tout de suite et ne confirme rien par un toast tardif (SPEC « rappel » V4).
    if (await writeEpisodeReminder({ target, ownerUid, nextState, episode: ep, updateShow })) setIsReminderSet(nextState);
  };
  const toggleReminder = async (event: React.MouseEvent) => {
    event.stopPropagation();
    const ownerUid = auth.currentUser?.uid;
    if (reminderFlight.current || !ownerUid) return;
    reminderFlight.current = true;
    const nextState = !isReminderSet;
    setOptimisticReminder(nextState);
    setLoadingReminder(true);
    try {
      const tracked = ensureTracked ? await ensureTracked() : show;
      if (!tracked.id || auth.currentUser?.uid !== ownerUid) return;
      await performReminder(tracked, ownerUid, nextState);
    } catch (error) {
      if (auth.currentUser?.uid === ownerUid) showToast('Rappel impossible. Réessaie.', 'error');
      appLogger.warn('system', 'Activation du rappel impossible', error);
    } finally { reminderFlight.current = false; setLoadingReminder(false); setOptimisticReminder(null); }
  };

  const diffDays = getCalendarDaysDiff(ep.air_date);

  let relativeStr = '';
  if (diffDays === 0) {
    relativeStr = "Aujourd'hui";
  } else if (diffDays === 1) {
    relativeStr = 'Demain';
  } else if (diffDays > 1) {
    relativeStr = `Dans ${diffDays} jours`;
  } else if (diffDays === -1) {
    relativeStr = 'Hier';
  } else {
    relativeStr = `Il y a ${Math.abs(diffDays)} jours`;
  }

  const formattedShortDate = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' }).format(new Date(`${ep.air_date}T12:00:00`));
  const capitalizedShortDate = formattedShortDate ? (formattedShortDate.charAt(0).toUpperCase() + formattedShortDate.slice(1)) : '';
  const fullDateLabel = capitalizedShortDate ? `${relativeStr} • ${capitalizedShortDate}` : relativeStr;

  const sNum = (ep.season_number ?? 1).toString().padStart(2, '0');
  const eNum = (ep.episode_number ?? 1).toString().padStart(2, '0');
  const epTitle = ep.name && ep.name.trim() !== '' ? ep.name : `Épisode ${ep.episode_number}`;

  const poster = show.posterPath || show.backdropPath;
  const imgSrc = poster
    ? (poster.startsWith('http') ? poster : `https://image.tmdb.org/t/p/w300${poster}`)
    : null;

  const { cardRef, providerLogo, providerName } = usePassiveWatchProvider({
    tmdbId: show.tmdbId,
    mediaType: show.mediaType === 'movie' ? 'movie' : 'tv',
    title: show.title,
    originalTitle: show.originalTitle,
    year: show.firstAirDate?.slice(0, 4),
    retainInLibraryCache: !compact,
    onEnrich: show.mediaType === 'movie' && !compact ? () => setVisible(true) : undefined,
  });

  const networkLogo = getFormattedProviderLogo(providerLogo, providerName);

  const movie = show.mediaType === 'movie';
  const collectionProgress = movie ? buildMovieCollectionProgress(collection, show.tmdbId, shows, getTodayStr()) : undefined;
  if (compact) return <div ref={cardRef} className="actor-upcoming">
    <button type="button" className="actor-upcoming__media" onClick={() => onShowClick?.(show.id, show.mediaType)}>
      {imgSrc && <img src={imgSrc} alt="" loading="lazy" />}<span><strong>{show.title}</strong><small>{providerName?.startsWith('Plex') ? 'Plex' : providerName || (movie ? 'Au cinéma' : 'Série')} · {capitalizedShortDate}{networkLogo && <img src={networkLogo} alt={providerName || 'Diffuseur'} />}</small></span>
    </button>
    <button type="button" className={`actor-upcoming__reminder${displayedReminder ? ' is-set' : ''}`} aria-label={`${displayedReminder ? 'Désactiver' : 'Activer'} le rappel pour ${show.title}`} aria-pressed={displayedReminder} aria-busy={loadingReminder || undefined} disabled={loadingReminder} onClick={toggleReminder}>{diffDays === 0 ? 'auj.' : diffDays > 0 ? `J−${diffDays}` : 'Sorti'}<Bell size={12} fill={displayedReminder ? 'currentColor' : 'none'} /></button>
  </div>;
  return <div ref={cardRef} className="series-8f-host">
    <SeriesEpisodeCard show={{ ...show, backdropPath: ep.still_path || show.backdropPath }} episode={movie ? null : ep}
      context={{ kind: 'upcoming', days: diffDays, reminder: displayedReminder, pending: loadingReminder, onToggleReminder: toggleReminder }}
      detail={movie ? undefined : note ? `${capitalizedShortDate} · ${note}` : capitalizedShortDate}
      presentation={movie ? { code: 'Film · salle', subtitle: capitalizedShortDate, progress: collectionProgress || { label: 'Sortie', description: 'Date de sortie du film', continuous: false, totalUnknown: false, unknownTail: false, knownEpisodes: 0, availableUnseen: 0, segments: [] } } : undefined}
      providerLogo={networkLogo} providerName={providerName}
      onOpen={() => { if (!movie) onEpisodeClick(show, ep.season_number, ep.episode_number); else onShowClick?.(show.id, 'movie'); }}
      onOpenEpisode={movie ? undefined : () => onEpisodeClick(show, ep.season_number, ep.episode_number)} actions={actions} layout={layout} />
  </div>;
}
