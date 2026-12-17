import { canPausePlexSync, isPlexSyncTerminal } from '../features/plex/plexSyncPresentation';
import { countPlexSyncErrors, formatPlexSyncResult, overallPlexPercent, serverStatusLabel } from '../features/plex/plexSyncProgressModel';
import { getPlexLastSyncTimestamp, getPlexUserStorageKey, getStoredPlexToken, PLEX_CREDENTIALS_CHANGED_EVENT } from '../features/plex/plexStorage';
import { auth } from '../lib/firebase';
import { useEffect, useRef, useState } from 'react';
import { useToastStore } from '../store/toastStore';
import { readUserScopedJson, subscribeUserScopedStorageField } from '../lib/userIsolation';
import type { PlexSyncStatus } from '../store/syncStore';
import { X } from 'lucide-react';
import { useSyncStore } from '../store/syncStore';
import { DialogLayer } from './ui/DialogLayer';

const LONG_PRESS_MS = 480;
const PLEX_FRESH_MS = 24 * 60 * 60 * 1000;

/** Synchro chargée à la demande : l'accueil n'embarque pas le moteur Plex. */
async function startPlexSync(delta: boolean) {
  const { performPlexSync } = await import('../features/plex/syncPlex');
  await performPlexSync({ delta, silent: false, ignoreCooldown: true });
}

/** Subscribe here so a Plex progress message never renders the media lists. */
export function HomeSyncIndicator() {
  const showToast = useToastStore(state => state.showToast);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const activePlex = useSyncStore(state => state.plexSyncStatus);
  const details = useSyncStore(state => state.syncStatus);
  const uid = auth.currentUser?.uid;
  const [lastReport, setLastReport] = useState<PlexSyncStatus | null>(null);
  useEffect(() => { const refresh = () => setLastReport(readUserScopedJson<PlexSyncStatus | null>(uid, 'plex_last_sync_report_v1', null)); refresh(); return subscribeUserScopedStorageField(uid, 'plex_last_sync_report_v1', refresh); }, [uid]);
  const ownedActivePlex = activePlex?.progress && activePlex.progress.uid !== uid ? null : activePlex;
  // Retour Ludo du 17/12 : Plex déconnecté = plus de pastille Plex héritée du dernier rapport.
  const [plexConnected, setPlexConnected] = useState(() => Boolean(getStoredPlexToken(uid)));
  useEffect(() => {
    const refresh = () => setPlexConnected(Boolean(getStoredPlexToken(uid)));
    refresh();
    // Autre onglet : (dé)connexion Plex visible via l'événement storage sur la clé du jeton.
    const refreshFromStorage = (event: StorageEvent) => { if (event.key === null || event.key === getPlexUserStorageKey(uid || '', 'token')) refresh(); };
    window.addEventListener(PLEX_CREDENTIALS_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refreshFromStorage);
    return () => { window.removeEventListener(PLEX_CREDENTIALS_CHANGED_EVENT, refresh); window.removeEventListener('storage', refreshFromStorage); };
  }, [uid, activePlex]);
  const plex = ownedActivePlex || (plexConnected && !details && lastReport?.progress?.uid === uid ? lastReport : null);
  const pausedUid = useSyncStore(state => state.plexPauseUid);
  const [open, setOpen] = useState(false);
  const message = plex?.message || (details ? `Actualisation de ${details.current}` : 'Synchronisation terminée');
  const progress = plex?.progress?.uid === auth.currentUser?.uid ? plex.progress : undefined;
  const paused = pausedUid === auth.currentUser?.uid;
  const label = plex ? 'Synchro Plex' : 'Métadonnées des séries';
  // SEENIT-PLEX-012 : vrai % (collecte publiée par le backend puis étapes de l'app) ; sans total, aucun %.
  const counts = /\((\d+)\/(\d+)\)/.exec(plex?.message || '');
  const total = progress ? undefined : counts ? Number(counts[2]) : details?.total;
  const completed = progress ? undefined : counts ? Number(counts[1]) : details ? details.total - details.pending : undefined;
  const settled = isPlexSyncTerminal(progress?.phase, message);
  const canPause = canPausePlexSync(ownedActivePlex, uid);
  const successful = progress ? progress.phase === 'done' : /terminé|à jour/i.test(message);
  const percent = progress ? overallPlexPercent(progress) : total && completed !== undefined ? Math.min(100, Math.max(0, Math.round(completed / total * 100))) : undefined;
  const stepCount = progress && (progress.phase === 'watched' || progress.phase === 'watchlist') && progress.total ? `${progress.processed} / ${progress.total}` : null;
  // Le raccourci reste là dès que Plex est connecté ; le point dit si la dernière synchro va bien.
  const busy = Boolean(ownedActivePlex && !isPlexSyncTerminal(ownedActivePlex.progress?.phase, ownedActivePlex.message));
  const lastSync = getPlexLastSyncTimestamp(uid);
  const failed = !busy && (lastReport?.progress?.phase === 'error' || /erreur|expir/i.test(lastReport?.message || ''));
  const incomplete = !busy && lastReport?.progress?.phase === 'incomplete';
  const dot = busy || !plexConnected ? undefined : failed ? 'error' : incomplete ? 'warn' : lastSync && Date.now() - lastSync < PLEX_FRESH_MS ? 'ok' : 'warn';
  const idle = plexConnected && !busy && !details;
  const launch = async (delta: boolean) => {
    try { await startPlexSync(delta); } catch { showToast('Synchro Plex impossible pour le moment.', 'error'); }
  };
  const quickSync = () => { showToast('Synchro rapide lancée', 'info'); void launch(true); };
  const cancelPress = () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } };
  useEffect(() => cancelPress, []);
  if (!plex && !details && !open && !plexConnected) return null;
  const ringBusy = busy || Boolean(details);
  const ring = <span className={`home-sync-ring${ringBusy && percent === undefined && !settled ? ' home-sync-ring--waiting' : ''}`} role="progressbar" aria-label="Progression de la synchronisation" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={message} style={{ '--sync-progress': `${!ringBusy || successful ? 100 : percent ?? (settled ? 0 : 25)}%` } as React.CSSProperties}><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 2H12l7.5 10L12 22H4.5L12 12 4.5 2z" /></svg></span>{dot && <i className="home-sync-dot" data-tone={dot} />}</span>;
  return <>
    <button type="button" className="home-sync-button" aria-label={`Détails de la synchronisation ${plex || plexConnected ? 'Plex' : 'des métadonnées'}${idle ? ' · appui long : synchro rapide' : ''}`} title={idle ? 'Synchro rapide : changements récents · Complète : tous les serveurs · appui long : synchro rapide' : message}
      onClick={() => { if (longPressed.current) { longPressed.current = false; return; } setOpen(true); }}
      onPointerDown={() => { longPressed.current = false; cancelPress(); if (!idle) return; pressTimer.current = setTimeout(() => { pressTimer.current = null; longPressed.current = true; quickSync(); }, LONG_PRESS_MS); }}
      onPointerUp={cancelPress} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
      onContextMenu={event => { if (!idle) return; event.preventDefault(); cancelPress(); longPressed.current = true; quickSync(); }}>{ring}</button>
    {open && <DialogLayer label={label} onDismiss={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) setOpen(false); }} className="home-sync-dialog fixed inset-0 flex items-center justify-center bg-black/65 p-4">
      <section className="home-sync-sheet">
        <header>{ring}<div><h2>{label}{percent !== undefined ? ` · ${percent} %` : ''}</h2></div><button type="button" data-dialog-initial-focus aria-label="Fermer la synchronisation" onClick={() => setOpen(false)}><X size={20} /></button></header>
        <p role="status" className="home-sync-sheet__status">{paused ? 'En pause · la collecte en cours termine avant la pause' : idle && !lastReport ? (lastSync ? `Dernière synchro ${new Intl.RelativeTimeFormat('fr-FR', { numeric: 'auto' }).format(-Math.max(1, Math.round((Date.now() - lastSync) / 3_600_000)), 'hour')}` : 'Aucune synchro Plex pour l’instant') : message}</p>
        {progress && busy && <div className="home-sync-sheet__progress"><div className="home-sync-sheet__bar" role="presentation"><span style={{width:`${percent ?? 0}%`}} /></div>{stepCount && <small>{stepCount}</small>}</div>}
        {progress && progress.servers.length > 0 && <ul className="home-sync-sheet__servers" aria-label="Serveurs Plex">{progress.servers.map((server, index) => {
          // Retour du 14/11 : un serveur injoignable (PC éteint) est un état, pas une erreur : pastille ambre.
          const tone = server.reason || server.state === 'skipped' ? 'warn' : server.state === 'scanning' || server.state === 'pending' ? 'busy' : 'ok';
          return <li key={server.id || index} data-tone={tone}><i aria-hidden="true" /><strong title={server.name}>{server.name}</strong><span>{serverStatusLabel(server)}</span></li>;
          })}{progress.account && <li data-tone="ok"><i aria-hidden="true" /><strong>Historique du compte</strong><span>{progress.account.dated === false ? 'ok · sans heure' : 'ok'}</span></li>}</ul>}
        {progress?.account && progress.account.dated === false && progress.account.dateError && <p className="home-sync-sheet__summary">Plex ne donne pas l’heure : {progress.account.dateError.slice(0, 140)}</p>}
        {/* Retour du 13/11 : un seul résultat, celui de ta bibliothèque SeenIt ; une erreur signale toujours un vrai problème. */}
        {progress && !busy && progress.changed !== undefined && <p className="home-sync-sheet__summary" data-tone={countPlexSyncErrors(progress, message) ? 'error' : 'ok'}>{formatPlexSyncResult(progress, message)}</p>}
        {!progress && total !== undefined && completed !== undefined && <p className="home-sync-sheet__count">{completed} sur {total} éléments traités</p>}
        {idle && <div className="home-sync-sheet__actions">
          <button type="button" className="home-sync-sheet__primary" onClick={() => { setOpen(false); void launch(true); }}>Synchro rapide</button>
          <button type="button" className="home-sync-sheet__secondary" onClick={() => { setOpen(false); void launch(false); }}>Complète</button>
        </div>}
        {canPause && <button type="button" className="home-sync-sheet__pause" onClick={() => { if (canPausePlexSync(useSyncStore.getState().plexSyncStatus, auth.currentUser?.uid)) useSyncStore.getState().setPlexPauseUid(paused ? null : auth.currentUser?.uid || null); }}>{paused ? 'Reprendre' : 'Mettre en pause'}</button>}
        {details && plex && <p>Actualisation des séries : {details.current} · {details.pending} en attente</p>}
      </section>
    </DialogLayer>}
  </>;
}
