import { useEffect, useMemo, useState } from 'react';
import { CheckCheck, Newspaper, RefreshCw } from 'lucide-react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import type { Show } from '../types';
import { auth, db } from '../lib/firebase';
import { readUserScopedJson, writeUserScopedJson } from '../lib/userIsolation';
import { openExternalUrl } from '../lib/utils';
import { SettingsSubscreen } from './settings/SettingsUi';
import { TrailerModal, type TrailerVideo } from './TrailerModal';
import { imageUrl } from '../features/watchlist/seriesCardPresentation';
import { mergeNewsEntries, newsAge, newsDayGroup, rememberRead, scoopEntries, structuredEntries, videoEntries, type NewsCategory, type NewsFeedEntry, type StructuredNews } from '../features/news/newsFeedV2';
import { readNewsV2Cache, refreshNewsV2, type NewsV2Cache } from '../features/news/newsFeedLoader';
import './newsScreen.css';

/** État « lu » des scoops et vidéos, à part de `readNewsIds` (que la cloche élague hors de `users/{uid}/news`). */
export const READ_SCOOP_IDS_FIELD = 'read_scoop_ids';

const BADGES: Record<string, { label: string; tone: string }> = {
  SCOOP: { label: '★ Scoop', tone: 'gold' },
  CASTING: { label: 'Casting', tone: 'violet' },
  TRAILER_NEWS: { label: 'Bande-annonce', tone: 'rose' },
  RENEWED_NEWS: { label: 'Renouvelée', tone: 'green' },
  CANCELED_NEWS: { label: 'Annulée', tone: 'rose' },
  TRAILER: { label: '▶ Bande-annonce', tone: 'rose' },
  TEASER: { label: '▶ Teaser', tone: 'rose' },
  NEW_SEASON: { label: 'Nouvelle saison', tone: 'green' },
  RENEWED: { label: 'Renouvelée', tone: 'green' },
  CANCELED: { label: 'Annulée', tone: 'rose' },
  DATE_ANNOUNCED: { label: 'Date annoncée', tone: 'sky' },
  FINAL_SEASON: { label: 'Dernière saison', tone: 'violet' },
  ENDED: { label: 'Terminée', tone: 'muted' },
  AUTO_ARCHIVED: { label: 'Archivée', tone: 'muted' },
};

const TABS: Array<{ id: 'all' | NewsCategory; label: string }> = [
  { id: 'all', label: 'Tout' }, { id: 'scoop', label: 'Scoops' }, { id: 'season', label: 'Saisons' }, { id: 'video', label: 'Vidéos' },
];
const GROUP_LABEL = { today: 'Aujourd’hui', week: 'Cette semaine', earlier: 'Plus tôt' } as const;

interface Props {
  shows: Show[];
  news: StructuredNews[];
  readNewsIds: string[];
  onClose: () => void;
  onOpenShow: (show: Show) => void;
  /** Faits SeenIt lus : même enregistrement que la cloche (`readNewsIds`). */
  onReadNews: (newsIds: string[]) => void;
}

/** #1211 — Écran Actualités : faits SeenIt, scoops presse et bandes-annonces récentes des séries suivies. */
export function NewsScreen({ shows, news, readNewsIds, onClose, onOpenShow, onReadNews }: Props) {
  const uid = auth.currentUser?.uid;
  const [cache, setCache] = useState<NewsV2Cache>(() => readNewsV2Cache(uid));
  const [refreshing, setRefreshing] = useState(false);
  const [readScoops, setReadScoops] = useState<string[]>(() => readUserScopedJson<string[]>(uid, READ_SCOOP_IDS_FIELD, []));
  const [tab, setTab] = useState<'all' | NewsCategory>('all');
  const [trailer, setTrailer] = useState<TrailerVideo[] | null>(null);
  const [now] = useState(() => Date.now());

  const refresh = (force: boolean) => {
    if (!uid) return;
    setRefreshing(true);
    void refreshNewsV2(uid, shows, { force }).then(next => { if (auth.currentUser?.uid === uid) setCache(next); }).finally(() => setRefreshing(false));
  };
  useEffect(() => {
    refresh(false);
    if (!uid) return;
    // Lecture faite sur un autre appareil : fusion une fois à l'ouverture.
    void getDoc(doc(db, 'users', uid, 'settings', 'news_preferences')).then(snapshot => {
      const remote: unknown = snapshot.exists() ? snapshot.data()?.readScoopIds : null;
      if (!Array.isArray(remote) || auth.currentUser?.uid !== uid) return;
      const merged = rememberRead(readUserScopedJson<string[]>(uid, READ_SCOOP_IDS_FIELD, []), remote.filter((id): id is string => typeof id === 'string'));
      setReadScoops(merged); writeUserScopedJson(uid, READ_SCOOP_IDS_FIELD, merged);
    }).catch(() => undefined);
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  const entries = useMemo(() => mergeNewsEntries(
    structuredEntries(news, shows),
    scoopEntries(cache.scoops, shows),
    ...shows.map(show => videoEntries(show, cache.videos[String(show.tmdbId)], now)),
  ), [news, shows, cache, now]);
  const isRead = (entry: NewsFeedEntry) => entry.newsId ? readNewsIds.includes(entry.newsId) : readScoops.includes(entry.id);
  const visible = entries.filter(entry => tab === 'all' || entry.category === tab);
  const unread = entries.filter(entry => !isRead(entry));

  const markRead = (items: NewsFeedEntry[]) => {
    if (!uid || auth.currentUser?.uid !== uid) return;
    const newsIds = items.flatMap(item => item.newsId && !readNewsIds.includes(item.newsId) ? [item.newsId] : []);
    if (newsIds.length) onReadNews(newsIds);
    const scoopIds = items.filter(item => !item.newsId && !readScoops.includes(item.id)).map(item => item.id);
    if (!scoopIds.length) return;
    const next = rememberRead(readScoops, scoopIds);
    setReadScoops(next); writeUserScopedJson(uid, READ_SCOOP_IDS_FIELD, next);
    void setDoc(doc(db, 'users', uid, 'settings', 'news_preferences'), { readScoopIds: next }, { merge: true }).catch(() => undefined);
  };
  const open = (entry: NewsFeedEntry) => {
    markRead([entry]);
    if (entry.video) setTrailer([entry.video]);
    else if (entry.url) void openExternalUrl(entry.url);
    else onOpenShow(entry.show);
  };

  const groups = (['today', 'week', 'earlier'] as const)
    .map(group => ({ group, items: visible.filter(entry => newsDayGroup(entry.at, now) === group) }))
    .filter(group => group.items.length);

  return <SettingsSubscreen title="Actualités" onClose={onClose}>
    <section className="news-screen" aria-label="Actualités">
      <div className="news-screen__summary">
        <span className={unread.length ? 'news-screen__pill' : undefined}>{unread.length ? `${unread.length} nouvelle${unread.length > 1 ? 's' : ''}` : entries.length ? 'Tout est lu' : ''}</span>
        <span className="news-screen__actions">
          <button type="button" aria-label="Actualiser" disabled={refreshing} onClick={() => refresh(true)}><RefreshCw size={16} className={refreshing ? 'news-screen__spin' : undefined} /></button>
          {unread.length > 0 && <button type="button" onClick={() => markRead(unread)}><CheckCheck size={16} />Tout lu</button>}
        </span>
      </div>
      <div className="news-screen__tabs" role="tablist" aria-label="Filtrer les actualités">
        {TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}>{item.label}</button>)}
      </div>
      {!visible.length && <div className="news-screen__empty"><Newspaper size={28} /><strong>{refreshing ? 'Recherche des nouveautés…' : 'Rien de neuf pour l’instant'}</strong>
        <p>Les scoops de la presse, les nouvelles saisons et les bandes-annonces de tes séries apparaîtront ici.</p></div>}
      {groups.map(({ group, items }) => <div key={group} className="news-screen__group">
        <h3>{GROUP_LABEL[group]}</h3>
        {items.map(entry => {
          const badge = BADGES[entry.badge] ?? { label: 'Actualité', tone: 'muted' };
          const poster = imageUrl(entry.show.posterPath, 'w185');
          return <button key={entry.id} type="button" data-news-id={entry.id} className={`news-card${isRead(entry) ? ' news-card--read' : ''}`} onClick={() => open(entry)}>
            <span className="news-card__poster" aria-hidden="true">{poster ? <img src={poster} alt="" loading="lazy" onError={event => { event.currentTarget.style.visibility = 'hidden'; }} /> : null}</span>
            <span className="news-card__body">
              <span className={`news-card__badge news-card__badge--${badge.tone}`}>{badge.label}</span>
              <small className="news-card__show">{entry.show.title}</small>
              <strong>{entry.title}</strong>
              {entry.summary && <small className="news-card__summary">{entry.summary}</small>}
              <small className="news-card__meta"><i className={`news-card__source news-card__source--${entry.category}`} />{entry.meta} · {newsAge(entry.at, now)}</small>
            </span>
            {!isRead(entry) && <i className="news-card__dot" aria-label="non lue" />}
          </button>;
        })}
      </div>)}
      {entries.some(entry => entry.url) && <p className="news-screen__credit">Scoops : AlloCiné, Écran Large et TVLine. Toucher un scoop ouvre l’article sur le site de la source.</p>}
    </section>
    {trailer && <TrailerModal videos={trailer} onClose={() => setTrailer(null)} />}
  </SettingsSubscreen>;
}
