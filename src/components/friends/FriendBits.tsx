import { MessageCircle, Send } from 'lucide-react';
import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { Show } from '../../types';
import { useFriendsStore } from '../../features/friends/friendsStore';
import { describeFriendOnMedia, episodeCode, friendTalkMessage, friendTone, friendsOnMedia, mySeenRegularCount, type FriendOnMedia } from '../../features/friends/friendPresentation';
import { useToastStore } from '../../store/toastStore';

export const FRIEND_TEXT = '#D5DCFF';
const FRIEND_CARD_STYLE: CSSProperties = { boxShadow: 'inset 0 0 0 1px rgba(142,162,255,0.28)' };

/** Pas de point « en ligne » : SeenIt ne sait pas si un ami a l'appli ouverte à l'instant (retour du 03/12). */
export function FriendAvatar({ uid, name, size = 22, ring = '#09090b', className = '' }: { uid: string; name: string; size?: number; ring?: string; className?: string }) {
  const tone = friendTone(uid);
  return <span aria-hidden="true" className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-extrabold text-[#0b0d1a] ${className}`}
    style={{ width: size, height: size, fontSize: Math.round(size * 0.48), background: `linear-gradient(135deg,color-mix(in srgb,${tone} 55%,white),${tone})`, boxShadow: `0 0 0 2px ${ring}` }}>
    {(name.trim()[0] || '?').toUpperCase()}
  </span>;
}


/** « En parler » : partage natif d'un message sans spoiler, ou copie du message à défaut. */
export async function talkToFriend(friendName: string, title: string, mediaType: 'tv' | 'movie'): Promise<void> {
  const text = friendTalkMessage(friendName, title, mediaType);
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try { await navigator.share({ text }); return; } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    useToastStore.getState().showToast(`Message pour ${friendName} copié`, 'info');
  } catch {
    useToastStore.getState().showToast(text, 'info');
  }
}

function useFriendsOnMedia(mediaType: 'tv' | 'movie', tmdbId: number | string | null | undefined): FriendOnMedia[] {
  const enabled = useFriendsStore(state => state.enabled);
  const friends = useFriendsStore(state => state.overview?.friends);
  if (!enabled || !friends?.length || !tmdbId) return [];
  return friendsOnMedia(friends, mediaType, tmdbId);
}

function CompareBar({ label, color, ratio, code, labelColor }: { label: string; color: string; ratio: number; code: string; labelColor: string }) {
  return <div className="flex items-center gap-2.5">
    <span className="w-[58px] truncate text-[12px] font-bold" style={{ color: labelColor }}>{label}</span>
    <span className="relative h-1.5 flex-1 rounded-full bg-zinc-800 overflow-hidden"><span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%`, background: color }} /></span>
    <span className="w-[72px] whitespace-nowrap text-right text-[12px] font-bold text-zinc-300 tabular-nums">{code}</span>
  </div>;
}

function lastSeenCode(show: Show | null | undefined): string {
  let best: [number, number] | null = null;
  for (const key of show?.seenEpisodes || []) {
    const match = /^(?:s\s*)?(\d+)\s*(?:x|e)\s*(\d+)$/i.exec(String(key).trim());
    if (!match || Number(match[1]) <= 0) continue;
    const pair: [number, number] = [Number(match[1]), Number(match[2])];
    if (!best || pair[0] > best[0] || (pair[0] === best[0] && pair[1] > best[1])) best = pair;
  }
  return best ? episodeCode(best[0], best[1]) : '—';
}

/**
 * SEENIT-SOCIAL-001 — Carte « amis » d'une fiche série ou film : où en est chaque ami, sa note, et un bouton pour en
 * parler. Aucun titre d'épisode n'est affiché, seulement le code, pour ne rien divulgâcher.
 */
export function FriendMediaCard({ mediaType, tmdbId, title, myShow, totalEpisodes, posterPath }: { mediaType: 'tv' | 'movie'; tmdbId: number | string | null | undefined; title: string; myShow: Show | null | undefined; totalEpisodes?: number; posterPath?: string | null }) {
  const onMedia = useFriendsOnMedia(mediaType, tmdbId);
  const entries = onMedia.slice(0, 4);
  const openFriend = useFriendsStore(state => state.openFriend);
  const enabled = useFriendsStore(state => state.enabled);
  const friends = useFriendsStore(state => state.overview?.friends);
  const recommend = useFriendsStore(state => state.recommend);
  const [sent, setSent] = useState<string[]>([]);
  // Retour du 03/12 : recommander un titre à un ami qui ne l'a pas ; il reçoit une notification (push).
  const others = enabled && Number(tmdbId) > 0 && title ? (friends ?? []).filter(friend => !onMedia.some(entry => entry.friend.uid === friend.uid)).slice(0, 6) : [];
  const send = async (uid: string, name: string) => {
    if (sent.includes(uid)) return;
    setSent(previous => [...previous, uid]);
    const result = await recommend(uid, { mediaType, tmdbId: Number(tmdbId), title, posterPath: posterPath ?? myShow?.posterPath });
    if (result.ok) useToastStore.getState().showToast(`« ${title} » recommandé à ${name}`, 'info');
    else { setSent(previous => previous.filter(entry => entry !== uid)); useToastStore.getState().showToast(result.message, 'error'); }
  };
  const recommendRow = others.length > 0 && <div className="flex flex-wrap items-center gap-2" data-friend-recommend="">
    <span className="text-[12.5px] font-bold text-zinc-400">Recommander à</span>
    {others.map(friend => <button key={friend.uid} type="button" disabled={sent.includes(friend.uid)} onClick={() => void send(friend.uid, friend.name)} aria-label={`Recommander ${title} à ${friend.name}`}
      className="flex h-9 items-center gap-1.5 rounded-full py-1 pl-1 pr-3 text-[12.5px] font-bold disabled:opacity-60 touch-manipulation" style={{ background: 'rgba(142,162,255,0.14)', color: '#8EA2FF' }}>
      <FriendAvatar uid={friend.uid} name={friend.name} size={26} ring="#18181b" />{sent.includes(friend.uid) ? 'Envoyé' : friend.name}{!sent.includes(friend.uid) && <Send size={13} aria-hidden="true" />}
    </button>)}
  </div>;
  if (!entries.length) return recommendRow ? <div className="rounded-[20px] bg-[rgba(24,24,27,0.7)] p-3.5" style={FRIEND_CARD_STYLE} data-friend-media-card="">{recommendRow}</div> : null;
  const now = Date.now();
  const mine = mySeenRegularCount(myShow);
  const bars = mediaType === 'tv' ? entries.filter(entry => entry.item.n !== undefined && (entry.item.tot || totalEpisodes)) : [];
  return <div className="rounded-[20px] bg-[rgba(24,24,27,0.7)] p-3.5 flex flex-col gap-3" style={FRIEND_CARD_STYLE} data-friend-media-card="">
    {entries.map(entry => {
      const line = describeFriendOnMedia(entry, myShow, now);
      return <div key={entry.friend.uid} className="flex items-center gap-3">
        <button type="button" onClick={() => openFriend(entry.friend.uid)} className="flex min-w-0 flex-1 items-center gap-3 text-left touch-manipulation" aria-label={`Voir l’activité de ${entry.friend.name}`}>
          <FriendAvatar uid={entry.friend.uid} name={entry.friend.name} size={36} ring="#18181b" />
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block text-[15px] font-bold text-white">{line.title}</span>
            {line.detail && <span className="mt-0.5 block text-[12px] text-zinc-400 truncate">{line.detail}</span>}
          </span>
        </button>
        <button type="button" onClick={() => void talkToFriend(entry.friend.name, title, mediaType)} aria-label={`${line.talk} avec ${entry.friend.name}`}
          className="h-9 shrink-0 rounded-full px-3 flex items-center gap-1.5 text-[12.5px] font-bold active:scale-95 transition-transform touch-manipulation" style={{ background: 'rgba(142,162,255,0.14)', color: '#8EA2FF' }}>
          <MessageCircle size={16} aria-hidden="true" />{entries.length > 1 ? null : line.talk}
        </button>
      </div>;
    })}
    {bars.length > 0 && <div className="flex flex-col gap-1.5" role="img" aria-label="Progression comparée">
      {myShow && mine > 0 && <CompareBar label="Toi" color="#E5A93D" labelColor="#F2C36B" ratio={mine / (totalEpisodes || bars[0].item.tot || 1)} code={lastSeenCode(myShow)} />}
      {bars.map(entry => <CompareBar key={entry.friend.uid} label={entry.friend.name} color={friendTone(entry.friend.uid)} labelColor={FRIEND_TEXT}
        ratio={(entry.item.n ?? 0) / (totalEpisodes || entry.item.tot || 1)}
        code={entry.item.s !== undefined && entry.item.e !== undefined ? episodeCode(entry.item.s, entry.item.e) : '—'} />)}
    </div>}
    {recommendRow}
  </div>;
}

/** Pastilles des amis à l'épisode où chacun s'est arrêté (liste des épisodes d'une saison). */
export function FriendEpisodeMarkers({ tmdbId, season, episode }: { tmdbId: number | string | null | undefined; season: number; episode: number }) {
  const entries = useFriendsOnMedia('tv', tmdbId).filter(entry => entry.item.st !== 'completed' && entry.item.s === season && entry.item.e === episode);
  if (!entries.length) return null;
  return <span className="inline-flex shrink-0 items-center -space-x-1.5" title={entries.map(entry => `${entry.friend.name} s’est arrêté ici`).join(', ')}>
    {entries.slice(0, 3).map(entry => <FriendAvatar key={entry.friend.uid} uid={entry.friend.uid} name={entry.friend.name} size={18} ring="#18181b" />)}
    <span className="sr-only">{entries.map(entry => entry.friend.name).join(', ')} en est là</span>
  </span>;
}

/** Amis à placer sur la barre d'une carte À voir : leur position, en épisodes vus. */
export function useFriendsOnSeries(tmdbId: number | string | null | undefined): FriendOnMedia[] {
  return useFriendsOnMedia('tv', tmdbId).filter(entry => entry.item.st === 'watching' && entry.item.s !== undefined && entry.item.e !== undefined);
}

/**
 * Avatars posés sur la barre de saison d'une carte À voir, à l'épisode où chaque ami s'est arrêté. Un ami dans une
 * saison suivante se place au bout de la barre, un ami dans une saison précédente au début.
 */
export function FriendSeasonMarkers({ tmdbId, season, total }: { tmdbId: number | string | null | undefined; season: number; total: number }) {
  const entries = useFriendsOnSeries(tmdbId);
  if (!entries.length || total <= 0) return null;
  return <>{entries.slice(0, 3).map((entry, index) => {
    const friendSeason = entry.item.s ?? 0, friendEpisode = entry.item.e ?? 0;
    const fraction = friendSeason > season ? 1 : friendSeason < season ? 0 : Math.min(1, Math.max(0, (friendEpisode - 0.5) / total));
    const where = friendSeason === season ? `épisode ${friendEpisode}` : `saison ${friendSeason}, épisode ${friendEpisode}`;
    return <span key={entry.friend.uid} className="friend-season-marker" style={{ left: `${fraction * 100}%`, zIndex: 3 - index }} title={`${entry.friend.name} : ${where}`}>
      <FriendAvatar uid={entry.friend.uid} name={entry.friend.name} size={20} ring="#101014" />
      <span className="sr-only">{entry.friend.name} en est à {where}</span>
    </span>;
  })}</>;
}
