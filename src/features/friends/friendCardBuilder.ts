import type { Show } from '../../types.ts';
import { FRIEND_CARD_ITEM_LIMIT, type FriendCardItem, type FriendMediaStatus } from './friendsCore.ts';

const EPISODE_KEY = /^(?:s\s*)?(\d+)\s*(?:x|e)\s*(\d+)$/i;
const TMDB_PATH = /^\/[A-Za-z0-9_.-]{1,80}$/;
const TMDB_IMAGE_URL = /^https:\/\/image\.tmdb\.org\/t\/p\/[a-z0-9]+(\/[A-Za-z0-9_.-]{1,80})$/;

/**
 * Chemin TMDB court partagé aux amis. La fiche enregistre souvent l'affiche en URL complète
 * (`https://image.tmdb.org/t/p/w500/…`) : on en garde le chemin, sinon l'ami voyait une case vide (retour du 03/12).
 */
export function friendPosterPath(posterPath: string | null | undefined): string | undefined {
  const value = String(posterPath ?? '').trim();
  if (TMDB_PATH.test(value)) return value;
  return TMDB_IMAGE_URL.exec(value)?.[1];
}

function lastSeenEpisode(show: Pick<Show, 'seenEpisodes'>): { s: number; e: number } | null {
  let best: { s: number; e: number } | null = null;
  for (const key of show.seenEpisodes || []) {
    const match = EPISODE_KEY.exec(String(key).trim());
    if (!match) continue;
    const s = Number(match[1]), e = Number(match[2]);
    if (s <= 0) continue;
    if (!best || s > best.s || (s === best.s && e > best.e)) best = { s, e };
  }
  return best;
}

function lastActivity(show: Show): number {
  let at = Number(show.lastWatchedAt) || 0;
  for (const record of Object.values(show.episodeRecords || {})) at = Math.max(at, Number(record?.watchedAt) || 0);
  return at || Number(show.updatedAt) || Number(show.createdAt) || 0;
}

function seenRegularEpisodes(show: Pick<Show, 'seenEpisodes'>): number {
  return new Set((show.seenEpisodes || []).flatMap(key => {
    const match = EPISODE_KEY.exec(String(key).trim());
    return match && Number(match[1]) > 0 ? [`${Number(match[1])}x${Number(match[2])}`] : [];
  })).size;
}

/**
 * SEENIT-SOCIAL-001 — Carte d'activité partagée aux amis : titre, affiche, statut, dernier épisode vu, note.
 * Jamais de téléchargements, Plex, appareils ni historique détaillé ; les 300 titres les plus récents au plus.
 */
export function buildFriendCardItems(shows: readonly Show[]): FriendCardItem[] {
  const items: FriendCardItem[] = [];
  for (const show of shows) {
    const tmdbId = Number(show.tmdbId);
    if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0 || (show.mediaType !== 'tv' && show.mediaType !== 'movie')) continue;
    const title = String(show.title || '').trim();
    if (!title) continue;
    const status: FriendMediaStatus = show.status;
    const item: FriendCardItem = { k: `${show.mediaType}:${tmdbId}`, t: title, st: status, at: lastActivity(show) };
    const poster = friendPosterPath(show.posterPath);
    if (poster) item.p = poster;
    if (show.mediaType === 'tv') {
      const last = lastSeenEpisode(show);
      if (last) { item.s = last.s; item.e = last.e; }
      item.n = seenRegularEpisodes(show);
      const total = Number(show.totalAiredEpisodes ?? show.totalEpisodes);
      if (Number.isSafeInteger(total) && total > 0) item.tot = total;
    }
    const rating = Number(show.userRating);
    if (Number.isFinite(rating) && rating > 0 && rating <= 10) item.r = rating;
    items.push(item);
  }
  return items.sort((a, b) => b.at - a.at).slice(0, FRIEND_CARD_ITEM_LIMIT);
}

/** Empreinte stable : la carte n'est republiée que si ce qu'un ami voit a changé. */
export function friendCardSignature(items: readonly FriendCardItem[], sharing: boolean): string {
  let hash = 2166136261;
  const text = `${sharing ? 1 : 0}|${JSON.stringify(items)}`;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${items.length}:${(hash >>> 0).toString(36)}`;
}
