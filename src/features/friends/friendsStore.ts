import { create } from 'zustand';
import { auth } from '../../lib/firebase';
import { authenticatedFetch } from '../../lib/apiAuth';
import { readUserScopedJson, writeUserScopedJson } from '../../lib/userIsolation';
import { appLogger } from '../../store/logStore';
import type { Show } from '../../types';
import { buildFriendCardItems, friendCardSignature } from './friendCardBuilder.ts';
import type { FriendsOverview } from './friendsCore.ts';

/**
 * SEENIT-SOCIAL-001 — État des amis côté appli. Coût : une requête backend par rafraîchissement (au plus toutes les
 * 20 minutes, ou à l'ouverture des Réglages Amis), qui lit un document par ami ; la carte d'activité n'est
 * republiée que si son contenu a changé, et seulement quand il y a au moins un ami pour la lire.
 */
export const FRIENDS_REFRESH_TTL_MS = 20 * 60_000;
const OVERVIEW_FIELD = 'friends_overview_v1';
const ENABLED_FIELD = 'friends_enabled';
const PUBLISHED_FIELD = 'friends_card_signature_v1';

type FriendsStatus = 'idle' | 'loading' | 'ready' | 'error';

interface CachedOverview { at: number; overview: FriendsOverview }

interface FriendsState {
  uid: string | null;
  enabled: boolean;
  overview: FriendsOverview | null;
  loadedAt: number;
  status: FriendsStatus;
  error: string | null;
  /** Ami dont la fiche est ouverte en feuille. */
  openFriendUid: string | null;
  /** Feuille « Mes amis » ouverte depuis À voir. */
  listOpen: boolean;
  hydrate: (uid: string | null) => void;
  setEnabled: (enabled: boolean) => void;
  refresh: (options?: { force?: boolean }) => Promise<void>;
  sendRequest: (code: string) => Promise<{ ok: boolean; message: string }>;
  accept: (uid: string) => Promise<boolean>;
  remove: (uid: string) => Promise<boolean>;
  setSharing: (sharing: boolean) => Promise<void>;
  publishCard: (shows: readonly Show[], options?: { force?: boolean }) => Promise<void>;
  openFriend: (uid: string | null) => void;
  setListOpen: (open: boolean) => void;
}

let inflight: Promise<void> | null = null;

async function callFriends(path: string, init: RequestInit = {}): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const response = await authenticatedFetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(12_000),
  });
  let body: Record<string, unknown> = {};
  try { body = await response.json() as Record<string, unknown>; } catch { body = {}; }
  return { ok: response.ok, body };
}

function isOverview(value: unknown): value is FriendsOverview {
  return Boolean(value) && typeof value === 'object' && Array.isArray((value as FriendsOverview).friends) && typeof (value as FriendsOverview).code === 'string';
}

export const useFriendsStore = create<FriendsState>((set, get) => {
  const accept = (overview: FriendsOverview) => {
    const uid = get().uid;
    const at = Date.now();
    set({ overview, loadedAt: at, status: 'ready', error: null });
    if (uid) writeUserScopedJson(uid, OVERVIEW_FIELD, { at, overview } satisfies CachedOverview);
  };
  const mutate = async (path: string, payload: Record<string, unknown>): Promise<{ ok: boolean; message: string }> => {
    try {
      const { ok, body } = await callFriends(path, { method: 'POST', body: JSON.stringify(payload) });
      const overview = (body.overview ?? body) as unknown;
      if (ok && isOverview(overview)) {
        accept(overview);
        return { ok: true, message: '' };
      }
      return { ok: false, message: typeof body.error === 'string' ? body.error : 'Amis indisponibles pour le moment.' };
    } catch {
      return { ok: false, message: 'Pas de connexion. Réessaie dans un instant.' };
    }
  };
  return {
    uid: null,
    enabled: true,
    overview: null,
    loadedAt: 0,
    status: 'idle',
    error: null,
    openFriendUid: null,
    listOpen: false,
    hydrate: uid => {
      if (get().uid === uid) return;
      const cached = uid ? readUserScopedJson<CachedOverview | null>(uid, OVERVIEW_FIELD, null) : null;
      set({
        uid,
        enabled: uid ? readUserScopedJson<boolean>(uid, ENABLED_FIELD, true) !== false : true,
        overview: cached && isOverview(cached.overview) ? cached.overview : null,
        loadedAt: cached?.at ?? 0,
        status: 'idle', error: null, openFriendUid: null, listOpen: false,
      });
    },
    setEnabled: enabled => {
      const uid = get().uid;
      if (uid) writeUserScopedJson(uid, ENABLED_FIELD, enabled);
      set({ enabled });
      if (enabled) void get().refresh();
    },
    refresh: async ({ force = false } = {}) => {
      const { uid, enabled, loadedAt } = get();
      if (!uid || !enabled || auth.currentUser?.uid !== uid) return;
      if (!force && Date.now() - loadedAt < FRIENDS_REFRESH_TTL_MS) return;
      if (inflight) return inflight;
      set({ status: get().overview ? 'ready' : 'loading' });
      inflight = (async () => {
        try {
          const { ok, body } = await callFriends('/api/friends');
          if (get().uid !== uid) return;
          if (ok && isOverview(body)) accept(body);
          else set({ status: 'error', error: typeof body.error === 'string' ? body.error : 'Amis indisponibles pour le moment.' });
        } catch (error) {
          if (get().uid === uid) set({ status: 'error', error: 'Pas de connexion.' });
          appLogger.warn('sync', '[Amis] Rafraîchissement impossible', { message: error instanceof Error ? error.message : String(error) });
        } finally {
          inflight = null;
        }
      })();
      return inflight;
    },
    sendRequest: async code => {
      const result = await mutate('/api/friends/request', { code });
      return result.ok ? { ok: true, message: 'Demande envoyée.' } : result;
    },
    accept: async uid => (await mutate('/api/friends/accept', { uid })).ok,
    remove: async uid => (await mutate('/api/friends/remove', { uid })).ok,
    setSharing: async sharing => {
      const { overview } = get();
      if (overview) set({ overview: { ...overview, sharing } });
      const { useShowsStore } = await import('../../store/showsStore');
      await get().publishCard(useShowsStore.getState().shows, { force: true });
    },
    publishCard: async (shows, { force = false } = {}) => {
      const { uid, enabled, overview } = get();
      if (!uid || !enabled || !overview || auth.currentUser?.uid !== uid) return;
      // Sans ami ni demande, personne ne lit la carte : aucune écriture.
      if (!force && overview.friends.length === 0 && overview.outgoing.length === 0 && overview.incoming.length === 0) return;
      const sharing = overview.sharing;
      const items = sharing ? buildFriendCardItems(shows) : [];
      const signature = friendCardSignature(items, sharing);
      if (!force && readUserScopedJson<string | null>(uid, PUBLISHED_FIELD, null) === signature) return;
      try {
        const { ok } = await callFriends('/api/friends/card', { method: 'PUT', body: JSON.stringify({ sharing, items }) });
        if (ok) writeUserScopedJson(uid, PUBLISHED_FIELD, signature);
      } catch (error) {
        appLogger.warn('sync', '[Amis] Publication de la carte impossible', { message: error instanceof Error ? error.message : String(error) });
      }
    },
    openFriend: uid => set({ openFriendUid: uid }),
    setListOpen: open => set({ listOpen: open }),
  };
});
