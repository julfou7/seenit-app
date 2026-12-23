import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { X } from 'lucide-react';
import { auth } from '../lib/firebase';
import { subscribeUserScopedStorageField } from '../lib/userIsolation';
import { JELLYFIN_FAILURE_FIELD, JELLYFIN_HINT_FIELD, readJellyfinFailure, readJellyfinHint } from '../features/jellyfin/jellyfinAutoSync';
import { describeJellyfinShortcut } from '../features/jellyfin/jellyfinSyncPresentation';
import { useJellyfinSyncStatus } from '../features/jellyfin/jellyfinSyncStatus';
import { useToastStore } from '../store/toastStore';
import { DialogLayer } from './ui/DialogLayer';

const LONG_PRESS_MS = 480;

/** Synchro chargée à la demande : l'accueil n'embarque pas le moteur Jellyfin. */
async function startJellyfinSync(delta: boolean) {
  try {
    const { performJellyfinSync } = await import('../features/jellyfin/jellyfinSyncEngine');
    await performJellyfinSync({ delta });
  } catch {
    useToastStore.getState().showToast('Synchro Jellyfin impossible pour le moment.', 'error');
  }
}

/** Icône officielle de Jellyfin (jellyfin-ux, CC BY-SA 4.0). */
const JellyfinMark = () => (
  <svg viewBox="0 0 512 512" aria-hidden="true">
    <defs><linearGradient id="jellyfin-mark" gradientUnits="userSpaceOnUse" x1="110.25" y1="213.3" x2="496.14" y2="436.09"><stop offset="0" stopColor="#AA5CC3" /><stop offset="1" stopColor="#00A4DC" /></linearGradient></defs>
    <path fill="url(#jellyfin-mark)" d="M256,201.6c-20.4,0-86.2,119.3-76.2,139.4s142.5,19.9,152.4,0S276.5,201.6,256,201.6z" />
    <path fill="url(#jellyfin-mark)" d="M256,23.3c-61.6,0-259.8,359.4-229.6,420.1s429.3,60,459.2,0S317.6,23.3,256,23.3z M406.5,390.8c-19.6,39.3-281.1,39.8-300.9,0s110.1-275.3,150.4-275.3S426.1,351.4,406.5,390.8z" />
  </svg>
);

/** SEENIT-JELLYFIN-003 : même raccourci que Plex, présent dès qu'un serveur Jellyfin est associé. */
export function JellyfinSyncIndicator() {
  const uid = auth.currentUser?.uid;
  const subscribe = useCallback((listener: () => void) => {
    const stops = [JELLYFIN_HINT_FIELD, JELLYFIN_FAILURE_FIELD].map(field => subscribeUserScopedStorageField(uid, field, listener));
    return () => stops.forEach(stop => stop());
  }, [uid]);
  const [hint, failure] = JSON.parse(useSyncExternalStore(subscribe, () => JSON.stringify(uid ? [readJellyfinHint(uid), readJellyfinFailure(uid)] : [null, null]))) as [ReturnType<typeof readJellyfinHint>, ReturnType<typeof readJellyfinFailure>];
  const status = useJellyfinSyncStatus(state => state.status);
  const paused = useJellyfinSyncStatus(state => state.pausedUid) === uid;
  const [open, setOpen] = useState(false);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const cancelPress = () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } };
  useEffect(() => cancelPress, []);
  if (!uid || !hint?.connected) return null;

  const { busy, percent, dot, message } = describeJellyfinShortcut(status?.uid === uid ? status : null, failure, hint.lastSync, paused, Date.now());
  const quickSync = () => { longPressed.current = true; useToastStore.getState().showToast('Synchro rapide lancée', 'info'); void startJellyfinSync(true); };
  const launch = (delta: boolean) => { setOpen(false); void startJellyfinSync(delta); };
  const ring = (
    <span className={`home-sync-ring home-sync-ring--jellyfin${busy && !paused && percent === undefined ? ' home-sync-ring--waiting' : ''}`} role="progressbar" aria-label="Progression de la synchronisation Jellyfin"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={message} style={{ '--sync-progress': `${busy ? percent ?? 25 : 100}%` } as CSSProperties}>
      <span><JellyfinMark /></span>{dot && <i className="home-sync-dot" data-tone={dot} />}
    </span>
  );
  return <>
    <button type="button" className="home-sync-button home-sync-button--jellyfin" aria-label={`Détails de la synchronisation Jellyfin${busy ? '' : ' · appui long : synchro rapide'}`} title={message}
      onClick={() => { if (longPressed.current) { longPressed.current = false; return; } setOpen(true); }}
      onPointerDown={() => { longPressed.current = false; cancelPress(); if (!busy) pressTimer.current = setTimeout(() => { pressTimer.current = null; quickSync(); }, LONG_PRESS_MS); }}
      onPointerUp={cancelPress} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
      onContextMenu={event => { event.preventDefault(); if (busy || longPressed.current) return; cancelPress(); quickSync(); }}>{ring}</button>
    {open && <DialogLayer label="Synchro Jellyfin" onDismiss={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) setOpen(false); }} className="home-sync-dialog fixed inset-0 flex items-center justify-center bg-black/65 p-4">
      <section className="home-sync-sheet">
        <header>{ring}<div><h2>Synchro Jellyfin{percent !== undefined ? ` · ${percent} %` : ''}</h2></div><button type="button" data-dialog-initial-focus aria-label="Fermer la synchronisation" onClick={() => setOpen(false)}><X size={20} /></button></header>
        <p role="status" className="home-sync-sheet__status home-sync-sheet__status--wrap">{message}</p>
        {busy && <div className="home-sync-sheet__progress"><div className="home-sync-sheet__bar home-sync-sheet__bar--jellyfin" role="presentation"><span style={{ width: `${percent ?? 0}%` }} /></div></div>}
        {busy
          ? <button type="button" className="home-sync-sheet__pause" onClick={() => useJellyfinSyncStatus.setState({ pausedUid: paused ? null : uid })}>{paused ? 'Reprendre' : 'Mettre en pause'}</button>
          : <div className="home-sync-sheet__actions">
            <button type="button" className="home-sync-sheet__primary" onClick={() => launch(true)}>Synchro rapide</button>
            <button type="button" className="home-sync-sheet__secondary" onClick={() => launch(false)}>Complète</button>
          </div>}
      </section>
    </DialogLayer>}
  </>;
}
