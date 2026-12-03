/**
 * SEENIT-SOCIAL-001 — Amis : un graphe d'amitié réciproque et une carte d'activité compacte par utilisateur.
 *
 * Toute la logique est pure (sans Firestore) pour être testée directement ; le backend l'applique dans une
 * transaction sur des collections serveur que les règles Firestore interdisent au client. Un ami ne lit jamais
 * la bibliothèque d'un autre : seulement sa carte, un document unique et borné, ce qui garde le coût à une
 * lecture par ami et par rafraîchissement.
 */

export const FRIEND_LIMIT = 50;
export const FRIEND_PENDING_LIMIT = 50;
export const FRIEND_CARD_ITEM_LIMIT = 300;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const FRIEND_CODE_LENGTH = 8;

export interface FriendLink { name: string; at: number }

/** Document serveur `friendGraph/{uid}`. */
export interface FriendGraph {
  name: string;
  code: string;
  sharing: boolean;
  friends: Record<string, FriendLink>;
  incoming: Record<string, FriendLink>;
  outgoing: Record<string, FriendLink>;
}

export type FriendMediaStatus = 'watching' | 'completed' | 'plan_to_watch' | 'dropped';

/** Une ligne de la carte d'activité : une série ou un film suivi, sans rien d'autre que ce qu'un ami voit. */
export interface FriendCardItem {
  /** `tv:<tmdbId>` ou `movie:<tmdbId>`. */
  k: string;
  t: string;
  p?: string | null;
  st: FriendMediaStatus;
  /** Dernier épisode vu (séries). */
  s?: number;
  e?: number;
  /** Épisodes vus / diffusés (séries). */
  n?: number;
  tot?: number;
  /** Note de l'utilisateur sur 10. */
  r?: number;
  /** Dernière activité, en ms. */
  at: number;
}

/** Document serveur `friendCards/{uid}`. */
export interface FriendCard {
  name: string;
  sharing: boolean;
  updatedAt: number;
  items: FriendCardItem[];
}

export interface FriendSummary {
  uid: string; name: string; since: number; card: Omit<FriendCard, 'sharing' | 'name'> | null;
  /** Vrai seulement quand l'ami a coupé le partage ; sans carte ni ce drapeau, il n'a encore rien publié (retour v1.4.362). */
  sharingOff?: boolean;
}
export interface FriendPending { uid: string; name: string; at: number }

export interface FriendsOverview {
  code: string;
  name: string;
  sharing: boolean;
  friends: FriendSummary[];
  incoming: FriendPending[];
  outgoing: FriendPending[];
}

export type FriendErrorCode = 'unknown_code' | 'self' | 'already_friends' | 'already_requested' | 'limit' | 'not_found' | 'invalid';

export class FriendError extends Error {
  readonly code: FriendErrorCode;
  constructor(code: FriendErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function generateFriendCode(randomInt: (max: number) => number): string {
  let code = '';
  for (let index = 0; index < FRIEND_CODE_LENGTH; index += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Saisie tolérante : minuscules, espaces et tirets acceptés (« ab3k-7q2x » → « AB3K7Q2X »). */
export function normalizeFriendCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const code = input.toUpperCase().replace(/[\s-]+/g, '');
  if (code.length !== FRIEND_CODE_LENGTH) return null;
  return [...code].every(char => CODE_ALPHABET.includes(char)) ? code : null;
}

export function formatFriendCode(code: string): string {
  return code.length === FRIEND_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** Prénom affiché aux amis : jamais l'adresse e-mail. */
export function friendDisplayName(rawName: unknown): string {
  const name = typeof rawName === 'string' ? rawName.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.includes('@')) return 'Ami SeenIt';
  return name.split(' ')[0].slice(0, 40);
}

export function emptyFriendGraph(name: string, code: string): FriendGraph {
  return { name, code, sharing: true, friends: {}, incoming: {}, outgoing: {} };
}

/** Relit un document Firestore sans lui faire confiance. */
export function normalizeFriendGraph(raw: unknown): FriendGraph | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.code !== 'string' || !value.code) return null;
  const links = (input: unknown): Record<string, FriendLink> => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
    return Object.fromEntries(Object.entries(input as Record<string, unknown>).flatMap(([uid, link]) => {
      if (!isUid(uid) || !link || typeof link !== 'object') return [];
      const entry = link as Record<string, unknown>;
      return [[uid, { name: friendDisplayName(entry.name), at: Number(entry.at) || 0 }]];
    }));
  };
  return {
    name: friendDisplayName(value.name), code: value.code, sharing: value.sharing !== false,
    friends: links(value.friends), incoming: links(value.incoming), outgoing: links(value.outgoing),
  };
}

function isUid(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

/**
 * Demande d'ami de `me` vers `target`. Si `target` avait déjà demandé `me`, les deux demandes se rejoignent et
 * l'amitié est créée tout de suite. Renvoie `true` quand l'amitié est établie.
 */
export function applyFriendRequest(meUid: string, me: FriendGraph, targetUid: string, target: FriendGraph, now: number): boolean {
  if (meUid === targetUid) throw new FriendError('self', 'C’est ton propre code.');
  if (me.friends[targetUid]) throw new FriendError('already_friends', `${target.name} est déjà ton ami.`);
  if (me.incoming[targetUid]) {
    applyFriendAccept(meUid, me, targetUid, target, now);
    return true;
  }
  if (me.outgoing[targetUid]) throw new FriendError('already_requested', `Demande déjà envoyée à ${target.name}.`);
  if (Object.keys(me.friends).length >= FRIEND_LIMIT || Object.keys(target.friends).length >= FRIEND_LIMIT) throw new FriendError('limit', 'Nombre maximal d’amis atteint.');
  if (Object.keys(me.outgoing).length >= FRIEND_PENDING_LIMIT || Object.keys(target.incoming).length >= FRIEND_PENDING_LIMIT) throw new FriendError('limit', 'Trop de demandes en attente.');
  me.outgoing[targetUid] = { name: target.name, at: now };
  target.incoming[meUid] = { name: me.name, at: now };
  return false;
}

/** `me` accepte la demande reçue de `requester` : le lien devient réciproque. */
export function applyFriendAccept(meUid: string, me: FriendGraph, requesterUid: string, requester: FriendGraph, now: number): void {
  if (!me.incoming[requesterUid]) throw new FriendError('not_found', 'Cette demande n’existe plus.');
  if (Object.keys(me.friends).length >= FRIEND_LIMIT || Object.keys(requester.friends).length >= FRIEND_LIMIT) throw new FriendError('limit', 'Nombre maximal d’amis atteint.');
  delete me.incoming[requesterUid];
  delete requester.outgoing[meUid];
  me.friends[requesterUid] = { name: requester.name, at: now };
  requester.friends[meUid] = { name: me.name, at: now };
}

/** Retirer un ami, refuser une demande reçue ou annuler une demande envoyée : le lien disparaît des deux côtés. */
export function applyFriendRemoval(meUid: string, me: FriendGraph, otherUid: string, other: FriendGraph | null): void {
  delete me.friends[otherUid];
  delete me.incoming[otherUid];
  delete me.outgoing[otherUid];
  if (!other) return;
  delete other.friends[meUid];
  delete other.incoming[meUid];
  delete other.outgoing[meUid];
}

const MEDIA_STATUSES: readonly FriendMediaStatus[] = ['watching', 'completed', 'plan_to_watch', 'dropped'];

function boundedInt(value: unknown, min: number, max: number): number | undefined {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : undefined;
}

/** Valide la carte envoyée par le client : champs connus, bornés, au plus 300 lignes, les plus récentes. */
export function normalizeFriendCardItems(input: unknown): FriendCardItem[] {
  if (!Array.isArray(input)) throw new FriendError('invalid', 'Carte d’activité invalide.');
  const seen = new Set<string>();
  const items: FriendCardItem[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const value = raw as Record<string, unknown>;
    if (typeof value.k !== 'string' || !/^(tv|movie):[1-9]\d{0,9}$/.test(value.k) || seen.has(value.k)) continue;
    if (typeof value.t !== 'string' || !value.t.trim()) continue;
    const status = MEDIA_STATUSES.find(candidate => candidate === value.st);
    if (!status) continue;
    seen.add(value.k);
    const item: FriendCardItem = { k: value.k, t: value.t.trim().slice(0, 120), st: status, at: boundedInt(value.at, 0, 4_102_444_800_000) ?? 0 };
    if (typeof value.p === 'string' && /^\/[A-Za-z0-9_.-]{1,80}$/.test(value.p)) item.p = value.p;
    if (value.k.startsWith('tv:')) {
      const season = boundedInt(value.s, 0, 500), episode = boundedInt(value.e, 1, 5_000);
      if (season !== undefined && episode !== undefined) { item.s = season; item.e = episode; }
      const seenCount = boundedInt(value.n, 0, 50_000), total = boundedInt(value.tot, 0, 50_000);
      if (seenCount !== undefined) item.n = seenCount;
      if (total !== undefined) item.tot = total;
    }
    const rating = Number(value.r);
    if (Number.isFinite(rating) && rating > 0 && rating <= 10) item.r = Math.round(rating * 10) / 10;
    items.push(item);
  }
  return items.sort((a, b) => b.at - a.at).slice(0, FRIEND_CARD_ITEM_LIMIT);
}

export function normalizeFriendCard(raw: unknown): FriendCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  let items: FriendCardItem[] = [];
  try { items = normalizeFriendCardItems(value.items ?? []); } catch { items = []; }
  return { name: friendDisplayName(value.name), sharing: value.sharing !== false, updatedAt: Number(value.updatedAt) || 0, items };
}

function pendingList(links: Record<string, FriendLink>): FriendPending[] {
  return Object.entries(links).map(([uid, link]) => ({ uid, name: link.name, at: link.at })).sort((a, b) => b.at - a.at);
}

/**
 * Vue renvoyée au client : un ami qui ne partage plus son activité garde sa place, sans carte. Un ami qui n'a
 * encore rien publié (carte absente) n'est pas confondu avec un partage coupé (retour v1.4.362).
 */
export function buildFriendsOverview(graph: FriendGraph, cards: ReadonlyMap<string, FriendCard | null>): FriendsOverview {
  const friends = Object.entries(graph.friends).map(([uid, link]): FriendSummary => {
    const card = cards.get(uid);
    return {
      uid, name: card?.name || link.name, since: link.at,
      card: card && card.sharing ? { updatedAt: card.updatedAt, items: card.items } : null,
      ...(card && !card.sharing ? { sharingOff: true } : {}),
    };
  }).sort((a, b) => (b.card?.updatedAt ?? 0) - (a.card?.updatedAt ?? 0) || a.name.localeCompare(b.name, 'fr'));
  return { code: graph.code, name: graph.name, sharing: graph.sharing, friends, incoming: pendingList(graph.incoming), outgoing: pendingList(graph.outgoing) };
}
