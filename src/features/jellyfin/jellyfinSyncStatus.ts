import { create } from 'zustand';

/** SEENIT-JELLYFIN-002 : dernière étape ou dernier bilan de la synchro Jellyfin, propre à un compte SeenIt. */
export interface JellyfinSyncStatus {
  uid: string;
  busy: boolean;
  message: string;
  percent?: number;
  error?: boolean;
}

export const useJellyfinSyncStatus = create<{ status: JellyfinSyncStatus | null; pausedUid: string | null }>(() => ({ status: null, pausedUid: null }));
