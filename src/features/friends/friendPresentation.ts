import type { Show } from '../../types.ts';
import type { FriendCardItem, FriendSummary } from './friendsCore.ts';

/** Ouvre un titre venu d'un ami (notification) : écouté par la couche des amis, qui sait ouvrir une fiche TMDB. */
/** Push d'ami reçu par la PWA au premier plan : les amis sont relus. */
export const FRIEND_PUSH_EVENT = 'seenit-friend-push';
export const FRIEND_OPEN_MEDIA_EVENT = 'seenit-friend-open-media';

export interface FriendOnMedia {
  friend: FriendSummary;
  item: FriendCardItem;
}

/** Les amis qui suivent ce média, le plus récemment actif d'abord. */
export function friendsOnMedia(friends: readonly FriendSummary[], mediaType: 'tv' | 'movie', tmdbId: number | string | null | undefined): FriendOnMedia[] {
  const key = `${mediaType}:${Number(tmdbId)}`;
  return friends.flatMap(friend => {
    const item = friend.card?.items.find(candidate => candidate.k === key);
    return item ? [{ friend, item }] : [];
  }).sort((a, b) => b.item.at - a.item.at);
}

export function episodeCode(season: number, episode: number): string {
  return `S${String(season).padStart(2, '0')} | E${String(episode).padStart(2, '0')}`;
}

const EPISODE_KEY = /^(?:s\s*)?(\d+)\s*(?:x|e)\s*(\d+)$/i;

export function mySeenRegularCount(show: Pick<Show, 'seenEpisodes'> | null | undefined): number {
  return new Set((show?.seenEpisodes || []).flatMap(key => {
    const match = EPISODE_KEY.exec(String(key).trim());
    return match && Number(match[1]) > 0 ? [`${Number(match[1])}x${Number(match[2])}`] : [];
  })).size;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count > 1 ? 's' : ''}`;
}

export interface FriendMediaLine {
  title: string;
  detail: string | null;
  /** Action proposée pour en parler. */
  talk: string;
}

/**
 * Phrase courte affichée sur une fiche. Jamais de titre d'épisode : seul le code (S02 | E08) est montré, pour qu'un ami
 * en avance ne divulgâche rien.
 */
export function describeFriendOnMedia(entry: FriendOnMedia, myShow: Show | null | undefined, now = Date.now()): FriendMediaLine {
  const { friend, item } = entry;
  const name = friend.name;
  const rating = item.r ? ` · il met ★ ${formatFriendRating(item.r)}` : '';
  const when = formatFriendAgo(item.at, now);
  if (item.k.startsWith('movie:')) {
    if (item.st === 'completed') return { title: `${name} l’a vu`, detail: [when ? `Vu ${when}` : null, item.r ? `★ ${formatFriendRating(item.r)}` : null].filter(Boolean).join(' · ') || null, talk: 'En parler' };
    if (item.st === 'dropped') return { title: `${name} n’a pas accroché`, detail: when ? `Abandonné ${when}` : null, talk: 'En parler' };
    const iWant = myShow?.status === 'plan_to_watch';
    return { title: iWant ? `${name} veut le voir aussi` : `${name} veut le voir`, detail: when ? `Dans sa liste depuis ${when.replace(/^il y a /, '')}` : null, talk: 'On se le fait ?' };
  }
  const position = item.s !== undefined && item.e !== undefined ? episodeCode(item.s, item.e) : null;
  if (item.st === 'completed') return { title: `${name} a fini la série`, detail: [when ? `Terminée ${when}` : null, item.r ? `★ ${formatFriendRating(item.r)}` : null].filter(Boolean).join(' · ') || null, talk: 'En parler' };
  if (item.st === 'dropped') return { title: `${name} a abandonné${position ? ` en ${position}` : ''}`, detail: when ? `Arrêtée ${when}` : null, talk: 'En parler' };
  if (!position) return { title: `${name} veut la voir aussi`, detail: null, talk: 'On s’y met ?' };
  const mine = mySeenRegularCount(myShow);
  const followed = Boolean(myShow) && mine > 0;
  const gap = followed && item.n !== undefined ? item.n - mine : null;
  const detail = `${when ? `Vu ${when}` : 'En cours'}${rating}`;
  if (gap === null) return { title: `${name} en est à ${position}`, detail, talk: 'En parler' };
  if (gap > 0) return { title: `${name} est ${plural(gap, 'épisode')} devant toi`, detail, talk: 'En parler' };
  if (gap < 0) return { title: `${name} est ${plural(-gap, 'épisode')} derrière toi`, detail, talk: 'En parler' };
  return { title: `${name} en est au même épisode`, detail, talk: 'En parler' };
}

export function formatFriendRating(rating: number): string {
  return Number.isInteger(rating) ? String(rating) : rating.toFixed(1).replace('.', ',');
}

/** « il y a 2 h », « hier », « il y a 3 jours », « le 14 nov. ». */
export function formatFriendAgo(at: number, now = Date.now()): string | null {
  if (!at || at > now + 60_000) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 2) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'hier';
  if (days < 7) return `il y a ${days} jours`;
  return `le ${new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' }).format(new Date(at))}`;
}

/** Message prérempli pour « En parler » : jamais de spoiler, juste le titre. */
export function friendTalkMessage(friendName: string, title: string, mediaType: 'tv' | 'movie'): string {
  return mediaType === 'movie' ? `Salut ${friendName} ! T’as pensé quoi de ${title} ?` : `Salut ${friendName} ! T’en es où de ${title} ?`;
}

export const FRIEND_TONES = ['#8EA2FF', '#5FD3A6', '#F08AB4', '#7FC8F8', '#F5A97F', '#C3A6FF'] as const;

/** Couleur stable par ami, distincte de l'or SeenIt. */
export function friendTone(uid: string): string {
  let hash = 2166136261;
  for (let index = 0; index < uid.length; index += 1) {
    hash ^= uid.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 13;
  return FRIEND_TONES[(hash >>> 0) % FRIEND_TONES.length];
}
