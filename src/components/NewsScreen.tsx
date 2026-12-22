import { useEffect, useMemo, useState } from 'react';
import { CheckCheck, ExternalLink, Newspaper, RefreshCw, X } from 'lucide-react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import type { Show } from '../types';
import { auth, db } from '../lib/firebase';
import { readUserScopedJson, writeUserScopedJson } from '../lib/userIsolation';
import { openExternalUrl } from '../lib/utils';
import { SettingsSubscreen } from './settings/SettingsUi';
import { TrailerModal, type TrailerVideo } from './TrailerModal';
import { imageUrl } from '../features/watchlist/seriesCardPresentation';
import { buildNewsEntries, newsAge, newsEntryGroup, rememberRead, visibleNewsEntries, type NewsCategory, type NewsFeedEntry, type StructuredNews } from '../features/news/newsFeedV2';
import { readNewsV2Cache, refreshNewsV2, type NewsV2Cache } from '../features/news/newsFeedLoader';
import { useToastStore } from '../store/toastStore';
import { HomeNoticeSwipe } from './cards/HomeNoticeSwipe';
import './newsScreen.css';

/** État « lu » des scoops et vidéos, à part de `readNewsIds` (que la cloche élague hors de `users/{uid}/news`). */
export const READ_SCOOP_IDS_FIELD = 'read_scoop_ids';
/** Cartes retirées d'un glissement à droite, sur l'appareil et dans `news_preferences.dismissedIds`. */
export const DISMISSED_NEWS_IDS_FIELD = 'dismissed_news_ids';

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
  MOVIE_CINEMA: { label: 'Au cinéma', tone: 'sky' },
  MOVIE_STREAMING: { label: 'En streaming', tone: 'green' },
  MOVIE_TV: { label: 'À la télé', tone: 'violet' },
};

const TABS: Array<{ id: 'all' | NewsCategory; label: string }> = [
  { id: 'all', label: 'Tout' }, { id: 'scoop', label: 'Scoops' }, { id: 'season', label: 'Sorties' }, { id: 'video', label: 'Vidéos' },
];
const GROUP_LABEL = { today: 'Aujourd’hui', week: 'Cette semaine', earlier: 'Plus tôt', upcoming: 'Prochaines sorties' } as const;

interface Props {
  shows: Show[];
  news: StructuredNews[];
  readNewsIds: string[];
  onClose: () => void;
  onOpenShow: (show: Show) => void;
  /** Faits SeenIt lus : même enregistrement que la cloche (`readNewsIds`). */
  onReadNews: (newsIds: string[]) => void;
}

const initials = (title: string) => title.split(/\s+/).filter(word => /^[\p{L}\p{N}]/u.test(word)).slice(0, 2).map(word => word[0].toUpperCase()).join('');

/** Affiche du média, sinon sa grande image, sinon ses initiales (TMDB n'a pas toujours d'affiche pour une série annoncée). */
function NewsPoster({ show, size }: { show: Show; size: 'w185' | 'w342' }) {
  const [failed, setFailed] = useState(false);
  const source = imageUrl(show.posterPath, size) || imageUrl(show.backdropPath, 'w300');
  return source && !failed
    ? <img src={source} alt="" loading="lazy" onError={() => setFailed(true)} />
    : <span className="news-card__initials">{initials(show.title)}</span>;
}

const sourceName = (entry: NewsFeedEntry) => entry.meta.split(' · ')[0];

/** Résumé d'un scoop dans l'application ; l'article complet reste sur le site de la source. */
function ScoopSheet({ entry, now, onClose, onOpenShow }: { entry: NewsFeedEntry; now: number; onClose: () => void; onOpenShow: (show: Show) => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const badge = BADGES[entry.badge] ?? { label: 'Actualité', tone: 'muted' };
  return <div className="news-sheet" role="dialog" aria-modal="true" aria-label={entry.title} onClick={onClose}>
    <div className="news-sheet__panel" onClick={event => event.stopPropagation()}>
      <button type="button" className="news-sheet__close" aria-label="Fermer" onClick={onClose}><X size={20} /></button>
      <div className="news-sheet__head">
        <span className="news-card__poster" aria-hidden="true"><NewsPoster show={entry.show} size="w185" /></span>
        <span className="news-card__body">
          <span className={`news-card__badge news-card__badge--${badge.tone}`}>{badge.label}</span>
          <small className="news-card__show">{entry.show.title}</small>
          <small className="news-card__meta"><i className="news-card__source news-card__source--scoop" />{entry.meta} · {newsAge(entry.at, now)}</small>
        </span>
      </div>
      <h3 className="news-sheet__title">{entry.title}</h3>
      <div className="news-sheet__summary">
        {(entry.summary || 'La source n’a pas fourni de résumé pour cet article.').split(/\n{2,}/).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      </div>
      <p className="news-sheet__note">Résumé fourni par {sourceName(entry)} dans son flux d’actualités.</p>
      <div className="news-sheet__actions">
        {entry.url && <button type="button" className="news-sheet__primary" onClick={() => void openExternalUrl(entry.url!)}><ExternalLink size={16} />Lire l’article sur {sourceName(entry)}</button>}
        <button type="button" className="news-sheet__secondary" onClick={() => { onClose(); onOpenShow(entry.show); }}>Voir {entry.show.mediaType === 'movie' ? 'le film' : 'la série'}</button>
      </div>
    </div>
  </div>;
}

/** #1211 — Écran Actualités : faits SeenIt, scoops presse, bandes-annonces et sorties des séries et films suivis. */
export function NewsScreen({ shows, news, readNewsIds, onClose, onOpenShow, onReadNews }: Props) {
  const uid = auth.currentUser?.uid;
  const [cache, setCache] = useState<NewsV2Cache>(() => readNewsV2Cache(uid));
  const [refreshing, setRefreshing] = useState(false);
  const [readScoops, setReadScoops] = useState<string[]>(() => readUserScopedJson<string[]>(uid, READ_SCOOP_IDS_FIELD, []));
  const [tab, setTab] = useState<'all' | NewsCategory>('all');
  const [trailer, setTrailer] = useState<TrailerVideo[] | null>(null);
  const [scoop, setScoop] = useState<NewsFeedEntry | null>(null);
  const [dismissed, setDismissed] = useState<string[]>(() => readUserScopedJson<string[]>(uid, DISMISSED_NEWS_IDS_FIELD, []));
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
      if (!snapshot.exists() || auth.currentUser?.uid !== uid) return;
      const ids = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : null;
      const remoteRead = ids(snapshot.data()?.readScoopIds);
      if (remoteRead) {
        const merged = rememberRead(readUserScopedJson<string[]>(uid, READ_SCOOP_IDS_FIELD, []), remoteRead);
        setReadScoops(merged); writeUserScopedJson(uid, READ_SCOOP_IDS_FIELD, merged);
      }
      const remoteDismissed = ids(snapshot.data()?.dismissedIds);
      if (remoteDismissed) {
        const merged = rememberRead(readUserScopedJson<string[]>(uid, DISMISSED_NEWS_IDS_FIELD, []), remoteDismissed);
        setDismissed(merged); writeUserScopedJson(uid, DISMISSED_NEWS_IDS_FIELD, merged);
      }
    }).catch(() => undefined);
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  const entries = useMemo(() => visibleNewsEntries(buildNewsEntries(news, shows, cache, now), dismissed), [news, shows, cache, now, dismissed]);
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
  const saveDismissed = (next: string[]) => {
    if (!uid || auth.currentUser?.uid !== uid) return;
    setDismissed(next); writeUserScopedJson(uid, DISMISSED_NEWS_IDS_FIELD, next);
    void setDoc(doc(db, 'users', uid, 'settings', 'news_preferences'), { dismissedIds: next }, { merge: true }).catch(() => undefined);
  };
  /** Glisser à droite retire la carte (comme une notification), la marque lue et propose « Annuler ». */
  const dismiss = (entry: NewsFeedEntry) => {
    if (!uid || auth.currentUser?.uid !== uid) return;
    markRead([entry]);
    saveDismissed(rememberRead(readUserScopedJson<string[]>(uid, DISMISSED_NEWS_IDS_FIELD, []), [entry.id]));
    useToastStore.getState().showToast('Actualité retirée', 'info', entry.show, () => {
      if (auth.currentUser?.uid !== uid) return;
      saveDismissed(readUserScopedJson<string[]>(uid, DISMISSED_NEWS_IDS_FIELD, []).filter(id => id !== entry.id));
    });
  };
  const open = (entry: NewsFeedEntry) => {
    markRead([entry]);
    if (entry.video) setTrailer([entry.video]);
    else if (entry.category === 'scoop') setScoop(entry);
    else onOpenShow(entry.show);
  };

  const groups = (['today', 'week', 'earlier', 'upcoming'] as const)
    .map(group => {
      const items = visible.filter(entry => newsEntryGroup(entry, now) === group);
      // Prochaines sorties : la plus proche d'abord.
      return { group, items: group === 'upcoming' ? [...items].sort((a, b) => a.at - b.at) : items };
    })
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
        <p>Les scoops de la presse, les nouvelles saisons, les sorties de tes films à voir et les bandes-annonces apparaîtront ici.</p></div>}
      {groups.map(({ group, items }) => <div key={group} className="news-screen__group">
        <h3>{GROUP_LABEL[group]}</h3>
        {items.map(entry => {
          const badge = BADGES[entry.badge] ?? { label: 'Actualité', tone: 'muted' };
          return <HomeNoticeSwipe key={entry.id} onDismiss={() => dismiss(entry)}><button type="button" data-news-id={entry.id} className={`news-card${isRead(entry) ? ' news-card--read' : ''}`} onClick={() => open(entry)}>
            <span className="news-card__poster" aria-hidden="true"><NewsPoster show={entry.show} size="w185" /></span>
            <span className="news-card__body">
              <span className={`news-card__badge news-card__badge--${badge.tone}`}>{badge.label}</span>
              <small className="news-card__show">{entry.show.title}</small>
              <strong>{entry.title}</strong>
              {entry.summary && <small className="news-card__summary">{entry.summary}</small>}
              <small className="news-card__meta"><i className={`news-card__source news-card__source--${entry.category}`} />{entry.timeless ? entry.meta : `${entry.meta} · ${newsAge(entry.at, now)}`}</small>
            </span>
            {!isRead(entry) && <i className="news-card__dot" aria-label="non lue" />}
          </button>
          <button type="button" data-notice-action className="sr-only focus:not-sr-only" aria-label={`Retirer l’actualité ${entry.title}`} onClick={() => dismiss(entry)}>Retirer</button></HomeNoticeSwipe>;
        })}
      </div>)}
      {entries.length > 0 && <p className="news-screen__credit">Glisse une actualité vers la droite pour la retirer.</p>}
      {entries.some(entry => entry.url) && <p className="news-screen__credit">Scoops : AlloCiné et Écran Large. Toucher un scoop affiche son résumé ; l’article complet s’ouvre sur le site de la source.</p>}
    </section>
    {trailer && <TrailerModal videos={trailer} onClose={() => setTrailer(null)} />}
    {scoop && <ScoopSheet entry={scoop} now={now} onClose={() => setScoop(null)} onOpenShow={onOpenShow} />}
  </SettingsSubscreen>;
}
