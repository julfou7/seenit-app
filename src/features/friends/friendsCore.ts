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
/** Derniers visionnages partagés (son historique) : 40 au plus. */
export const FRIEND_HISTORY_LIMIT = 40;
/** Recommandations reçues gardées : les 30 plus récentes. */
export const FRIEND_RECOMMENDATION_LIMIT = 30;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const FRIEND_CODE_LENGTH = 8;

/** `photo` : photo du compte Google de l'ami, quand il en a une (retour du 07/12 : la seule initiale ne parlait pas). */
export interface FriendLink { name: string; at: number; photo?: string }

/** Document serveur `friendGraph/{uid}`. */
export interface FriendGraph {
  name: string;
  /** Photo du compte Google, recopiée dans les liens et la carte que lisent les amis. */
  photo?: string;
  code: string;
  sharing: boolean;
  friends: Record<string, FriendLink>;
  incoming: Record<string, FriendLink>;
  outgoing: Record<string, FriendLink>;
  /** Recommandations reçues de mes amis, les plus récentes d'abord. */
  recos: FriendRecommendation[];
}

/** « Julian te recommande Severance » : un titre envoyé par un ami, avec son affiche. */
export interface FriendRecommendation { from: string; name: string; k: string; t: string; p?: string; at: number }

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
  /** Image de fond TMDB (chemin court), pour les lignes de son historique. */
  b?: string;
}

/** Un visionnage partagé : un épisode (s, e) ou un film, à son heure réelle. */
export interface FriendViewing { k: string; s?: number; e?: number; at: number }

/** Document serveur `friendCards/{uid}`. */
export interface FriendCard {
  name: string;
  photo?: string;
  sharing: boolean;
  updatedAt: number;
  items: FriendCardItem[];
  /** Ses derniers visionnages datés, du plus récent au plus ancien. */
  history?: FriendViewing[];
}

export interface FriendSummary {
  uid: string; name: string; photo?: string; since: number; card: Omit<FriendCard, 'sharing' | 'name' | 'photo'> | null;
  /** Vrai seulement quand l'ami a coupé le partage ; sans carte ni ce drapeau, il n'a encore rien publié (retour v1.4.362). */
  sharingOff?: boolean;
}
export interface FriendPending { uid: string; name: string; at: number; photo?: string }

export interface FriendsOverview {
  code: string;
  name: string;
  sharing: boolean;
  friends: FriendSummary[];
  incoming: FriendPending[];
  outgoing: FriendPending[];
  recommendations: FriendRecommendation[];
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

/**
 * Photo affichée aux amis : seulement une photo de compte Google (https, `*.googleusercontent.com`), jamais une URL
 * arbitraire qu'un client pourrait imposer à l'appareil de ses amis.
 */
export function friendPhotoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value || value.length > 1_000) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && /(^|\.)googleusercontent\.com$/.test(url.hostname) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Lien d'ami avec sa photo quand il en a une (pas de champ vide en base). */
function friendLink(graph: Pick<FriendGraph, 'name' | 'photo'>, at: number): FriendLink {
  return graph.photo ? { name: graph.name, at, photo: graph.photo } : { name: graph.name, at };
}

export function emptyFriendGraph(name: string, code: string, photo?: string): FriendGraph {
  const graph: FriendGraph = { name, code, sharing: true, friends: {}, incoming: {}, outgoing: {}, recos: [] };
  const safePhoto = friendPhotoUrl(photo);
  if (safePhoto) graph.photo = safePhoto;
  return graph;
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
      const photo = friendPhotoUrl(entry.photo);
      return [[uid, { name: friendDisplayName(entry.name), at: Number(entry.at) || 0, ...(photo ? { photo } : {}) }]];
    }));
  };
  const photo = friendPhotoUrl(value.photo);
  return {
    name: friendDisplayName(value.name), ...(photo ? { photo } : {}), code: value.code, sharing: value.sharing !== false,
    friends: links(value.friends), incoming: links(value.incoming), outgoing: links(value.outgoing),
    recos: normalizeFriendRecommendations(value.recos),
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
  me.outgoing[targetUid] = friendLink(target, now);
  target.incoming[meUid] = friendLink(me, now);
  return false;
}

/** `me` accepte la demande reçue de `requester` : le lien devient réciproque. */
export function applyFriendAccept(meUid: string, me: FriendGraph, requesterUid: string, requester: FriendGraph, now: number): void {
  if (!me.incoming[requesterUid]) throw new FriendError('not_found', 'Cette demande n’existe plus.');
  if (Object.keys(me.friends).length >= FRIEND_LIMIT || Object.keys(requester.friends).length >= FRIEND_LIMIT) throw new FriendError('limit', 'Nombre maximal d’amis atteint.');
  delete me.incoming[requesterUid];
  delete requester.outgoing[meUid];
  me.friends[requesterUid] = friendLink(requester, now);
  requester.friends[meUid] = friendLink(me, now);
}

/** Retirer un ami, refuser une demande reçue ou annuler une demande envoyée : le lien disparaît des deux côtés. */
export function applyFriendRemoval(meUid: string, me: FriendGraph, otherUid: string, other: FriendGraph | null): void {
  delete me.friends[otherUid];
  delete me.incoming[otherUid];
  delete me.outgoing[otherUid];
  // Une amitié qui cesse efface ses recommandations des deux côtés : elles ne reviennent pas si le lien se refait.
  me.recos = me.recos.filter(reco => reco.from !== otherUid);
  if (!other) return;
  delete other.friends[meUid];
  delete other.incoming[meUid];
  delete other.outgoing[meUid];
  other.recos = other.recos.filter(reco => reco.from !== meUid);
}

const MEDIA_KEY = /^(tv|movie):[1-9]\d{0,9}$/;
const IMAGE_PATH = /^\/[A-Za-z0-9_.-]{1,80}$/;

export function normalizeFriendRecommendations(input: unknown): FriendRecommendation[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((raw): FriendRecommendation[] => {
    if (!raw || typeof raw !== 'object') return [];
    const value = raw as Record<string, unknown>;
    if (!isUid(value.from) || typeof value.k !== 'string' || !MEDIA_KEY.test(value.k) || typeof value.t !== 'string' || !value.t.trim()) return [];
    const at = boundedInt(value.at, 0, 4_102_444_800_000);
    if (at === undefined) return [];
    const reco: FriendRecommendation = { from: value.from, name: friendDisplayName(value.name), k: value.k, t: value.t.trim().slice(0, 120), at };
    if (typeof value.p === 'string' && IMAGE_PATH.test(value.p)) reco.p = value.p;
    return [reco];
  }).sort((a, b) => b.at - a.at).slice(0, FRIEND_RECOMMENDATION_LIMIT);
}

/**
 * `fromUid` recommande un titre à `to`, qui doit être son ami. Une même recommandation du même ami remplace la
 * précédente (pas de doublon), et seules les 30 plus récentes sont gardées.
 */
export function applyFriendRecommendation(fromUid: string, fromName: string, to: FriendGraph, input: unknown, now: number): FriendRecommendation {
  if (!to.friends[fromUid]) throw new FriendError('not_found', 'Vous n’êtes plus amis.');
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const [reco] = normalizeFriendRecommendations([{ from: fromUid, name: fromName, k: value.k, t: value.t, p: value.p, at: now }]);
  if (!reco) throw new FriendError('invalid', 'Titre invalide.');
  to.recos = normalizeFriendRecommendations([reco, ...to.recos.filter(entry => !(entry.from === fromUid && entry.k === reco.k))]);
  return reco;
}

/** Valide l'historique envoyé par le client : identités connues, épisode borné, les 40 plus récents. */
export function normalizeFriendHistory(input: unknown): FriendViewing[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  return input.flatMap((raw): FriendViewing[] => {
    if (!raw || typeof raw !== 'object') return [];
    const value = raw as Record<string, unknown>;
    if (typeof value.k !== 'string' || !MEDIA_KEY.test(value.k)) return [];
    const at = boundedInt(value.at, 1, 4_102_444_800_000);
    if (at === undefined) return [];
    const viewing: FriendViewing = { k: value.k, at };
    if (value.k.startsWith('tv:')) {
      const season = boundedInt(value.s, 0, 500), episode = boundedInt(value.e, 1, 5_000);
      if (season === undefined || episode === undefined) return [];
      viewing.s = season; viewing.e = episode;
    }
    const identity = `${viewing.k}:${viewing.s ?? ''}x${viewing.e ?? ''}`;
    if (seen.has(identity)) return [];
    seen.add(identity);
    return [viewing];
  }).sort((a, b) => b.at - a.at).slice(0, FRIEND_HISTORY_LIMIT);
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
    if (typeof value.k !== 'string' || !MEDIA_KEY.test(value.k) || seen.has(value.k)) continue;
    if (typeof value.t !== 'string' || !value.t.trim()) continue;
    const status = MEDIA_STATUSES.find(candidate => candidate === value.st);
    if (!status) continue;
    seen.add(value.k);
    const item: FriendCardItem = { k: value.k, t: value.t.trim().slice(0, 120), st: status, at: boundedInt(value.at, 0, 4_102_444_800_000) ?? 0 };
    if (typeof value.p === 'string' && IMAGE_PATH.test(value.p)) item.p = value.p;
    if (typeof value.b === 'string' && IMAGE_PATH.test(value.b)) item.b = value.b;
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
  const photo = friendPhotoUrl(value.photo);
  return { name: friendDisplayName(value.name), ...(photo ? { photo } : {}), sharing: value.sharing !== false, updatedAt: Number(value.updatedAt) || 0, items, history: normalizeFriendHistory(value.history) };
}

function pendingList(links: Record<string, FriendLink>): FriendPending[] {
  return Object.entries(links).map(([uid, link]) => ({ uid, name: link.name, at: link.at, ...(link.photo ? { photo: link.photo } : {}) })).sort((a, b) => b.at - a.at);
}

/**
 * Vue renvoyée au client : un ami qui ne partage plus son activité garde sa place, sans carte. Un ami qui n'a
 * encore rien publié (carte absente) n'est pas confondu avec un partage coupé (retour v1.4.362).
 */
export function buildFriendsOverview(graph: FriendGraph, cards: ReadonlyMap<string, FriendCard | null>): FriendsOverview {
  const friends = Object.entries(graph.friends).map(([uid, link]): FriendSummary => {
    const card = cards.get(uid);
    // La carte porte la photo la plus récente (republiée par l'ami) ; le lien garde celle du jour de l'amitié.
    const photo = card?.photo || link.photo;
    return {
      uid, name: card?.name || link.name, ...(photo ? { photo } : {}), since: link.at,
      card: card && card.sharing ? { updatedAt: card.updatedAt, items: card.items, history: card.history } : null,
      ...(card && !card.sharing ? { sharingOff: true } : {}),
    };
  }).sort((a, b) => (b.card?.updatedAt ?? 0) - (a.card?.updatedAt ?? 0) || a.name.localeCompare(b.name, 'fr'));
  // Une recommandation d'un ancien ami disparaît avec l'amitié.
  const recommendations = graph.recos.filter(reco => Boolean(graph.friends[reco.from]));
  return { code: graph.code, name: graph.name, sharing: graph.sharing, friends, incoming: pendingList(graph.incoming), outgoing: pendingList(graph.outgoing), recommendations };
}
