import { create } from 'zustand';
import { auth } from '../../lib/firebase';
import { authenticatedFetch } from '../../lib/apiAuth';
import { readUserScopedJson, writeUserScopedJson } from '../../lib/userIsolation';
import { appLogger } from '../../store/logStore';
import type { Show } from '../../types';
import { buildFriendCardHistory, buildFriendCardItems, friendCardSignature, friendPosterPath } from './friendCardBuilder.ts';
import type { FriendsOverview } from './friendsCore.ts';

/**
 * SEENIT-SOCIAL-001 — État des amis côté appli. Coût : une requête backend par rafraîchissement (au plus toutes les
 * 20 minutes, ou à l'ouverture des Réglages Amis), qui lit un document par ami ; la carte d'activité n'est
 * republiée que si son contenu a changé, et seulement quand il y a au moins un ami pour la lire.
 */
export const FRIENDS_REFRESH_TTL_MS = 20 * 60_000;
/** Âge maximal de la vue quand on ouvre la liste ou la fiche d'un ami. */
export const FRIENDS_OPEN_MAX_AGE_MS = 30_000;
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
  /** `maxAgeMs` : relit si la vue a plus que cet âge (par défaut 20 min). */
  refresh: (options?: { force?: boolean; maxAgeMs?: number }) => Promise<void>;
  /** Vrai tant que ce compte n'a jamais publié sa carte depuis cet appareil. */
  needsFirstPublish: () => boolean;
  sendRequest: (code: string) => Promise<{ ok: boolean; message: string }>;
  accept: (uid: string) => Promise<boolean>;
  remove: (uid: string) => Promise<boolean>;
  /** Vrai seulement quand le serveur a confirmé la carte avec ce partage. */
  setSharing: (sharing: boolean) => Promise<boolean>;
  publishCard: (shows: readonly Show[], options?: { force?: boolean; sharing?: boolean }) => Promise<boolean>;
  openFriend: (uid: string | null) => void;
  setListOpen: (open: boolean) => void;
  /** Recommande un titre à un ami : il le reçoit dans ses notifications, avec un push. */
  recommend: (friendUid: string, media: { mediaType: 'tv' | 'movie'; tmdbId: number; title: string; posterPath?: string | null }) => Promise<{ ok: boolean; message: string }>;
}

/** Rafraîchissement en cours, lié à son compte : celui d'un autre compte ne dédoublonne jamais le nouveau (revue #1128). */
let inflight: { uid: string; promise: Promise<void> } | null = null;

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
  const accept = (overview: FriendsOverview, uid: string | null) => {
    // Une réponse d'un autre compte (changement de compte pendant la requête) n'est jamais appliquée.
    if (!uid || get().uid !== uid) return;
    const at = Date.now();
    set({ overview, loadedAt: at, status: 'ready', error: null });
    writeUserScopedJson(uid, OVERVIEW_FIELD, { at, overview } satisfies CachedOverview);
  };
  const mutate = async (path: string, payload: Record<string, unknown>): Promise<{ ok: boolean; message: string }> => {
    const uid = get().uid;
    if (!uid || auth.currentUser?.uid !== uid) return { ok: false, message: 'Reconnecte-toi pour gérer tes amis.' };
    try {
      const { ok, body } = await callFriends(path, { method: 'POST', body: JSON.stringify(payload) });
      if (get().uid !== uid) return { ok: false, message: '' };
      const overview = (body.overview ?? body) as unknown;
      if (ok && isOverview(overview)) {
        accept(overview, uid);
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
    refresh: async ({ force = false, maxAgeMs = FRIENDS_REFRESH_TTL_MS } = {}) => {
      const { uid, enabled, loadedAt } = get();
      if (!uid || !enabled || auth.currentUser?.uid !== uid) return;
      if (!force && Date.now() - loadedAt < maxAgeMs) return;
      if (inflight?.uid === uid) return inflight.promise;
      set({ status: get().overview ? 'ready' : 'loading' });
      const promise = (async () => {
        try {
          const { ok, body } = await callFriends('/api/friends');
          if (get().uid !== uid) return;
          if (ok && isOverview(body)) accept(body, uid);
          else set({ status: 'error', error: typeof body.error === 'string' ? body.error : 'Amis indisponibles pour le moment.' });
        } catch (error) {
          if (get().uid === uid) set({ status: 'error', error: 'Pas de connexion.' });
          appLogger.warn('sync', '[Amis] Rafraîchissement impossible', { message: error instanceof Error ? error.message : String(error) });
        } finally {
          if (inflight?.promise === promise) inflight = null;
        }
      })();
      inflight = { uid, promise };
      return promise;
    },
    sendRequest: async code => {
      const result = await mutate('/api/friends/request', { code });
      return result.ok ? { ok: true, message: 'Demande envoyée.' } : result;
    },
    accept: async uid => (await mutate('/api/friends/accept', { uid })).ok,
    remove: async uid => (await mutate('/api/friends/remove', { uid })).ok,
    setSharing: async sharing => {
      const { uid, overview } = get();
      if (!uid || !overview) return false;
      const { useShowsStore } = await import('../../store/showsStore');
      // Le réglage n'est affiché comme appliqué qu'une fois la carte confirmée par le serveur (revue #1128).
      const published = await get().publishCard(useShowsStore.getState().shows, { force: true, sharing });
      const current = get().overview;
      if (published && current && get().uid === uid) accept({ ...current, sharing }, uid);
      return published;
    },
    publishCard: async (shows, { force = false, sharing: requestedSharing } = {}) => {
      const { uid, enabled, overview } = get();
      if (!uid || !enabled || !overview || auth.currentUser?.uid !== uid) return false;
      // Sans ami ni demande, personne ne lit la carte : aucune écriture.
      if (!force && overview.friends.length === 0 && overview.outgoing.length === 0 && overview.incoming.length === 0) return true;
      const explicit = typeof requestedSharing === 'boolean';
      const sharing = explicit ? requestedSharing : overview.sharing;
      // Partage coupé : aucune publication automatique, seul le réglage explicite écrit la carte vide.
      if (!explicit && !sharing) return true;
      const items = sharing ? buildFriendCardItems(shows) : [];
      const history = sharing ? buildFriendCardHistory(shows) : [];
      const signature = friendCardSignature(items, sharing, history);
      if (!force && readUserScopedJson<string | null>(uid, PUBLISHED_FIELD, null) === signature) return true;
      try {
        // Une publication automatique n'envoie pas `sharing` : le serveur applique le réglage confirmé en base.
        const payload = explicit ? { sharing, items, history } : { items, history };
        const { ok, body } = await callFriends('/api/friends/card', { method: 'PUT', body: JSON.stringify(payload) });
        if (!ok || get().uid !== uid) return false;
        writeUserScopedJson(uid, PUBLISHED_FIELD, signature);
        const current = get().overview;
        if (!explicit && body.sharing === false && current) accept({ ...current, sharing: false }, uid);
        return true;
      } catch (error) {
        appLogger.warn('sync', '[Amis] Publication de la carte impossible', { message: error instanceof Error ? error.message : String(error) });
        return false;
      }
    },
    needsFirstPublish: () => {
      const uid = get().uid;
      return Boolean(uid) && readUserScopedJson<string | null>(uid!, PUBLISHED_FIELD, null) === null;
    },
    openFriend: uid => {
      set({ openFriendUid: uid });
      // Une fiche d'ami montre une activité récente : la vue en cache (jusqu'à 20 min) est relue si elle a plus
      // de 30 s, sinon un ami tout juste accepté reste affiché sans activité (retour v1.4.362).
      if (uid) void get().refresh({ maxAgeMs: FRIENDS_OPEN_MAX_AGE_MS });
    },
    recommend: async (friendUid, media) => {
      const uid = get().uid;
      if (!uid || auth.currentUser?.uid !== uid) return { ok: false, message: 'Reconnecte-toi pour recommander.' };
      try {
        const { ok, body } = await callFriends('/api/friends/recommend', { method: 'POST', body: JSON.stringify({
          uid: friendUid, k: `${media.mediaType}:${media.tmdbId}`, t: media.title, ...(friendPosterPath(media.posterPath) ? { p: friendPosterPath(media.posterPath) } : {}),
        }) });
        return ok ? { ok: true, message: '' } : { ok: false, message: typeof body.error === 'string' ? body.error : 'Recommandation impossible pour le moment.' };
      } catch {
        return { ok: false, message: 'Pas de connexion. Réessaie dans un instant.' };
      }
    },
    setListOpen: open => {
      set({ listOpen: open });
      if (open) void get().refresh({ maxAgeMs: FRIENDS_OPEN_MAX_AGE_MS });
    },
  };
});
