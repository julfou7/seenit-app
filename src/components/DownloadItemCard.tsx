import React, { lazy, Suspense, useRef, useState } from 'react';
import { Film, Search, Trash2, Tv, ChevronDown, CheckCircle2, RotateCw } from 'lucide-react';
import { useShowsStore } from '../store/showsStore';
import { formatBytes, formatCleanMediaInfo, type LiveDownloadItem } from '../services/sonarrRadarr';
import { findMatchingShowForDownload } from '../features/downloads/downloadIdentity';
import { preferSeenItImagePath, selectStableDownloadPosterPath } from '../features/downloads/downloadPosterStability';
import { truncateDownloadProgressPercent } from '../features/downloads/downloadPresentation';
import { downloadGroup, downloadProblem } from '../features/downloads/downloadGroups';
import { availabilityHint } from '../features/downloads/downloadAvailability';
import { getReleaseAudio } from '../features/downloads/releaseAudio';
import { shownVariantLabel } from '../features/downloads/releaseQuality';
import { isBlockedByExistingFile } from '../features/downloads/plexVersionReplacement';
const AlternativeReleaseModal = lazy(() => import('./AlternativeReleaseModal').then(module => ({ default: module.AlternativeReleaseModal })));
const DownloadModal = lazy(() => import('./DownloadModal').then(module => ({ default: module.DownloadModal })));

export function DownloadItemCard({ item, onShowClick, onRemove, onRetry, onTestIndexers, testingIndexers = false, importDiskNote, onRetryImport, retryingImport = false, qbittorrentUnreachable = false }: { item: LiveDownloadItem; onShowClick?: (id: string | number, mediaType?: 'tv' | 'movie') => void; onRemove: () => void; onRetry?: () => void; onTestIndexers?: () => void; testingIndexers?: boolean; importDiskNote?: string; onRetryImport?: () => void; retryingImport?: boolean; qbittorrentUnreachable?: boolean }) {
  const [choosingRelease, setChoosingRelease] = useState(false);
  const [choosingQuality, setChoosingQuality] = useState(false);
  const [replacing, setReplacing] = useState(false);
  // #1204 : import refusé parce qu'une version est déjà sur Plex — l'importer à sa place, sur appui explicite.
  const replacePlex = () => { setReplacing(true); void import('../features/downloads/plexReplacementRunner').then(module => module.replacePlexVersion(item)).finally(() => setReplacing(false)); };
  const [details, setDetails] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const library = useShowsStore(state => findMatchingShowForDownload(item, state.shows));
  const poster = useRef<string | undefined>(undefined);
  poster.current = selectStableDownloadPosterPath(poster.current, preferSeenItImagePath(item.posterPath, library?.posterPath || undefined));
  const src = poster.current ? poster.current.startsWith('http') ? poster.current : `https://image.tmdb.org/t/p/w185${poster.current}` : null;
  const { cleanTitle, subTitle, isTv } = formatCleanMediaInfo(item);
  const group = downloadGroup(item);
  const attention = group === 'attention', waiting = group === 'waiting', terminal = group === 'completed' || group === 'cancelled';
  // Une carte à régler garde ses deux actions visibles. Depuis le 08/11, une attente surveillée est dans
  // « Programmés » (ProgrammedSection) ; une attente affichée ici est donc un problème à régler, nommé.
  const toFix = attention || waiting;
  const progress = truncateDownloadProgressPercent(Math.min(100, Math.max(0, Number(item.progress) || 0)));
  const problem = downloadProblem(item.errorMessage || item.statusText, { qbittorrentUnreachable });
  const id = item.tmdbId || library?.tmdbId;
  const audio = getReleaseAudio(item.releaseTitle).label;
  // #293 : la variante choisie (HD Light ou Standard) reste visible dans la file, d'après la release envoyée.
  const variant = shownVariantLabel(item.releaseTitle);
  const scope = isTv ? subTitle : ['Film', item.quality, variant].filter(Boolean).join(' · ');
  // Carte « En cours » v2 (design validé le 09/11) : langues et reçu passent dans le détail déplié.
  const meta = [isTv ? item.quality : '', isTv ? variant : '', item.size > 0 ? formatBytes(item.size) : ''].filter(Boolean).join(' · ');
  const received = item.size > 0 && Number(item.sizeleft) >= 0 ? `${formatBytes(Math.max(0, item.size - Number(item.sizeleft)))} sur ${formatBytes(item.size)}` : '';
  const label = attention ? problem.title : waiting ? (item.availability?.reason === 'no_release' ? 'Pas encore disponible · surveillance non confirmée' : 'Recherche à vérifier') : group === 'cancelled' ? 'Annulé' : group === 'completed' ? 'Terminé' : item.importState === 'pending' && progress >= 100 ? (importDiskNote ? `Téléchargé · import en attente : ${importDiskNote}` : 'Téléchargé · import Plex en cours') : item.status === 'searching' ? 'Recherche en cours…' : item.status === 'submitting' ? 'Envoi au client' : item.status === 'stalled' ? 'En attente de sources' : item.status === 'paused' ? 'En pause' : item.status === 'queued' ? 'En file d’attente' : null;
  const showTrack = group === 'active' && !(item.importState === 'pending' && progress >= 100) && (label === null || progress > 0);
  return <article className={`download-card${toFix ? ' download-card--attention' : ''}${terminal ? ' download-card--terminal' : ''}`} data-download-id={item.id}>
    <div className="download-card__head">
      <button type="button" className="download-card__poster" disabled={!id || !onShowClick} aria-label={`Ouvrir ${cleanTitle}`} onClick={() => id && onShowClick?.(id, item.mediaType)}>
        {src && !posterFailed ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setPosterFailed(true)} /> : isTv ? <Tv size={22} /> : <Film size={22} />}
      </button>
      <div className="download-card__body">
        <button type="button" className="download-card__title" disabled={!id || !onShowClick} onClick={() => id && onShowClick?.(id, item.mediaType)}>{cleanTitle}</button>
        {scope && <p className="download-card__scope">{scope}</p>}
        {meta && <p className="download-card__meta">{meta}</p>}
        {label && <p className={`download-card__status${attention ? ' is-error' : ''}`}>{group === 'completed' && <CheckCircle2 size={14} aria-hidden="true" />}{label}</p>}
        {toFix && <p className="download-card__hint">{attention ? problem.hint : availabilityHint(item.availability)}</p>}
      </div>
      {/* Retour terrain du 09/11 : une flèche plutôt que « … », car la carte se plie et se déplie. */}
      <button type="button" className="download-card__more download-card__toggle" aria-label={`${details ? 'Masquer' : 'Voir'} le détail de ${cleanTitle}`} aria-expanded={details} onClick={() => setDetails(!details)}><ChevronDown size={20} aria-hidden="true" /></button>
    </div>
    {/* v2 (09/11) : barre centrée entre l'affiche et le bas de la carte ; pourcentage, vitesse et temps restant sur
        une seule ligne (plus de vitesse isolée dans le détail). */}
    {showTrack && <div className="download-card__track">
      <div role="progressbar" aria-label="Progression du transfert" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="download-card__progress"><span style={{ width: `${progress}%` }} /></div>
      <div className="download-card__rate">
        <strong>{progress} %</strong>
        {item.speedFormatted && <span>{item.speedFormatted}</span>}
        {item.timeleft && item.timeleft !== '--' && <span className="download-card__eta">≈ {item.timeleft}</span>}
      </div>
    </div>}
    {/* Une carte à régler montre ses deux actions sans passer par « … ». */}
    {/* Retour terrain du 15/11 (v1.4.316) : une recherche en échec (timeout…) se relance en un appui. */}
    {/* Retour du 15/11 (v1.4.318) : indexers en pause ou en échec — les retester depuis SeenIt. */}
    {toFix && onTestIndexers && /indexer/i.test(`${item.errorMessage || ''} ${item.statusText || ''}`) && <button type="button" className="download-card__retest" disabled={testingIndexers} onClick={onTestIndexers}>{testingIndexers ? 'Test des indexers…' : 'Retester les indexers'}</button>}
    {toFix && onRetry && <button type="button" className="download-card__retry" onClick={onRetry}><RotateCw size={15} aria-hidden="true" />Relancer la recherche</button>}
    {/* Retour terrain du 16/11 : téléchargement terminé mais import bloqué faute de place — le relancer après ménage. */}
    {toFix && onRetryImport && <button type="button" className="download-card__retry" disabled={retryingImport} onClick={onRetryImport}><RotateCw size={15} aria-hidden="true" />{retryingImport ? 'Import en cours…' : 'Relancer l’import'}</button>}
    {toFix && isBlockedByExistingFile(item) && <button type="button" className="download-card__retry" disabled={replacing} onClick={replacePlex}><RotateCw size={15} aria-hidden="true" />{replacing ? 'Remplacement…' : 'Remplacer la version sur Plex'}</button>}
    {toFix && <div className="download-card__quick">
      {item.tmdbId && <button type="button" onClick={() => setChoosingRelease(true)}>Choisir une version</button>}
      <button type="button" onClick={onRemove} aria-label={`Retirer ${cleanTitle}`}>Retirer</button>
    </div>}
    {details && <div className="download-card__actions">
      {audio && <p className="download-card__fact"><span>Langues</span><strong>{audio}</strong></p>}
      {received && group === 'active' && <p className="download-card__fact"><span>Reçu</span><strong>{received}</strong></p>}
      {/* Retour terrain du 16/11 — revue Codex #1070 : aussi pendant un téléchargement actif (le choix le remplace). */}
      {item.tmdbId && (terminal || group === 'active') && <button type="button" onClick={() => setChoosingRelease(true)}><Search size={15} />Autre version</button>}
      {item.tmdbId && toFix && <button type="button" onClick={() => setChoosingQuality(true)}>Changer la qualité</button>}
      {!toFix && <button type="button" className="download-card__cancel" onClick={onRemove} aria-label={`${terminal ? 'Retirer' : 'Annuler le téléchargement de'} ${cleanTitle}`}><Trash2 size={16} aria-hidden="true" />{terminal ? 'Retirer' : 'Annuler le téléchargement'}</button>}
    </div>}
    <Suspense fallback={<p role="status" className="download-card__meta">Ouverture du sélecteur…</p>}>
      {choosingRelease && <AlternativeReleaseModal item={item} onClose={() => setChoosingRelease(false)} />}
      {choosingQuality && item.tmdbId && <DownloadModal isOpen onClose={() => setChoosingQuality(false)} title={item.movieTitle || item.seriesTitle || cleanTitle} mediaType={item.mediaType} tmdbId={item.tmdbId} tvdbId={item.tvdbId} imdbId={item.imdbId} posterPath={poster.current} initialSeason={item.seasonNumber} initialEpisode={item.episodeNumber} />}
    </Suspense>
  </article>;
}
