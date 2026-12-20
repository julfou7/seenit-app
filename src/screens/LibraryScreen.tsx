import { removeTrackedMedia } from '../features/shows/removeTrackedMedia';
import React, { startTransition, useCallback, useEffect, useMemo, useState } from 'react';
import { useShows } from '../hooks/useShows';
import { GridMediaCard, PreviewModal } from '../components/GridMediaCard';
import { LoadMore } from '../components/cards/HomeLoadMore';
import { type TMDBMedia, isMovieAtCinema } from '../features/shows/tmdb';
import { Inbox } from 'lucide-react';
import { checkIsUpToDate, getTodayStr } from '../lib/utils';
import { useShowsStore } from '../store/showsStore';
import { useToastStore } from '../store/toastStore';
import { Show } from '../types';
import { SeenItLogo } from '../components/SeenItLogo';
import { cn } from '../lib/utils';
import { buildLibraryMedia } from './libraryPresentation';
import { orderWatchMovies } from '../features/watchlist/watchNext18c';

export type LibraryTypeFilter = 'all' | 'tv' | 'movie';
/** SEENIT-PROFILE-001 : Moi affiche des étagères ; « Tout voir » ou une ligne ouvre la grille complète d'une section. */
export type LibraryView = { kind: 'shelves'; onOpenSection: (id: string, title: string, type: LibraryTypeFilter) => void } | { kind: 'section'; id: string; type: LibraryTypeFilter };

interface Props {
  onShowClick: (id: string, mediaType?: 'tv' | 'movie') => void;
  isEmbedded?: boolean;
  view?: LibraryView;
}

const SHELF_SECTIONS = ['watching', 'toWatchMovie', 'favorites'] as const;
const LIBRARY_ALL_SHELVES_MAX = 3;
const SHELF_SIZE = 10;
const SECTION_TYPE: Record<string, 'tv' | 'movie' | null> = { favorites: null, watching: 'tv', toStartTv: 'tv', upcomingTv: 'tv', toWatchCinema: 'movie', toWatchMovie: 'movie', upToDate: 'tv', completedMovies: 'movie' };

const LIBRARY_GRID_BATCH_SIZE = 12;

const getMediaKey = (mediaType: string | undefined, id: string | number) =>
  `${mediaType === 'movie' ? 'movie' : 'tv'}:${Number(id)}`;

interface LibraryItem {
  media: TMDBMedia;
  show: Show;
}

interface LibrarySectionData {
  id: string;
  title: string;
  data: LibraryItem[];
}

const libraryItemCache = new WeakMap<Show, LibraryItem>();

function getLibraryItem(show: Show): LibraryItem {
  const cached = libraryItemCache.get(show);
  if (cached) return cached;

  const item: LibraryItem = {
    show,
    media: buildLibraryMedia(show),
  };
  libraryItemCache.set(show, item);
  return item;
}

function areLibraryItemsEqual(left: LibraryItem[], right: LibraryItem[]): boolean {
  return left === right || (
    left.length === right.length && left.every((item, index) => item === right[index])
  );
}

function findCurrentShow(media: TMDBMedia): Show | undefined {
  const mediaType = media.media_type === 'movie' ? 'movie' : 'tv';
  const mediaKey = getMediaKey(mediaType, media.id);
  return useShowsStore.getState().shows.find(show =>
    show.tmdbId != null && getMediaKey(show.mediaType, show.tmdbId) === mediaKey
  );
}

interface LibraryGridProps {
  data: LibraryItem[];
  onShowClick: (id: string | number, mediaType?: 'tv' | 'movie') => void;
  onToggleWatched: (media: TMDBMedia) => void;
  onLongPress: (media: TMDBMedia) => void;
  onAddClick: (media: TMDBMedia) => void;
}

const LibrarySectionGrid = React.memo(function LibrarySectionGrid(props: LibraryGridProps) {
  const { data, onShowClick, onToggleWatched, onLongPress, onAddClick } = props;
  const [visibleCount, setVisibleCount] = useState(() => Math.min(LIBRARY_GRID_BATCH_SIZE, data.length));

  useEffect(() => {
    setVisibleCount(current => Math.min(Math.max(current, LIBRARY_GRID_BATCH_SIZE), data.length));
  }, [data.length]);

  // Retour terrain du 09/11 (Moi · Films à voir) : le seul « Afficher plus » de l'app (SEENIT-UX-020), plus le
  // bouton texte « Charger plus » d'origine.
  return (
    <>
    <div className="moi-grid">
      {data.slice(0, visibleCount).map(({ media, show }) => (
        <GridMediaCard
          key={getMediaKey(media.media_type, media.id)}
          media={media}
          show={show}
          showProgress={true}
          onShowClick={onShowClick}
          onToggleWatched={onToggleWatched}
          onLongPress={onLongPress}
          onAddClick={onAddClick}
        />
      ))}
    </div>
    <LoadMore
      previews={data.slice(visibleCount, visibleCount + 3).map(({ media, show }) => ({ key: getMediaKey(media.media_type, media.id), initial: (show.title || '?').charAt(0), imagePath: show.posterPath }))}
      remainingCount={data.length - visibleCount}
      step={LIBRARY_GRID_BATCH_SIZE}
      lastLabel={data[visibleCount]?.show.mediaType === 'tv' ? 'Afficher la dernière' : 'Afficher le dernier'}
      onLoad={() => startTransition(() => {
        setVisibleCount(current => Math.min(data.length, current + LIBRARY_GRID_BATCH_SIZE));
      })}
    />
    </>
  );
}, (previous, next) =>
  areLibraryItemsEqual(previous.data, next.data) &&
  previous.onShowClick === next.onShowClick &&
  previous.onToggleWatched === next.onToggleWatched &&
  previous.onLongPress === next.onLongPress &&
  previous.onAddClick === next.onAddClick
);

export const LibraryScreen = React.memo(function LibraryScreen({ onShowClick, isEmbedded = false, view }: Props) {
  const { shows, addShow, deleteShow } = useShows();
  const updateShow = useShowsStore(state => state.updateShowOptimistic);
  const showToast = useToastStore(state => state.showToast);

  const [previewMedia, setPreviewMedia] = useState<TMDBMedia | null>(null);
  const [typeFilter, setTypeFilter] = useState<LibraryTypeFilter>('all');

  const handleShowClick = useCallback((id: string | number, mediaType?: 'tv' | 'movie') => {
    onShowClick(String(id), mediaType);
  }, [onShowClick]);

  const handleLongPress = useCallback((media: TMDBMedia) => {
    setPreviewMedia(media);
  }, []);

  const handleAddMedia = useCallback(async (media: TMDBMedia) => {
    const isTv = media.media_type === 'tv' || media.first_air_date !== undefined;
    const mediaType = isTv ? 'tv' : 'movie';
    const existing = findCurrentShow(media);
    if (existing) return;

    const titleToUse = media.name || media.title || media.original_name || media.original_title || '';

    const newShowData: Omit<Show, 'id' | 'userId'> & { year: string; rating?: number; seasonRecords: Record<string, never> } = {
      tmdbId: Number(media.id),
      title: titleToUse,
      posterPath: media.poster_path,
      backdropPath: media.backdrop_path,
      year: (media.first_air_date || media.release_date || '').substring(0, 4),
      rating: media.vote_average,
      mediaType,
      seasonRecords: {},
      episodeRecords: {},
      status: isTv ? 'plan_to_watch' : 'watching',
      updatedAt: Date.now(),
      createdAt: Date.now(),
      seenEpisodes: [],
      isArchived: false,
    };

    const newId = await addShow(newShowData);
    const savedShow = { ...newShowData, id: newId, userId: '' } as Show;

    showToast(
      isTv ? `« ${titleToUse} » ajoutée à votre suivi` : `« ${titleToUse} » ajouté à vos films à voir`,
      'follow',
      savedShow,
      async () => {
        if (newId) {
          await deleteShow(newId);
        }
      }
    );
  }, [addShow, deleteShow, showToast]);

  const handleToggleWatched = useCallback(async (media: TMDBMedia) => {
    const isTv = media.media_type === 'tv' || media.first_air_date !== undefined;
    const existingShow = findCurrentShow(media);
    if (!existingShow) return;

    const titleToUse = media.name || media.title || '';

    if (isTv) {
      const isUpToDate = checkIsUpToDate(existingShow);
      const isDropped = existingShow.status === 'dropped';
      const isArchived = existingShow.isArchived;

      const oldStatus = existingShow.status;
      const oldSeenEpisodes = existingShow.seenEpisodes || [];
      const oldIsArchived = existingShow.isArchived;

      if (isUpToDate || isDropped || isArchived || existingShow.status === 'completed') {
        await updateShow(existingShow.id, {
          status: 'plan_to_watch',
          seenEpisodes: [],
          isArchived: false,
          updatedAt: Date.now()
        });
        showToast(
          `« ${titleToUse} » remis dans "À voir"`,
          'success',
          existingShow,
          async () => {
            await updateShow(existingShow.id, {
              status: oldStatus,
              seenEpisodes: oldSeenEpisodes,
              isArchived: oldIsArchived,
              updatedAt: Date.now()
            });
          }
        );
      } else {
        await updateShow(existingShow.id, {
          status: 'plan_to_watch',
          seenEpisodes: [],
          updatedAt: Date.now()
        });
        showToast(
          `« ${titleToUse} » remis dans "À voir"`,
          'success',
          existingShow,
          async () => {
            await updateShow(existingShow.id, {
              status: oldStatus,
              seenEpisodes: oldSeenEpisodes,
              updatedAt: Date.now()
            });
          }
        );
      }
    } else {
      const isCurrentlySeen = existingShow.status === 'completed' || existingShow.seenEpisodes?.includes('movie');
      const newStatus = isCurrentlySeen ? 'plan_to_watch' : 'completed';
      const newSeenEpisodes = isCurrentlySeen
        ? (existingShow.seenEpisodes || []).filter((e: string) => e !== 'movie')
        : Array.from(new Set([...(existingShow.seenEpisodes || []), 'movie']));

      const oldStatus = existingShow.status;
      const oldSeenEpisodes = existingShow.seenEpisodes || [];

      // Revue Codex #928 : un vu porte sa date (Programmés masque un recherché vu depuis 24 h, pas avant).
      const seenAt = Date.now();
      await updateShow(existingShow.id, {
        status: newStatus,
        seenEpisodes: newSeenEpisodes,
        ...(isCurrentlySeen ? {} : { lastWatchedAt: seenAt, episodeRecords: { ...(existingShow.episodeRecords || {}), movie: { ...(existingShow.episodeRecords?.movie || {}), watchedAt: seenAt } } }),
        updatedAt: seenAt
      });
      showToast(
        isCurrentlySeen ? `« ${titleToUse} » marqué comme non vu` : `« ${titleToUse} » marqué comme vu`,
        'success',
        existingShow,
        async () => {
          await updateShow(existingShow.id, {
            status: oldStatus,
            seenEpisodes: oldSeenEpisodes,
            updatedAt: Date.now()
          });
        }
      );
    }
  }, [showToast, updateShow]);

  const sections = useMemo(() => {
    const todayStr = getTodayStr();

    const favorites = shows.filter(s => s.isFavorite);

    const watching = shows.filter(
      s => s.mediaType === 'tv' &&
      (s.seenEpisodes?.length || 0) > 0 &&
      !checkIsUpToDate(s) &&
      s.status !== 'dropped'
    );

    const isTvUpcoming = (s: Show) => {
      if (s.mediaType !== 'tv') return false;
      if ((s.seenEpisodes?.length || 0) > 0) return false;
      if (s.firstAirDate && s.firstAirDate > todayStr) return true;
      if (s.totalAiredEpisodes === 0 && s.nextEpisodeToAir?.air_date && s.nextEpisodeToAir.air_date > todayStr) return true;
      return false;
    };

    const toStartTv = shows.filter(
      s => s.mediaType === 'tv' &&
      (s.seenEpisodes?.length || 0) === 0 &&
      !checkIsUpToDate(s) &&
      !isTvUpcoming(s) &&
      s.status !== 'dropped'
    );

    const upcomingTv = shows.filter(
      s => isTvUpcoming(s) && s.status !== 'dropped'
    );

    const isCinemaMovie = (s: Show) => {
      if (s.mediaType !== 'movie') return false;
      if (s.status === 'completed' || s.seenEpisodes?.includes('movie')) return false;
      return isMovieAtCinema(s) || isMovieAtCinema(getLibraryItem(s).media);
    };

    const toWatchCinema = shows.filter(isCinemaMovie);

    // #821 : même ordre que « Films à voir » de l'accueil, du dernier ajouté au plus ancien.
    const toWatchMovie = orderWatchMovies(shows.filter(
      s => s.mediaType === 'movie' &&
      s.status !== 'completed' &&
      !(s.seenEpisodes?.includes('movie')) &&
      !isCinemaMovie(s)
    ));

    const upToDate = shows.filter(
      s => s.mediaType === 'tv' &&
      (checkIsUpToDate(s) || s.status === 'completed') &&
      s.status !== 'dropped'
    );

    const completedMovies = shows.filter(
      s => s.mediaType === 'movie' &&
      (s.status === 'completed' || s.seenEpisodes?.includes('movie'))
    );

    const result: LibrarySectionData[] = [
      { id: 'favorites', title: 'Favoris', data: favorites.map(getLibraryItem) },
      { id: 'watching', title: 'En cours', data: watching.map(getLibraryItem) },
      { id: 'toStartTv', title: 'À commencer', data: toStartTv.map(getLibraryItem) },
      { id: 'upcomingTv', title: 'À venir', data: upcomingTv.map(getLibraryItem) },
      { id: 'toWatchCinema', title: 'Au cinéma', data: toWatchCinema.map(getLibraryItem) },
      { id: 'toWatchMovie', title: 'Films à voir', data: toWatchMovie.map(getLibraryItem) },
      { id: 'upToDate', title: 'À jour', data: upToDate.map(getLibraryItem) },
      { id: 'completedMovies', title: 'Films vus', data: completedMovies.map(getLibraryItem) },
    ];
    return result.filter(s => s.data.length > 0);
  }, [shows]);

  const activeType = view?.kind === 'section' ? view.type : typeFilter;
  const byType = (items: LibraryItem[]) => activeType === 'all' ? items : items.filter(item => (item.show.mediaType === 'movie' ? 'movie' : 'tv') === activeType);
  const typedSections = sections.map(section => ({ ...section, data: byType(section.data) })).filter(section => section.data.length > 0);
  // Retour terrain v1.4.293 : avec trois sections ou moins (filtre Films : à voir et vus), tout défile en étagère.
  const isShelf = (id: string) => (SHELF_SECTIONS as readonly string[]).includes(id);
  const allShelves = typedSections.length <= LIBRARY_ALL_SHELVES_MAX;
  const shelfRank = (id: string) => isShelf(id) ? SHELF_SECTIONS.indexOf(id as typeof SHELF_SECTIONS[number]) : SHELF_SECTIONS.length;
  const shelfSections = typedSections.filter(section => allShelves || isShelf(section.id)).sort((a, b) => shelfRank(a.id) - shelfRank(b.id));
  const rowSections = allShelves ? [] : typedSections.filter(section => !isShelf(section.id));
  const counts = { all: shows.length, tv: shows.filter(show => show.mediaType !== 'movie').length, movie: shows.filter(show => show.mediaType === 'movie').length };
  const sectionPage = view?.kind === 'section' ? sections.find(section => section.id === view.id) : undefined;

  const previewShow = previewMedia ? findCurrentShow(previewMedia) : undefined;

  const closePreview = useCallback(() => {
    setPreviewMedia(null);
  }, []);

  const handlePreviewShowClick = useCallback((id: string | number, mediaType?: 'tv' | 'movie') => {
    setPreviewMedia(null);
    handleShowClick(id, mediaType);
  }, [handleShowClick]);

  return (
    <div className={cn("flex-1 text-white", !isEmbedded && "overflow-y-auto bg-transparent pb-nav")}>
      {!isEmbedded && (
        <div className="px-4 sm:px-6 pt-6 pb-4 relative">
          <div className="absolute top-0 left-0 w-72 h-40 bg-[#E5A93D]/15 blur-[120px] -z-10 rounded-full mix-blend-screen pointer-events-none" />
          <h1 className="text-3xl font-black tracking-tight text-white mb-1 flex items-center gap-3">
            <SeenItLogo size={34} symbol="library" animated />
            <span>Ma Liste</span>
          </h1>
          <p className="text-xs text-zinc-400 font-medium">Toutes vos œuvres sauvegardées au même endroit.</p>
        </div>
      )}

      {view?.kind === 'section' ? (
        sectionPage && byType(sectionPage.data).length > 0 ? (
          <LibrarySectionGrid
            key={`${sectionPage.id}:${activeType}`}
            data={byType(sectionPage.data)}
            onShowClick={handleShowClick}
            onToggleWatched={handleToggleWatched}
            onLongPress={handleLongPress}
            onAddClick={handleAddMedia}
          />
        ) : <div className="moi-empty"><strong>Cette section est vide</strong></div>
      ) : sections.length === 0 ? (
        <div className={cn("moi-empty", !isEmbedded && "pt-20")}>
          <Inbox size={32} className="text-zinc-600" aria-hidden="true" />
          <strong>Ta liste est vide</strong>
          <span>Ajoute une série ou un film depuis Explorer pour le retrouver ici.</span>
        </div>
      ) : (
        <div className="moi-library">
          <div className="moi-type-filter" role="group" aria-label="Filtrer Ma liste par type">
            {([['all', 'Tout'], ['tv', 'Séries'], ['movie', 'Films']] as const).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={typeFilter === value} onClick={() => startTransition(() => setTypeFilter(value))}>
                {value !== 'all' && <i className="moi-type-dot" data-type={value} aria-hidden="true" />}{label}<span>{counts[value].toLocaleString('fr-FR')}</span>
              </button>
            ))}
          </div>
          {shelfSections.map(section => (
            <section key={section.id} className="moi-shelf" aria-labelledby={`moi-shelf-${section.id}`}>
              <div className="moi-shelf-head">
                <h3 id={`moi-shelf-${section.id}`}>{section.title}<span className="moi-shelf-count">{section.data.length}</span></h3>
                <button type="button" className="moi-shelf-all" onClick={() => view?.kind === 'shelves' && view.onOpenSection(section.id, section.title, typeFilter)}>Tout voir</button>
              </div>
              <div className="moi-shelf-rail">
                {section.data.slice(0, SHELF_SIZE).map(({ media, show }) => (
                  <div key={getMediaKey(media.media_type, media.id)} className="moi-shelf-item">
                    <GridMediaCard media={media} show={show} showProgress={true} onShowClick={handleShowClick} onToggleWatched={handleToggleWatched} onLongPress={handleLongPress} onAddClick={handleAddMedia} />
                  </div>
                ))}
              </div>
            </section>
          ))}
          {rowSections.length > 0 && (
            <div className="moi-section-rows">
              {rowSections.map(section => (
                <button key={section.id} type="button" className="moi-section-row" onClick={() => view?.kind === 'shelves' && view.onOpenSection(section.id, section.title, typeFilter)}>
                  {SECTION_TYPE[section.id] && <i className="moi-type-dot" data-type={SECTION_TYPE[section.id]!} aria-hidden="true" />}
                  <span>{section.title}</span>
                  <small>{section.data.length.toLocaleString('fr-FR')}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {previewMedia && (
        <PreviewModal
          media={previewMedia}
          isAdded={Boolean(previewShow)}
          isWatched={Boolean(previewShow && (
            previewShow.status === 'completed' ||
            checkIsUpToDate(previewShow) ||
            previewShow.seenEpisodes?.includes('movie')
          ))}
          onClose={closePreview}
          onAddClick={handleAddMedia}
          onRemoveClick={media => { const show = findCurrentShow(media); if (show) return removeTrackedMedia(show, deleteShow); }}
          onToggleWatched={handleToggleWatched}
          onShowClick={handlePreviewShowClick}
        />
      )}
    </div>
  );
});
