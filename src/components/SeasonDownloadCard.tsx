import React, { lazy, Suspense, useRef, useState } from 'react';
import { Plus, Tv, X } from 'lucide-react';
import { useShowsStore } from '../store/showsStore';
import { formatCleanMediaInfo, type LiveDownloadItem } from '../services/sonarrRadarr';
import { findMatchingShowForDownload } from '../features/downloads/downloadIdentity';
import { preferSeenItImagePath, selectStableDownloadPosterPath } from '../features/downloads/downloadPosterStability';
import { truncateDownloadProgressPercent } from '../features/downloads/downloadPresentation';
import { downloadGroup } from '../features/downloads/downloadGroups';
import { removalCancelsRemoteTransfer } from '../features/downloads/downloadStatePolicy';
import { shownVariantLabel } from '../features/downloads/releaseQuality';
import { addEpisodeToSeason, useNextEpisodeToAdd } from '../features/downloads/addNextEpisode';
import { useToastStore } from '../store/toastStore';
const PreciseVersionPage = lazy(() => import('../screens/mediaDetail/PreciseVersionPage'));
const AlternativeReleaseModal = lazy(() => import('./AlternativeReleaseModal').then(module => ({ default: module.AlternativeReleaseModal })));
const DownloadModal = lazy(() => import('./DownloadModal').then(module => ({ default: module.DownloadModal })));

type RowKind = 'done' | 'active' | 'queued' | 'waiting' | 'attention';
const rowKind = (item: LiveDownloadItem): RowKind => {
  const group = downloadGroup(item);
  if (group === 'completed') return 'done';
  if (group === 'attention') return 'attention';
  if (group === 'waiting') return 'waiting';
  // Revue Codex #1064 : un transfert fini dont l'import attend n'est pas « en attente » de téléchargement.
  if (importPending(item)) return 'active';
  return item.status === 'downloading' && Number(item.progress) > 0 ? 'active' : 'queued';
};
/** États où une carte individuelle propose aussi « Changer la qualité » (#888) : à régler ou pas encore disponible. */
const needsFix = (kind: RowKind) => kind === 'attention' || kind === 'waiting';
const importPending = (item: LiveDownloadItem) => item.importState === 'pending' && Number(item.progress) >= 100;
const percent = (item: LiveDownloadItem) => truncateDownloadProgressPercent(Math.min(100, Math.max(0, Number(item.progress) || 0)));

function rowState(item: LiveDownloadItem, kind: RowKind, importDiskNote?: string): string {
  if (kind === 'active' && importPending(item)) return importDiskNote ? `Téléchargé · import en attente : ${importDiskNote}` : 'Téléchargé · import Plex en cours';
  if (kind === 'done') return item.importState === 'pending' ? 'Téléchargé · import Plex en cours' : 'Téléchargé · prêt à regarder';
  if (kind === 'attention') return item.errorMessage || item.statusText || 'Une intervention est nécessaire';
  if (kind === 'waiting') return 'Pas encore disponible';
  if (kind === 'active') return [`${percent(item)} %`, item.timeleft && item.timeleft !== '--' ? `≈ ${item.timeleft}` : ''].filter(Boolean).join(' · ');
  return item.status === 'searching' ? 'Recherche en cours' : item.status === 'paused' ? 'En pause' : 'En attente';
}

const SEGMENT: Record<RowKind, React.CSSProperties> = {
  done: { background: '#F4F4F5' },
  active: {},
  queued: { background: '#27272A', boxShadow: 'inset 0 0 0 1.5px #F4F4F5' },
  waiting: { background: '#27272A', boxShadow: 'inset 0 0 0 1.5px #71717A' },
  attention: { background: 'rgba(251,113,133,0.6)' }
};
const LEGEND: Array<{ kind: RowKind; one: string; many: string }> = [
  { kind: 'done', one: 'prêt', many: 'prêts' },
  { kind: 'active', one: 'en cours', many: 'en cours' },
  { kind: 'queued', one: 'en attente', many: 'en attente' },
  { kind: 'waiting', one: 'pas encore disponible', many: 'pas encore disponibles' },
  { kind: 'attention', one: 'à régler', many: 'à régler' }
];

/**
 * #879 — Carte d'une saison dans l'onglet Télécharger (maquette DlOngletSuivi) : une seule carte pour
 * tous les épisodes d'une même saison, une barre (un segment par épisode suivi, comme le bandeau de la
 * fiche), puis une ligne par épisode avec son état et ✕ pour l'annuler. Le regroupement repose sur
 * l'identité TMDB/TVDB exacte, jamais sur le titre.
 */
export function SeasonDownloadCard({ seasonNumber, items, onShowClick, onRemove, importDiskNote }: { seasonNumber: number; items: LiveDownloadItem[]; onShowClick?: (id: string | number, mediaType?: 'tv' | 'movie') => void; onRemove: (item: LiveDownloadItem) => void; importDiskNote?: string }) {
  const first = items[0];
  const library = useShowsStore(state => findMatchingShowForDownload(first, state.shows));
  const poster = useRef<string | undefined>(undefined);
  const [posterFailed, setPosterFailed] = useState(false);
  poster.current = selectStableDownloadPosterPath(poster.current, preferSeenItImagePath(first.posterPath, library?.posterPath || undefined));
  const src = poster.current ? poster.current.startsWith('http') ? poster.current : `https://image.tmdb.org/t/p/w185${poster.current}` : null;
  const title = first.seriesTitle || library?.title || formatCleanMediaInfo(first).cleanTitle;
  const id = first.tmdbId || library?.tmdbId;
  const qualities = [...new Set(items.map(item => item.quality).filter(Boolean))];
  const rows = items.map(item => ({ item, kind: rowKind(item) }));
  const counts = rows.reduce<Partial<Record<RowKind, number>>>((acc, row) => ({ ...acc, [row.kind]: (acc[row.kind] || 0) + 1 }), {});
  const legend = LEGEND.filter(entry => counts[entry.kind]).map(entry => `${counts[entry.kind]} ${counts[entry.kind]! > 1 ? entry.many : entry.one}`);
  // #1188 : avec un seul épisode, la ligne porte déjà la barre et l'état ; la barre de saison et sa légende ne viennent qu'à partir de deux.
  const multi = rows.length > 1;
  const open = () => id && onShowClick?.(id, 'tv');
  // « Ajouter E6 » : le prochain épisode sorti, ni vu, ni présent, ni déjà dans la carte (TMDB exact requis).
  const target = Number(first.tmdbId) > 0 ? { tmdbId: Number(first.tmdbId), tvdbId: Number(first.tvdbId) || undefined, season: seasonNumber, title, posterPath: poster.current, tracked: items.map(item => Number(item.episodeNumber)) } : null;
  const next = useNextEpisodeToAdd(target);
  const [picking, setPicking] = useState(false);
  const [precise, setPrecise] = useState<number | null>(null);
  // #888 (revue Codex #887) : un épisode regroupé garde les actions de sa carte individuelle — « Autre version »
  // dans tous les états (revue Codex #1070 : aussi pendant le transfert), « Changer la qualité » quand il est à régler.
  const [choosingRelease, setChoosingRelease] = useState<LiveDownloadItem | null>(null);
  const [choosingQuality, setChoosingQuality] = useState<LiveDownloadItem | null>(null);
  const sameQuality = qualities.length === 1 && /2160|4k/i.test(String(qualities[0])) ? '4k' : qualities.length === 1 && /1080/.test(String(qualities[0])) ? '1080p' : null;
  const add = (quality: '1080p' | '4k') => {
    if (!target || !next) return;
    setPicking(false);
    const episode = next.episode;
    void addEpisodeToSeason(target, episode, quality, (action, kind = 'download') => useToastStore.getState().showToast({ title, subtitle: `S${seasonNumber} | E${episode}`, action, posterPath: poster.current }, kind));
  };

  return <article className="download-card download-season" data-download-season={`${id || first.tvdbId}:${seasonNumber}`}>
    <div className="download-card__head">
      <button type="button" className="download-card__poster download-season__poster" disabled={!id || !onShowClick} aria-label={`Ouvrir ${title}`} onClick={open}>
        {src && !posterFailed ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setPosterFailed(true)} /> : <Tv size={22} />}
      </button>
      <div className="download-card__body">
        <button type="button" className="download-card__title" disabled={!id || !onShowClick} onClick={open}>{title}</button>
        <p className="download-card__scope">{[`Saison ${seasonNumber}`, multi ? `${items.length} épisodes` : '', qualities.length === 1 ? qualities[0] : ''].filter(Boolean).join(' · ')}</p>
      </div>
    </div>
    {multi && <div className="download-season__bar" role="img" aria-label={`Saison ${seasonNumber} : ${legend.join(', ')}`}>
      {rows.map(({ item, kind }) => <span key={item.id} style={kind === 'active' ? { background: `linear-gradient(90deg,#F4F4F5 ${percent(item)}%,#3F3F46 ${percent(item)}%)` } : SEGMENT[kind]} />)}
    </div>}
    {multi && <p className="download-season__legend" aria-hidden="true">{legend.join(' · ')}</p>}
    <ul className="download-season__rows">
      {rows.map(({ item, kind }) => {
        const code = `E${item.episodeNumber}`;
        return <li key={item.id} className="download-season__row" data-download-id={item.id} data-row-kind={kind}>
          <span className="download-season__code">{code}</span>
          <span className="download-season__text">
            <span className="download-season__title">{item.episodeTitle || `Épisode ${item.episodeNumber}`}</span>
            {/* #1188 : état et actions sur une même ligne, la barre de progression dessous. */}
            <span className="download-season__meta">
              <span className={`download-season__state is-${kind}`}>{[rowState(item, kind, importDiskNote), shownVariantLabel(item.releaseTitle)].filter(Boolean).join(' · ')}</span>
              {item.tmdbId && <span className="download-season__actions">
                <button type="button" onClick={() => setChoosingRelease(item)} aria-label={`Autre version de ${code}`}>Autre version</button>
                {needsFix(kind) && <button type="button" onClick={() => setChoosingQuality(item)} aria-label={`Changer la qualité de ${code}`}>Changer la qualité</button>}
              </span>}
            </span>
            {kind === 'active' && <span role="progressbar" aria-label={`Progression de ${code}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent(item)} className="download-season__progress"><i style={{ width: `${percent(item)}%` }} /></span>}
          </span>
          <button type="button" className="download-season__remove" onClick={() => onRemove(item)}
            aria-label={removalCancelsRemoteTransfer(item) || kind === 'waiting' ? `Annuler le téléchargement de ${code}` : `Retirer ${code} de la liste`}><X size={18} /></button>
        </li>;
      })}
    </ul>
    {next && !picking && <button type="button" className="download-season__add" onClick={() => setPicking(true)}><Plus size={16} aria-hidden="true" />Ajouter E{next.episode}</button>}
    {next && picking && <div className="download-season__pick" role="group" aria-label={`Ajouter E${next.episode} en quelle qualité ?`}>
      <p>Ajouter E{next.episode} en quelle qualité ?</p>
      <div>
        <button type="button" className="is-gold" onClick={() => add('1080p')}>1080p{sameQuality === '1080p' && <span> · comme les autres</span>}</button>
        <button type="button" onClick={() => add('4k')}>4K{sameQuality === '4k' && <span> · comme les autres</span>}</button>
        <button type="button" onClick={() => setPicking(false)}>Plus tard</button>
        <button type="button" onClick={() => { setPicking(false); setPrecise(next.episode); }}>Autres…</button>
      </div>
    </div>}
    <Suspense fallback={<span role="status">Ouverture du sélecteur…</span>}>
      {choosingRelease && <AlternativeReleaseModal item={choosingRelease} onClose={() => setChoosingRelease(null)} />}
      {choosingQuality?.tmdbId && <DownloadModal isOpen onClose={() => setChoosingQuality(null)} title={title} mediaType="tv" tmdbId={choosingQuality.tmdbId} tvdbId={choosingQuality.tvdbId} imdbId={choosingQuality.imdbId} posterPath={poster.current} initialSeason={choosingQuality.seasonNumber} initialEpisode={choosingQuality.episodeNumber} />}
    </Suspense>
    {precise !== null && target && <Suspense fallback={<span role="status">Ouverture de la version précise…</span>}><PreciseVersionPage target={{ title, tmdbId: target.tmdbId, tvdbId: target.tvdbId, posterPath: poster.current, season: seasonNumber, episode: precise }} onClose={() => setPrecise(null)} /></Suspense>}
  </article>;
}
