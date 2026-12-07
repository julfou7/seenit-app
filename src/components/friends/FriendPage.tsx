import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Send } from 'lucide-react';
import type { Show } from '../../types';
import { tmdb, type TMDBMedia } from '../../features/shows/tmdbClient';
import type { FriendCardItem, FriendSummary } from '../../features/friends/friendsCore';
import { useFriendsStore } from '../../features/friends/friendsStore';
import { formatFriendAgo } from '../../features/friends/friendPresentation';
import { friendPosterPath } from '../../features/friends/friendCardBuilder';
import { afterHistorySettles, bothWaiting, friendHistoryRows, friendOnlyTitles, friendSameEpisode, friendTogether, mediaKey, recommendableTitles } from '../../features/friends/friendPage';
import { buildHistoryRows, historyPeriodSummary, indexHistoryPeriods, type TimelineEntry } from '../../features/history/historyTimeline';
import { formatHistoryRowDate, historyLocalDayKey } from '../../features/history/historyPresentation';
import { markWatchCardEpisode } from '../../features/watchlist/watchCardResume';
import { markEpisodeWatched } from '../../features/shows/markEpisodeWatched';
import { getTodayStr } from '../../lib/utils';
import { useShows } from '../../hooks/useShows';
import { useToastStore } from '../../store/toastStore';
import { ContinueWatchingCard } from '../cards/ContinueWatchingCard';
import { UpcomingShowCard } from '../cards/UpcomingShowCard';
import { HistoryEntryRow } from '../HistoryEntryRow';
import { GridMediaCard } from '../GridMediaCard';
import { SettingsConfirm } from '../settings/SettingsUi';
import { FriendAvatar } from './FriendBits';
import '../historyEntryRow.css';

const FRIEND_CARD_STYLE = { boxShadow: 'inset 0 0 0 1px rgba(142,162,255,0.28)' };

function Section({ title, count, hint, children }: { title: string; count?: number; hint?: string; children: ReactNode }) {
  return <section className="flex flex-col gap-2" aria-label={title}>
    <div className="home-section-heading flex items-center">
      <h3 className="text-[20px] font-extrabold text-white"><span className="home-section-name">{title}</span>{count !== undefined && <span className="home-count text-zinc-400"> {count}</span>}</h3>
      {hint && <span className="ml-auto text-[12.5px] text-zinc-500">{hint}</span>}
    </div>
    {children}
  </section>;
}

const Rail = ({ children }: { children: ReactNode }) =>
  <div className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 [&>*]:w-[128px] [&>*]:shrink-0 [&>*]:snap-start">{children}</div>;

function tmdbMedia(k: string, title: string, poster?: string | null, backdrop?: string | null): TMDBMedia {
  const [type, id] = k.split(':');
  return { id: Number(id), media_type: type, ...(type === 'movie' ? { title } : { name: title }), poster_path: poster ?? null, backdrop_path: backdrop ?? null };
}

interface HistoryEntry extends TimelineEntry { row: ReturnType<typeof friendHistoryRows>[number] }

/**
 * SEENIT-SOCIAL-001 — Page d'un ami (retour du 03/12) : ce que nous regardons en même temps (mes cartes Reprendre,
 * l'ami posé sur la barre), son historique, ce qu'il regarde et pas moi, ce que nous attendons tous les deux et mes
 * titres à lui recommander. Uniquement des composants existants ; aucun titre d'épisode que je n'ai pas vu.
 */
export function FriendPage({ friend, onOpenMedia, onClose }: { friend: FriendSummary; onOpenMedia: (tmdbId: number, mediaType: 'tv' | 'movie') => void; onClose: () => void }) {
  const { shows, addShow, deleteShow } = useShows();
  const remove = useFriendsStore(state => state.remove);
  const recommend = useFriendsStore(state => state.recommend);
  const showToast = useToastStore(state => state.showToast);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [sent, setSent] = useState<string[]>([]);
  const now = Date.now();
  const today = getTodayStr();
  const mine = useMemo(() => new Map(shows.map(show => [mediaKey(show), show])), [shows]);
  const items = friend.card?.items ?? [];
  const history = friend.card?.history ?? [];
  const together = useMemo(() => friendTogether(items, mine, friend.name), [items, mine, friend.name]);
  const same = useMemo(() => friendSameEpisode(history, mine, now), [history, mine]);
  const rows = useMemo(() => friendHistoryRows(history, items, mine), [history, items, mine]);
  const onlyHis = useMemo(() => friendOnlyTitles(items, mine), [items, mine]);
  const waiting = useMemo(() => bothWaiting(shows, items, today), [shows, items, today]);
  const toRecommend = useMemo(() => recommendableTitles(shows, items), [shows, items]);
  // « Il regarde, pas toi » reprend la grille d'Explorer (retour du 04/12) : note, diffuseur, type et année viennent des
  // détails TMDB (en cache). La carte de l'ami suffit en attendant, et son affiche manquante (avant 1.4.365) y est reprise.
  const [details, setDetails] = useState<Record<string, TMDBMedia>>({});
  useEffect(() => {
    let active = true;
    for (const item of onlyHis) {
      const [type, id] = item.k.split(':');
      const mediaType = type === 'movie' ? 'movie' : 'tv';
      void tmdb.getMediaDetails(Number(id), mediaType).then(result => {
        const value = result.ok ? result.value as Partial<TMDBMedia> | null : null;
        if (!active || !value) return;
        const media = { ...tmdbMedia(item.k, item.t, item.p ?? friendPosterPath(value.poster_path), item.b), vote_average: value.vote_average, first_air_date: value.first_air_date, release_date: value.release_date } as TMDBMedia;
        setDetails(previous => previous[item.k] ? previous : { ...previous, [item.k]: media });
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [onlyHis]);
  const commonSeries = items.filter(item => item.k.startsWith('tv:') && mine.has(item.k)).length;
  const periods = useMemo(() => {
    const entries: HistoryEntry[] = rows.map(row => {
      const [type, id] = row.k.split(':');
      const [season, episode] = (row.code ?? '').match(/\d+/g)?.map(Number) ?? [0, 0];
      return { key: row.key, showId: id, mediaType: type === 'movie' ? 'movie' : 'tv', season, episode, watchedAt: row.at, row };
    });
    return [...indexHistoryPeriods(buildHistoryRows(entries), now).values()];
  }, [rows]);

  const open = (k: string) => {
    const [type, id] = k.split(':');
    // Les feuilles se ferment (leur entrée Retour est nettoyée au démontage) avant d'ouvrir la fiche. La fiche n'est
    // ouverte qu'une fois l'historique revenu en place : ouverte plus tôt, le Retour des deux feuilles la refermait
    // aussitôt (retour du 04/12, vérifié dans le navigateur : toucher un titre ramenait à l'accueil).
    useFriendsStore.getState().openFriend(null);
    useFriendsStore.getState().setListOpen(false);
    afterHistorySettles(() => onOpenMedia(Number(id), type === 'movie' ? 'movie' : 'tv'));
  };
  const add = async (item: FriendCardItem) => {
    if (mine.has(item.k)) return;
    const [type, id] = item.k.split(':');
    const tv = type === 'tv';
    const data = { tmdbId: Number(id), title: item.t, posterPath: item.p ?? null, backdropPath: item.b ?? null, mediaType: tv ? 'tv' as const : 'movie' as const,
      episodeRecords: {}, status: tv ? 'plan_to_watch' as const : 'watching' as const, updatedAt: Date.now(), createdAt: Date.now(), seenEpisodes: [], isArchived: false };
    const newId = await addShow(data);
    showToast(tv ? `« ${item.t} » ajoutée à votre suivi` : `« ${item.t} » ajouté à vos films à voir`, 'follow', { ...data, id: newId, userId: '' } as Show, async () => { if (newId) await deleteShow(newId); });
  };
  const sendRecommendation = async (show: Show) => {
    const key = mediaKey(show);
    if (sent.includes(key)) return;
    setSent(previous => [...previous, key]);
    const result = await recommend(friend.uid, { mediaType: show.mediaType, tmdbId: Number(show.tmdbId), title: show.title, posterPath: show.posterPath });
    if (result.ok) showToast(`« ${show.title} » recommandé à ${friend.name}`, 'info');
    else { setSent(previous => previous.filter(entry => entry !== key)); showToast(result.message, 'error'); }
  };

  return <div className="flex flex-col gap-7 pb-4">
    {friend.card && (commonSeries > 0 || together.length > 0) && <div className="-mt-1.5 flex flex-wrap gap-2">
      {commonSeries > 0 && <span className="flex h-9 items-center rounded-[10px] bg-white/[0.04] px-3 text-[14px] font-semibold text-zinc-100 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]">{commonSeries} série{commonSeries > 1 ? 's' : ''} en commun</span>}
      {together.length > 0 && <span className="flex h-9 items-center rounded-[10px] bg-white/[0.04] px-3 text-[14px] font-semibold text-zinc-100 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]">{together.length} en même temps</span>}
    </div>}
    {!friend.card && <p className="text-[14px] text-zinc-400">{friend.sharingOff ? `${friend.name} ne partage pas son activité pour le moment.` : `L’activité de ${friend.name} arrivera dès sa prochaine ouverture de SeenIt.`}</p>}

    {together.length > 0 && <Section title="En même temps" count={together.length}>
      {/* Chaque carte (88vw) dans sa propre case : la suivante dépasse à droite sans chevaucher (retour du 04/12). */}
      <div data-friend-together-rail="" className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-2.5 overflow-x-auto px-4 [scrollbar-width:none] [&>*]:shrink-0 [&>*]:snap-start">{together.map(entry => <div key={entry.show.id}><ContinueWatchingCard show={entry.show} today={today} layout="rail" detail={entry.detail}
        onShowClick={() => open(entry.item.k)} onMarkAsSeen={show => markWatchCardEpisode(show, getTodayStr(), markEpisodeWatched)} /></div>)}</div>
      {same && <div className="flex items-center gap-3 rounded-[20px] bg-[rgba(24,24,27,0.7)] p-3.5" style={FRIEND_CARD_STYLE} data-friend-same-episode="">
        <FriendAvatar uid={friend.uid} name={friend.name} photo={friend.photo} size={36} ring="#18181b" />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[15px] font-bold text-white">Vous avez vu le même épisode</span>
          <span className="mt-0.5 block text-[12.5px] text-zinc-400"><span className="seenit-media-title font-bold">{same.show.title}</span> · <strong className="text-white">{same.code}</strong> · vu par {friend.name} {formatFriendAgo(same.at, now)}</span>
        </span>
      </div>}
    </Section>}

    {periods.length > 0 && <Section title="Son historique" hint={`${rows.length} derniers visionnages`}>
      <div className="history-timeline">{periods.map(period => {
        const summary = historyPeriodSummary(period.rows, () => null);
        return <section key={period.key} className={`history-period${period.today ? ' history-period--today' : ''}`}>
          <h4 className="history-period__heading"><span className="home-section-name">{period.label}</span></h4>
          <p className="history-period__summary">{[summary.episodes ? `${summary.episodes} épisode${summary.episodes > 1 ? 's' : ''}` : '', summary.films ? `${summary.films} film${summary.films > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')}</p>
          <div className="history-entry-list">{period.rows.map(({ item }) => {
            const row = (item as HistoryEntry).row;
            const clock = new Date(row.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
            return <div key={row.key} className="history-entry-host"><HistoryEntryRow title={row.title} code={row.code} episodeTitle={row.note}
              date={formatHistoryRowDate(row.at)} clock={clock} today={historyLocalDayKey(row.at) === historyLocalDayKey(now)} timestamp={row.at}
              images={row.images} label={`${row.title}${row.code ? ` ${row.code}` : ''}, vu par ${friend.name}`} onOpen={() => open(row.k)} /></div>;
          })}</div>
        </section>;
      })}</div>
    </Section>}

    {onlyHis.length > 0 && <Section title="Il regarde, pas toi" count={onlyHis.length}>
      {/* Les classes de la grille d'Explorer, sans `explorer-grid` : sur grand écran elle passe à six colonnes, trop pour ce panneau de 448 px (revue #1136). */}
      <div data-friend-explore-grid="" className="-mx-1 grid grid-cols-3 gap-x-1.5 gap-y-4 px-1">{onlyHis.map(item => <div key={item.k} className="min-w-0">
        <GridMediaCard media={details[item.k] ?? tmdbMedia(item.k, item.t, item.p, item.b)} show={mine.get(item.k)} onShowClick={() => open(item.k)} onAddClick={() => void add(item)} />
      </div>)}</div>
    </Section>}

    {waiting.length > 0 && <Section title="Vous attendez tous les deux" count={waiting.length}>
      <div className="flex flex-col gap-3">{waiting.map(show => <UpcomingShowCard key={show.id} show={show} layout="list" note={`${friend.name} aussi`}
        onShowClick={() => open(mediaKey(show))} onEpisodeClick={() => open(mediaKey(show))} />)}</div>
    </Section>}

    {friend.card && toRecommend.length > 0 && <Section title={`À recommander à ${friend.name}`} count={toRecommend.length}>
      <Rail>{toRecommend.map(show => <div key={show.id}><GridMediaCard media={tmdbMedia(mediaKey(show), show.title, friendPosterPath(show.posterPath), friendPosterPath(show.backdropPath))} show={show} hideBadges
        posterSrc={show.posterPath?.startsWith('http') ? show.posterPath : undefined} onShowClick={() => open(mediaKey(show))}
        action={{ label: sent.includes(mediaKey(show)) ? 'Recommandé' : 'Recommander', ariaLabel: `Recommander ${show.title} à ${friend.name}`, icon: <Send size={13} />, disabled: sent.includes(mediaKey(show)), onSelect: () => void sendRecommendation(show) }} /></div>)}</Rail>
    </Section>}

    {/* Retour du 04/12 : action rare, en petit et centrée en bas de page. */}
    <button type="button" onClick={() => setConfirmRemove(true)} data-friend-remove="" className="self-center px-3 py-2 text-[12px] font-medium text-zinc-600 active:text-zinc-400">Retirer {friend.name} de mes amis</button>
    {confirmRemove && <SettingsConfirm title={`Retirer ${friend.name} ?`} body="Vous ne verrez plus l’activité l’un de l’autre. Tu pourras l’ajouter à nouveau avec son code." confirmLabel="Retirer"
      onCancel={() => setConfirmRemove(false)} onConfirm={() => { setConfirmRemove(false); void remove(friend.uid).then(ok => {
        // Un échec garde la page ouverte et le dit ; seule la page de cet ami se ferme (revue #1128).
        if (ok) { if (useFriendsStore.getState().openFriendUid === friend.uid) onClose(); }
        else showToast(`Impossible de retirer ${friend.name} pour le moment. Réessaie.`, 'error');
      }); }} />}
  </div>;
}
