export type MediaNotificationActionPayload = {
  type?: string;
  showId?: string | number;
  tmdbId?: number;
  mediaType?: string;
  season?: number;
  episode?: number;
  url?: string;
  __seenitMediaActionReplay?: boolean;
  [key: string]: unknown;
};

const MAX_PENDING_MEDIA_ACTIONS = 8;
const REPLAY_MARKER = '__seenitMediaActionReplay';

function isMediaNotificationAction(payload: MediaNotificationActionPayload | null | undefined): boolean {
  // Issue #1113 : toute action rapide (`QUICK_ACTION_*`, dont « Désarchiver ») est retenue, pas seulement une liste figée.
  return payload?.type === 'DOWNLOAD_EVENT' || payload?.type === 'PLEX_AVAILABLE' || payload?.type === 'NAVIGATE_SHOW'
    || (typeof payload?.type === 'string' && payload.type.startsWith('QUICK_ACTION_'))
    // Push d'un ami (demande, acceptation, recommandation) : son clic au démarrage à froid est rejoué lui aussi.
    || payload?.type === 'FRIEND_REQUEST' || payload?.type === 'FRIEND_ACCEPTED' || payload?.type === 'FRIEND_RECOMMENDATION';
}

/**
 * Buffer très court du démarrage natif. Le listener Firebase peut recevoir le
 * clic Android avant que l'effet React d'App n'écoute l'événement DOM ; dans ce
 * cas on intercepte l'événement original puis on le rejoue une seule fois après
 * le chargement. Hors fenêtre de démarrage, aucun événement n'est retardé.
 */
export function createMediaNotificationColdStartBuffer(
  replay: (payload: MediaNotificationActionPayload) => void,
) {
  let buffering = true;
  const pending: MediaNotificationActionPayload[] = [];

  return {
    capture(payload: MediaNotificationActionPayload | null | undefined): boolean {
      if (!buffering || !isMediaNotificationAction(payload) || payload?.[REPLAY_MARKER]) return false;
      if (pending.length < MAX_PENDING_MEDIA_ACTIONS) pending.push({ ...payload });
      return true;
    },
    flush(): void {
      if (!buffering) return;
      buffering = false;
      for (const payload of pending.splice(0)) {
        replay({ ...payload, [REPLAY_MARKER]: true });
      }
    },
    pendingCount(): number {
      return pending.length;
    },
  };
}

export function installMediaNotificationColdStartReplay(): () => void {
  if (typeof window === 'undefined') return () => undefined;

  const buffer = createMediaNotificationColdStartBuffer(payload => {
    window.dispatchEvent(new CustomEvent('capacitor-notification-action', { detail: payload }));
  });

  const onAction = (event: Event) => {
    const payload = (event as CustomEvent<MediaNotificationActionPayload>).detail;
    if (buffer.capture(payload)) {
      // Ce module est évalué avant App/firebase depuis main.tsx : le bridge est
      // donc en place avant que Capacitor puisse redispatcher l'action native.
      event.stopImmediatePropagation();
    }
  };

  // Issue #1113 : un délai fixe après `load` rejouait le clic avant le montage de MainApp lorsque la session
  // Firebase mettait plus de 300 ms à se restaurer, et le clic était perdu. Le rejeu attend désormais que
  // l'écran principal écoute réellement l'événement ; le délai long ne sert qu'à cesser de retenir les clics
  // si l'utilisateur reste sur l'écran de connexion.
  const flushTimer = window.setTimeout(() => releaseBuffer(), COLD_START_GIVE_UP_MS);
  let released = false;
  const releaseBuffer = () => {
    if (released) return;
    released = true;
    window.clearTimeout(flushTimer);
    window.removeEventListener('capacitor-notification-action', onAction);
    buffer.flush();
  };
  releaseColdStartBuffer = releaseBuffer;

  window.addEventListener('capacitor-notification-action', onAction);

  return releaseBuffer;
}

const COLD_START_GIVE_UP_MS = 30_000;
let releaseColdStartBuffer: () => void = () => undefined;

/** Appelé par MainApp juste après l'enregistrement de son listener : les clics retenus sont rejoués une fois. */
export function markMediaNotificationListenerReady(): void {
  releaseColdStartBuffer();
}

// L'installation au moment de l'évaluation du module est volontaire : main.tsx
// importe ce module avant App, donc le clic natif ne peut plus se glisser entre
// l'enregistrement Firebase et le montage du listener React.
export const disposeMediaNotificationColdStartReplay = installMediaNotificationColdStartReplay();
