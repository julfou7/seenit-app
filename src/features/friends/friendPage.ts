import type { Show } from '../../types.ts';
import type { FriendCardItem, FriendViewing } from './friendsCore.ts';
import { episodeCode, mySeenRegularCount } from './friendPresentation.ts';

/**
 * SEENIT-SOCIAL-001 — Ce que la page d'un ami calcule à partir de sa carte et de ma bibliothèque, sans lecture en
 * plus. Rien ici ne montre le titre d'un épisode que je n'ai pas vu.
 */

const EPISODE_KEY = /^(?:s\s*)?(\d+)\s*(?:x|e)\s*(\d+)$/i;
const RECENT_MS = 7 * 24 * 3_600_000;

export const mediaKey = (show: Pick<Show, 'mediaType' | 'tmdbId'>) => `${show.mediaType}:${Number(show.tmdbId)}`;

function mySeenSet(show: Pick<Show, 'seenEpisodes'> | undefined): Set<string> {
  return new Set((show?.seenEpisodes || []).flatMap(key => {
    const match = EPISODE_KEY.exec(String(key).trim());
    return match ? [`${Number(match[1])}x${Number(match[2])}`] : [];
  }));
}

function myLastSeen(show: Pick<Show, 'seenEpisodes'>): [number, number] | null {
  let best: [number, number] | null = null;
  for (const key of mySeenSet(show)) {
    const [s, e] = key.split('x').map(Number);
    if (s <= 0) continue;
    if (!best || s > best[0] || (s === best[0] && e > best[1])) best = [s, e];
  }
  return best;
}


export interface TogetherEntry { show: Show; item: FriendCardItem; detail: string }

/** Séries que nous regardons tous les deux en ce moment, celle où il a avancé le plus récemment d'abord. */
export function friendTogether(items: readonly FriendCardItem[], mine: ReadonlyMap<string, Show>, name: string): TogetherEntry[] {
  return items.flatMap(item => {
    const show = mine.get(item.k);
    if (!show || show.mediaType !== 'tv' || item.st !== 'watching' || item.s === undefined || show.status !== 'watching' || show.isArchived) return [];
    const gap = item.n !== undefined ? mySeenRegularCount(show) - item.n : 0;
    // Court, sinon la carte Reprendre coupe la ligne (retour du 04/12 : « Tu as 10 ép. d’avance s… »).
    const detail = gap > 0 ? `Toi +${gap} ép.` : gap < 0 ? `${name} +${-gap} ép.` : `${name} au même point`;
    return [{ show, item, detail }];
  }).sort((a, b) => b.item.at - a.item.at);
}

export interface SameEpisode { show: Show; code: string; at: number }

/** Le dernier épisode qu'il a vu cette semaine et que j'ai vu aussi : de quoi en parler sans spoiler. */
export function friendSameEpisode(history: readonly FriendViewing[], mine: ReadonlyMap<string, Show>, now = Date.now()): SameEpisode | null {
  for (const viewing of history) {
    if (now - viewing.at > RECENT_MS) break;
    if (viewing.s === undefined || viewing.e === undefined) continue;
    const show = mine.get(viewing.k);
    if (show && mySeenSet(show).has(`${viewing.s}x${viewing.e}`)) return { show, code: episodeCode(viewing.s, viewing.e), at: viewing.at };
  }
  return null;
}

export interface FriendHistoryRow { key: string; k: string; title: string; code?: string; note: string; at: number; images: string[] }

/**
 * Son historique, une ligne par visionnage, comme Mon historique : affiche de l'œuvre (jamais l'image d'un épisode),
 * titre d'épisode si je l'ai vu, sinon où j'en suis, sur une ligne (retour du 20/12 : « titre masqué » allongeait la carte).
 */
export function friendHistoryRows(history: readonly FriendViewing[], items: readonly FriendCardItem[], mine: ReadonlyMap<string, Show>): FriendHistoryRow[] {
  const byKey = new Map(items.map(item => [item.k, item]));
  return history.flatMap(viewing => {
    const item = byKey.get(viewing.k);
    if (!item) return [];
    const show = mine.get(viewing.k);
    const images = [item.p, item.b].filter((value): value is string => Boolean(value));
    const base = { key: `${viewing.k}:${viewing.s ?? ''}x${viewing.e ?? ''}:${viewing.at}`, k: viewing.k, title: item.t, at: viewing.at, images };
    if (viewing.s === undefined || viewing.e === undefined) {
      return [{ ...base, note: !show ? 'Pas dans ta liste' : show.seenEpisodes?.includes('movie') ? 'Tu l’as vu aussi' : 'Dans tes films à voir' }];
    }
    const code = episodeCode(viewing.s, viewing.e);
    if (!show) return [{ ...base, code, note: 'Pas dans ta liste' }];
    if (mySeenSet(show).has(`${viewing.s}x${viewing.e}`)) {
      const record = show.episodeRecords?.[`${viewing.s}x${viewing.e}`];
      const name = [record?.episodeTitle, record?.name, record?.title].find((value): value is string => typeof value === 'string' && Boolean(value.trim())) ?? '';
      return [{ ...base, code, note: name || 'Tu l’as vu aussi' }];
    }
    const last = myLastSeen(show);
    return [{ ...base, code, note: last ? `Toi : ${episodeCode(last[0], last[1])}` : 'Pas encore commencée' }];
  });
}

/** Ce qu'il regarde ou a fini récemment et qui n'est pas dans ma liste : de quoi explorer chez lui (grille Explorer). */
export function friendOnlyTitles(items: readonly FriendCardItem[], mine: ReadonlyMap<string, Show>, limit = 24): FriendCardItem[] {
  return items.filter(item => !mine.has(item.k) && (item.st === 'watching' || item.st === 'completed') && (item.k.startsWith('movie:') ? item.st === 'completed' : (item.n ?? 0) > 0)).slice(0, limit);
}

/** Il a vu le film, ou au moins un épisode de la série (une série abandonnée a été commencée). */
function friendStarted(item: FriendCardItem | undefined): boolean {
  if (!item) return false;
  if (item.k.startsWith('movie:')) return item.st === 'completed';
  return item.st === 'completed' || item.st === 'dropped' || (item.n ?? 0) > 0;
}

/** Retour du 04/12 : mes coups de cœur (titres likés) qu'il n'a pas commencés, même s'ils sont dans sa liste à voir. */
export function recommendableTitles(shows: readonly Show[], items: readonly FriendCardItem[], limit = 12): Show[] {
  const his = new Map(items.map(item => [item.k, item]));
  return shows.filter(show => show.isFavorite === true && !friendStarted(his.get(mediaKey(show))))
    .sort((a, b) => (Number(b.lastWatchedAt) || Number(b.updatedAt) || 0) - (Number(a.lastWatchedAt) || Number(a.updatedAt) || 0)).slice(0, limit);
}

/** Mes séries qui reviennent bientôt et qu'il suit aussi. */
export function bothWaiting(shows: readonly Show[], items: readonly FriendCardItem[], today: string): Show[] {
  const his = new Map(items.map(item => [item.k, item]));
  return shows.filter(show => {
    const item = his.get(mediaKey(show));
    const next = show.nextEpisodeToAir as { air_date?: string | null } | null | undefined;
    return show.mediaType === 'tv' && item && item.st !== 'dropped' && item.st !== 'plan_to_watch' && !show.isArchived && show.status !== 'dropped' && Boolean(next?.air_date && next.air_date >= today);
  }).sort((a, b) => String((a.nextEpisodeToAir as { air_date?: string } | null)?.air_date).localeCompare(String((b.nextEpisodeToAir as { air_date?: string } | null)?.air_date)));
}

/** Lance `run` quand plus aucun Retour n'est en cours (aucun `popstate` depuis 80 ms, 150 ms au moins). */
export function afterHistorySettles(run: () => void, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): void {
  let timer = setTimeout(done, 150);
  function onPop() { clearTimeout(timer); timer = setTimeout(done, 80); }
  function done() { target.removeEventListener('popstate', onPop); run(); }
  target.addEventListener('popstate', onPop);
}
