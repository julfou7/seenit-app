import { useState, type CSSProperties } from 'react';
import { X } from 'lucide-react';
import { describeMetadataSync, type MetadataSyncStatus } from '../features/shows/metadataSyncPresentation';
import { useSyncStore } from '../store/syncStore';
import { DialogLayer } from './ui/DialogLayer';

function ActiveMetadataSync({ status }: { status: MetadataSyncStatus }) {
  const [open, setOpen] = useState(false);
  const { percent, message, count } = describeMetadataSync(status);
  const ring = (
    <span className="home-sync-ring home-sync-ring--metadata" role="progressbar" aria-label="Progression de la synchronisation TMDB"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={message} style={{ '--sync-progress': `${percent}%` } as CSSProperties}>
      <span><img src="/brand/tmdb-logo.svg" alt="" width="20" height="14" /></span>
    </span>
  );
  return <>
    <button type="button" className="home-sync-button home-sync-button--metadata" aria-label="Détails de la synchronisation TMDB" title={message} onClick={() => setOpen(true)}>{ring}</button>
    {open && <DialogLayer label="Synchro TMDB" onDismiss={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) setOpen(false); }} className="home-sync-dialog fixed inset-0 flex items-center justify-center bg-black/65 p-4">
      <section className="home-sync-sheet">
        <header>{ring}<div><h2>Synchro TMDB · {percent} %</h2></div><button type="button" data-dialog-initial-focus aria-label="Fermer la synchronisation TMDB" onClick={() => setOpen(false)}><X size={20} /></button></header>
        <p>SeenIt met à jour les épisodes et les dates de tes séries avec TMDB, la base de données des films et séries.</p>
        <div className="home-sync-sheet__progress"><div className="home-sync-sheet__bar home-sync-sheet__bar--metadata" role="presentation"><span style={{ width: `${percent}%` }} /></div><small>{count}</small></div>
        <p role="status" className="home-sync-sheet__status">{status.current}</p>
      </section>
    </DialogLayer>}
  </>;
}

/** SEENIT-UX-027 : logo TMDB visible seulement pendant l'actualisation des séries, sans lien avec Plex ni Jellyfin. */
export function MetadataSyncIndicator() {
  const status = useSyncStore(state => state.syncStatus);
  return status ? <ActiveMetadataSync status={status} /> : null;
}
