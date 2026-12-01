import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Heart } from 'lucide-react';
import { DialogLayer } from './ui/DialogLayer';
import { UpcomingShowCard } from './cards/UpcomingShowCard';
import { LoadMore, useRevealFocus } from './cards/HomeLoadMore';
import { useFavoritePeopleStore } from '../store/favoritePeopleStore';
import { useToastStore } from '../store/toastStore';
import { useShowActions } from '../hooks/useShows';
import { useShowsStore } from '../store/showsStore';
import { markMovieWatched, markWatchRecordUnseen } from '../features/watchlist/watchProgressActions';
import { auth } from '../lib/firebase';
import { getTodayStr } from '../lib/utils';
import { isMovieAtCinema, tmdb, type TMDBMedia } from '../features/shows/tmdb';
import { GridMediaCard } from './GridMediaCard';
import { cachedActorPerson, loadActorCredits, loadActorPerson, type ActorCredit } from '../features/people/actorCredits';
import { actorAge, actorCreditKey, actorRole, partitionActorCredits } from '../features/people/actorProfile';
import { groupActorTimeline, inCinemaWindow, isSecondaryActorCredit, selectNotableActorCredits, sortActorTimeline } from '../features/people/actorTimeline';
import type { TicketActor } from '../features/people/movieActors';
import { imageUrl } from '../features/watchlist/seriesCardPresentation';
import type { Show } from '../types';
import './movieActorProfile.css';

interface Props {
  /** Titre d'où l'on vient (fiche, billet) ; absent depuis Explorer. */
  actor: TicketActor; origin?: Show | null; shows: Show[]; onClose: () => void;
  /** `external` quand l'appelant gère l'historique (fiches, Explorer), comme l'ancienne fiche personne. */
  historyMode?: 'local' | 'external';
  onOpen: (id: number, type: 'tv' | 'movie') => void;
}
// Retour terrain v1.4.295 : les titres de la fiche acteur prennent la carte habituelle (Ma liste, Explorer), avec son état Vu.
const toMedia = (credit: ActorCredit): TMDBMedia => ({ id: credit.id, media_type: credit.media_type, title: credit.title, name: credit.name, poster_path: credit.poster_path || null, backdrop_path: credit.backdrop_path || null, release_date: credit.release_date, first_air_date: credit.first_air_date });
const fromShow = (show: Show): ActorCredit => ({ id: show.tmdbId, media_type: show.mediaType, title: show.title, poster_path: show.posterPath, backdrop_path: show.backdropPath, release_date: show.firstAirDate });

function Biography({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false), [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const node = paragraph.current;
    if (!node || expanded) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure(); const observer = new ResizeObserver(measure); observer.observe(node);
    return () => observer.disconnect();
  }, [text, expanded]);
  return <section className="actor-profile__bio"><h3>Bio</h3><p ref={paragraph} className={expanded ? '' : 'is-clamped'}>{text}</p>{(expanded || overflows) && <button type="button" onClick={() => setExpanded(value => !value)}>{expanded ? 'Réduire' : 'Lire la suite'}</button>}</section>;
}

/** #958 : la frise se déplie par lots de douze titres ; six incontournables au plus. */
const TIMELINE_STEP = 12, NOTABLE_MAX = 6;
/** Films sondés pour « Au cinéma » : sortis depuis 18 mois au plus, douze au maximum. */
const CINEMA_PROBE_DAYS = 548, CINEMA_PROBE_MAX = 12;

const BLANK_ORIGIN = { id: '', userId: '', tmdbId: 0, title: '', mediaType: 'movie', status: 'plan_to_watch', seenEpisodes: [], episodeRecords: {}, isArchived: false, createdAt: 0, updatedAt: 0 } as unknown as Show;

export function MovieActorProfile({ actor, origin, shows, onClose, onOpen, historyMode = 'local' }: Props) {
  const uid = auth.currentUser?.uid;
  const favorite = useFavoritePeopleStore(state => state.people.some(person => person.id === actor.id));
  const { addShow, updateShow } = useShowActions();
  const [person, setPerson] = useState(() => cachedActorPerson(uid, actor.id));
  const [credits, setCredits] = useState<ActorCredit[]>([]);
  const [error, setError] = useState(false), [attempt, setAttempt] = useState(0);
  const pendingCardAction = useRef<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'movie' | 'tv'>('all');
  const [onlyUnseen, setOnlyUnseen] = useState(false), [limit, setLimit] = useState(TIMELINE_STEP);
  // #958 : documentaires, émissions et apparitions « Lui-même » sont masqués de la frise par défaut.
  const [showSecondary, setShowSecondary] = useState(false);
  const [cinemaKeys, setCinemaKeys] = useState<ReadonlySet<string>>(() => new Set());
  // Retour terrain v1.4.295 : la barre de navigation reste visible ; changer d'onglet ferme la fiche, comme les autres fiches.
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener('app-close-modals', close);
    return () => window.removeEventListener('app-close-modals', close);
  }, [onClose]);
  const filmographyReveal = useRevealFocus<HTMLElement>('.actor-timeline__year:not(.is-cinema) .actor-profile__card');
  const scroll = useRef<HTMLDivElement>(null), leaving = useRef(false);
  useEffect(() => {
    let current = true;
    if (uid) {
      const allowed = () => current && auth.currentUser?.uid === uid;
      void loadActorPerson(uid, actor.id).then(value => { if (allowed()) setPerson(value); }).catch(() => { if (allowed()) setError(true); });
      void loadActorCredits(uid, actor.id).then(value => { if (allowed()) { setCredits(value); setError(false); } }).catch(() => { if (allowed()) setError(true); });
    }
    return () => { current = false; };
  }, [actor.id, uid, attempt]);
  const inList = new Map(shows.map(show => [`${show.mediaType}:${show.tmdbId}`, show]));
  const seenKeys = new Set(actor.seen.map(title => `${title.mediaType}:${title.tmdbId}`));
  shows.filter(show => show.mediaType === 'movie' ? show.seenEpisodes.includes('movie') : show.seenEpisodes.length > 0)
    .forEach(show => seenKeys.add(`${show.mediaType}:${show.tmdbId}`));
  const candidates = useMemo(() => {
    const result = new Map(credits.map(credit => [actorCreditKey(credit), credit]));
    if (origin && origin.tmdbId > 0 && !result.has(`${origin.mediaType}:${origin.tmdbId}`)) result.set(`${origin.mediaType}:${origin.tmdbId}`, { ...fromShow(origin), character: actor.character });
    for (const title of actor.seen) {
      const key = `${title.mediaType}:${title.tmdbId}`;
      if (!result.has(key)) result.set(key, { id: title.tmdbId, media_type: title.mediaType, title: title.title, character: title.character, poster_path: title.posterPath, backdrop_path: title.backdropPath });
    }
    return [...result.values()];
  }, [credits, origin, actor]);
  const today = getTodayStr();
  // #958 : un documentaire ou une émission ne compte pas dans le total « N vus sur M », sauf s'il a été vu ;
  // à venir, il rejoint le haut de la frise quand « Docs et émissions » est actif (revue #1118 : jamais inaccessible).
  const counted = (credit: ActorCredit) => !isSecondaryActorCredit(credit) || seenKeys.has(actorCreditKey(credit));
  const upcoming = (credit: ActorCredit) => (credit.release_date || credit.first_air_date || '') > today;
  const sections = partitionActorCredits(candidates.filter(credit => counted(credit) || (showSecondary && upcoming(credit))), seenKeys, shows, today);
  const total = candidates.filter(counted).length;
  const backdrop = sections.seen[0]?.backdrop_path || origin?.backdropPath;
  const displayName = person?.name || actor.name; // depuis Explorer, seul l'identifiant est connu au départ
  const age = actorAge(person);
  // #958 : la frise couvre toute la carrière ; les projets à venir ouvrent la frise, avant le jalon « Aujourd'hui ».
  const released = candidates.filter(credit => !upcoming(credit));
  const secondaryCount = candidates.filter(isSecondaryActorCredit).length;
  const notable = selectNotableActorCredits(released, today, NOTABLE_MAX);
  const notableKeys = new Set(notable.map(actorCreditKey));
  const pool = released.filter(credit => showSecondary || !isSecondaryActorCredit(credit));
  const bothTypes = pool.some(credit => credit.media_type === 'movie') && pool.some(credit => credit.media_type === 'tv');
  const gridHasSeen = pool.some(credit => seenKeys.has(actorCreditKey(credit)));
  const timeline = sortActorTimeline(pool.filter(credit => (!bothTypes || filter === 'all' || credit.media_type === filter) && (!onlyUnseen || !seenKeys.has(actorCreditKey(credit)))));
  // Retour v1.4.357 : un film encore à l'affiche en France (preuve TMDB release_dates, jamais la seule date) a son jalon.
  // Revue #1119 : la date TMDB du crédit est souvent la sortie mondiale ; la sortie française peut venir des mois plus
  // tard. On sonde donc les preuves FR des films sortis depuis 18 mois (au plus douze, les plus récents).
  const cinemaCandidates = sortActorTimeline(released.filter(credit => credit.media_type === 'movie' && inCinemaWindow(credit.release_date, today, CINEMA_PROBE_DAYS))).slice(0, CINEMA_PROBE_MAX);
  const cinemaProbe = cinemaCandidates.map(actorCreditKey).join(',');
  useEffect(() => {
    let current = true;
    const probe = cinemaCandidates;
    void Promise.all(probe.map(async credit => {
      const result = await tmdb.getParentalRatingDetails(credit.id, 'movie');
      return result.ok && isMovieAtCinema({ ...result.value, id: credit.id, media_type: 'movie', release_date: credit.release_date }) ? actorCreditKey(credit) : null;
    })).then(keys => { if (current) setCinemaKeys(new Set(keys.filter((key): key is string => key !== null))); }).catch(() => undefined);
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- la sonde ne dépend que des identités candidates
  }, [cinemaProbe]);
  const atCinema = timeline.filter(credit => cinemaKeys.has(actorCreditKey(credit)));
  const past = timeline.filter(credit => !cinemaKeys.has(actorCreditKey(credit)));
  const years = groupActorTimeline(past.slice(0, limit));
  const upcomingCredits = sections.future.filter(credit => !bothTypes || filter === 'all' || credit.media_type === filter);
  const leave = (action: () => void) => {
    if (leaving.current) return;
    leaving.current = true;
    const layer = scroll.current?.closest<HTMLElement>('[data-dialog-layer]');
    if (layer && window.history.state?.seenitDialog === layer.dataset.dialogLayer) {
      window.addEventListener('popstate', () => { onClose(); action(); }, { once: true }); window.history.back();
    } else { onClose(); action(); }
  };
  const navigate = (credit: ActorCredit) => leave(() => onOpen(credit.id, credit.media_type));
  const toggleFavorite = () => {
    if (!uid || auth.currentUser?.uid !== uid) return;
    const store = useFavoritePeopleStore.getState();
    if (favorite) store.removePerson(actor.id);
    else store.addPerson({ id: actor.id, name: actor.name, profile_path: actor.profile_path, known_for_department: person?.known_for_department || 'Acting' });
    useToastStore.getState().showToast(favorite ? 'Acteur retiré des favoris' : 'Acteur ajouté aux favoris', 'info');
  };
  const track = async (credit: ActorCredit): Promise<Show> => {
    if (!uid || auth.currentUser?.uid !== uid) throw new Error('Session changée');
    const existing = inList.get(actorCreditKey(credit));
    if (existing) return existing;
    const date = credit.release_date || credit.first_air_date || '';
    const data: Omit<Show, 'id' | 'userId'> = { tmdbId: credit.id, title: credit.title || credit.name || '', mediaType: credit.media_type, posterPath: credit.poster_path || null, backdropPath: credit.backdrop_path || null,
      firstAirDate: date, status: 'plan_to_watch', seenEpisodes: [], episodeRecords: {}, isArchived: false, createdAt: Date.now(), updatedAt: Date.now(),
      ...(credit.media_type === 'tv' && date > getTodayStr() ? { nextEpisodeToAir: { season_number: 1, episode_number: 1, air_date: date } } : {}) };
    const id = await addShow(data);
    if (!id || auth.currentUser?.uid !== uid) throw new Error('Ajout non confirmé');
    return { ...data, id, userId: uid };
  };
  // Les footers des cartes (incontournables, frise) partagent la même action.
  // Un verrou synchrone empêche deux intentions pendant l'attente de la confirmation.
  const runCardAction = async (credit: ActorCredit, operation: () => Promise<unknown>, message: string | null = null, original?: Show, onUndo?: () => Promise<void>) => {
    if (pendingCardAction.current || !uid || auth.currentUser?.uid !== uid) return;
    pendingCardAction.current = actorCreditKey(credit);
    try {
      await operation();
      if (message && auth.currentUser?.uid === uid) useToastStore.getState().showToast(message, 'info', original, onUndo);
    } catch {
      if (auth.currentUser?.uid === uid) useToastStore.getState().showToast('Action impossible. Réessaie.', 'error');
    } finally {
      pendingCardAction.current = null;
    }
  };
  const add = (credit: ActorCredit) => runCardAction(credit, () => track(credit), 'Ajouté à ta liste');
  const toggleWatched = (credit: ActorCredit) => {
    if (!uid || auth.currentUser?.uid !== uid) return;
    // L'identité canonique n'utilise ni le titre ni le rôle joué.
    const current = useShowsStore.getState().shows.find(show => show.mediaType === credit.media_type && Number(show.tmdbId) === credit.id);
    if (!current) return;
    if (credit.media_type === 'tv') {
      const previous = { status: current.status, seenEpisodes: current.seenEpisodes || [], isArchived: current.isArchived };
      const undo = async () => {
        if (auth.currentUser?.uid !== uid) return;
        await updateShow(current.id, { ...previous, updatedAt: Date.now() });
      };
      return runCardAction(credit, () => updateShow(current.id, { status: 'plan_to_watch', seenEpisodes: [], isArchived: false, updatedAt: Date.now() }), 'Série remise dans « À voir »', current, undo);
    }
    // Réutiliser les actions canoniques : provenance manuelle SeenIt et Annuler sans perte de l'historique.
    if (current.seenEpisodes?.includes('movie')) return runCardAction(credit, () => markWatchRecordUnseen(current, null, updateShow));
    if (current.status === 'completed') {
      const undo = async () => {
        if (auth.currentUser?.uid !== uid) return;
        await updateShow(current.id, { status: current.status, seenEpisodes: current.seenEpisodes || [], isArchived: current.isArchived, updatedAt: Date.now() });
      };
      return runCardAction(credit, () => updateShow(current.id, { status: 'plan_to_watch', seenEpisodes: [], isArchived: false, updatedAt: Date.now() }), 'Film remis dans « À voir »', current, undo);
    }
    return runCardAction(credit, () => markMovieWatched(current, updateShow));
  };
  // Une seule carte pour les incontournables et la frise : mêmes actions Ajouter/Vu (#1102).
  const card = (credit: ActorCredit, caption: React.ReactNode) => <div className={`actor-profile__card${notableKeys.has(actorCreditKey(credit)) ? ' is-notable' : ''}`} data-actor-credit={actorCreditKey(credit)} key={actorCreditKey(credit)}><GridMediaCard media={toMedia(credit)} show={inList.get(actorCreditKey(credit))} onShowClick={() => navigate(credit)} onAddClick={() => { void add(credit); }} onToggleWatched={() => { void toggleWatched(credit); }} /><small>{caption}</small></div>;
  const resetLimit = () => setLimit(TIMELINE_STEP);
  const upcomingRow = (credit: ActorCredit) => {
          const tracked = inList.get(actorCreditKey(credit));
          const date = credit.release_date || credit.first_air_date || '';
          const show: Show = tracked ? { ...tracked, firstAirDate: date, ...(credit.media_type === 'tv' ? { nextEpisodeToAir: { season_number: 1, episode_number: 1, air_date: date } } : {}) } : { ...(origin || BLANK_ORIGIN), id: '', tmdbId: credit.id, mediaType: credit.media_type, title: credit.title || credit.name || '', posterPath: credit.poster_path || null, backdropPath: credit.backdrop_path || null, firstAirDate: date, seenEpisodes: [], episodeRecords: {}, status: 'plan_to_watch', isArchived: false, notificationsEnabled: false, nextEpisodeToWatch: undefined, nextEpisodeToAir: credit.media_type === 'tv' ? { season_number: 1, episode_number: 1, air_date: date } : undefined };
          return <div key={actorCreditKey(credit)} data-actor-credit={actorCreditKey(credit)}><UpcomingShowCard compact show={show} ensureTracked={tracked ? undefined : () => track(credit)} onShowClick={() => navigate(credit)} onEpisodeClick={() => navigate(credit)} /></div>;
        };

  return <DialogLayer label={`Acteur : ${person?.name || actor.name}`} onDismiss={onClose} historyMode={historyMode} blocking={false} data-media-layer="" className="actor-profile-overlay">
    <div className="actor-profile" ref={scroll} data-actor-profile>
      <header className="actor-profile__header">
        {backdrop && <img className="actor-profile__backdrop" src={imageUrl(backdrop, 'w780')!} alt="" />}
        <button type="button" className="actor-profile__back" aria-label="Fermer la fiche acteur" data-dialog-initial-focus onClick={onClose}><ArrowLeft size={22} /></button>
        <button type="button" className={`actor-profile__heart${favorite ? ' is-favorite' : ''}`} aria-label={favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} aria-pressed={favorite} onClick={toggleFavorite}><Heart size={22} fill={favorite ? 'currentColor' : 'none'} /></button>
        <div className="actor-profile__identity"><div className={`actor-profile__portrait${favorite ? ' is-favorite' : ''}`}>{displayName[0]}{(person?.profile_path || actor.profile_path) && <img src={imageUrl(person?.profile_path || actor.profile_path, 'w300')!} alt="" />}</div>
        <div><h2>{person?.name || actor.name}</h2><p>{[person?.known_for_department === 'Acting' ? 'Acteur' : person?.known_for_department, age !== null ? `${age} ans` : '', person?.place_of_birth].filter(Boolean).join(' · ')}</p><p className="actor-profile__stat">{sections.seen.length ? `${sections.seen.length} vu${sections.seen.length > 1 ? 's' : ''} sur ${total}` : `${total} titre${total > 1 ? 's' : ''}`}</p></div></div>
      </header>
      <div className="actor-profile__content">
        {notable.length >= 2 && released.length > notable.length && <section className="actor-profile__notable"><h3>Incontournables</h3><div className="actor-profile__rail">{notable.map(credit => card(credit, actorRole(credit.character, person?.gender)))}</div></section>}
        {(pool.length > 0 || secondaryCount > 0 || sections.future.length > 0) && <section ref={filmographyReveal.containerRef} className="actor-profile__filmography"><h3>Sa filmographie</h3>
          <div className="actor-profile__tabs" role="group" aria-label="Filtrer la filmographie">
            {bothTypes && (['all', 'movie', 'tv'] as const).map(type => <button key={type} type="button" aria-pressed={filter === type} onClick={() => { setFilter(type); resetLimit(); }}>{type === 'all' ? 'Tout' : type === 'movie' ? 'Films' : 'Séries'}</button>)}
            {gridHasSeen && <button type="button" aria-pressed={onlyUnseen} onClick={() => { setOnlyUnseen(value => !value); resetLimit(); }}>Non vus</button>}
            {secondaryCount > 0 && <button type="button" aria-pressed={showSecondary} onClick={() => { setShowSecondary(value => !value); resetLimit(); }}>Docs et émissions · {secondaryCount}</button>}
          </div>
          {timeline.length === 0 && upcomingCredits.length === 0 ? <p className="actor-profile__empty">Aucun titre avec ces filtres.</p> : <ol className="actor-timeline">
            {upcomingCredits.length > 0 && <li className="actor-timeline__year is-future"><h4><span>À venir</span><small>{upcomingCredits.length} projet{upcomingCredits.length > 1 ? 's' : ''}</small></h4><div className="actor-profile__upcoming">{upcomingCredits.map(upcomingRow)}</div></li>}
            {upcomingCredits.length > 0 && timeline.length > 0 && <li className="actor-timeline__now" aria-hidden="true"><span>Aujourd'hui</span></li>}
            {atCinema.length > 0 && <li className="actor-timeline__year is-cinema"><h4><span>Au cinéma</span><small>en ce moment</small></h4><div className="actor-profile__grid">{atCinema.map(credit => card(credit, actorRole(credit.character, person?.gender)))}</div></li>}
            {years.map(group => <li key={group.year || 'inconnue'} className="actor-timeline__year">
            <h4><span>{group.year || 'Date inconnue'}</span><small>{group.credits.length} titre{group.credits.length > 1 ? 's' : ''}</small></h4>
            <div className="actor-profile__grid">{group.credits.map(credit => card(credit, <>{notableKeys.has(actorCreditKey(credit)) && <><span className="actor-profile__star" aria-hidden="true">★ </span><span className="sr-only">Incontournable · </span></>}{actorRole(credit.character, person?.gender)}</>))}</div>
          </li>)}</ol>}
          <LoadMore previews={past.slice(limit, limit + 3).map(credit => ({ key: actorCreditKey(credit), initial: (credit.title || credit.name || '?')[0], imagePath: credit.poster_path }))} remainingCount={past.length - limit} step={TIMELINE_STEP} onLoad={() => { filmographyReveal.focusItem(limit); setLimit(value => value + TIMELINE_STEP); }} />
        </section>}
        {error && <p className="actor-profile__error">Certains détails sont indisponibles. <button type="button" onClick={() => { setError(false); setAttempt(value => value + 1); }}>Réessayer</button></p>}
        {person?.biography && <Biography text={person.biography} />}
      </div>
    </div>
  </DialogLayer>;
}
