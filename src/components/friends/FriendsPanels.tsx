import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import './friends.css';
import { Copy, Eye, Share2, UserPlus, Users, X } from 'lucide-react';
import type { Show } from '../../types';
import { useFriendsStore } from '../../features/friends/friendsStore';
import { formatFriendCode, normalizeFriendCode, type FriendCardItem, type FriendSummary } from '../../features/friends/friendsCore';
import { episodeCode, formatFriendAgo, formatFriendRating, mySeenRegularCount } from '../../features/friends/friendPresentation';
import { useShowsStore } from '../../store/showsStore';
import { useToastStore } from '../../store/toastStore';
import { closeTopDialog } from '../../features/navigation/dialogStack';
import { DialogLayer } from '../ui/DialogLayer';
import { SettingsConfirm, SettingsGroup, SettingsRow } from '../settings/SettingsUi';
import { FriendAvatar, FRIEND_TEXT, isFriendRecentlyActive } from './FriendBits';

const POSTER = (path?: string | null) => (path ? `https://image.tmdb.org/t/p/w185${path}` : null);

function currentlyWatching(friend: FriendSummary): FriendCardItem | null {
  return friend.card?.items.find(item => item.st === 'watching' && item.s !== undefined) ?? null;
}

/** Sans carte : partage coupé, ou rien encore publié (ami tout juste ajouté) — ce n'est pas la même chose (retour v1.4.362). */
export function friendNoCardText(friend: Pick<FriendSummary, 'name' | 'sharingOff'>): { short: string; long: string } {
  return friend.sharingOff
    ? { short: 'Ne partage pas son activité', long: `${friend.name} ne partage pas son activité pour le moment.` }
    : { short: 'Activité pas encore reçue', long: `L’activité de ${friend.name} arrivera dès sa prochaine ouverture de SeenIt.` };
}

export function friendSubtitle(friend: FriendSummary, now: number): string {
  if (!friend.card) return friendNoCardText(friend).short;
  const ago = formatFriendAgo(friend.card.updatedAt, now);
  const current = currentlyWatching(friend);
  return [ago ? `Actif ${ago}` : null, current ? `${current.t} ${episodeCode(current.s!, current.e!)}` : null].filter(Boolean).join(' · ') || 'Pas encore d’activité';
}

function PendingRow({ uid, name, sub, primary, secondary }: { uid: string; name: string; sub: string; primary?: { label: string; run: () => Promise<boolean> }; secondary: { label: string; run: () => Promise<boolean> } }) {
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    const ok = await action();
    setBusy(false);
    if (!ok) useToastStore.getState().showToast('Action impossible pour le moment', 'error');
  };
  return <div className="reg-row" aria-busy={busy || undefined}>
    <span className="reg-row-icon friend-row-avatar" aria-hidden="true"><FriendAvatar uid={uid} name={name} size={34} ring="#18181b" /></span>
    <span className="reg-row-text"><span className="reg-row-label">{name}</span><span className="reg-row-sub">{sub}</span></span>
    {primary && <button type="button" disabled={busy} onClick={() => void run(primary.run)} className="h-9 shrink-0 rounded-full bg-[#E5A93D] px-3 text-[13px] font-extrabold text-black disabled:opacity-60">{primary.label}</button>}
    <button type="button" disabled={busy} onClick={() => void run(secondary.run)} className="h-9 shrink-0 rounded-full bg-zinc-800 px-3 text-[13px] font-bold text-zinc-200 disabled:opacity-60">{secondary.label}</button>
  </div>;
}

/** Ajouter un ami : son code envoie une demande ; le sien se partage ou se copie. */
export function FriendCodePanel() {
  const overview = useFriendsStore(state => state.overview);
  const sendRequest = useFriendsStore(state => state.sendRequest);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const code = overview?.code ? formatFriendCode(overview.code) : null;
  const shareCode = async () => {
    if (!code) return;
    const text = `Ajoute-moi sur SeenIt pour voir ce qu’on regarde : mon code ami est ${code} (Réglages > Amis).`;
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ text }); return; } catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return; }
    }
    await copyCode();
  };
  const copyCode = async () => {
    if (!code) return;
    try { await navigator.clipboard.writeText(code); useToastStore.getState().showToast('Code ami copié', 'info'); } catch { useToastStore.getState().showToast(`Ton code ami : ${code}`, 'info'); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!normalizeFriendCode(value)) { setMessage({ ok: false, text: 'Un code ami a 8 caractères, comme ABCD-2345.' }); return; }
    setBusy(true);
    const result = await sendRequest(value);
    setBusy(false);
    setMessage({ ok: result.ok, text: result.message });
    if (result.ok) setValue('');
  };
  return <div className="flex flex-col gap-3">
    <div className="rounded-[20px] bg-[rgba(24,24,27,0.7)] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)] p-4 flex flex-col items-center gap-2 text-center">
      <p className="text-[12px] font-bold uppercase tracking-[0.12em] text-zinc-500">Ton code ami</p>
      <p className="text-[28px] font-extrabold tracking-[0.16em] text-[#F2C36B] tabular-nums" data-friend-code>{code ?? '····-····'}</p>
      <p className="text-[12.5px] text-zinc-400">Ton ami l’entre dans SeenIt : il t’envoie une demande, tu l’acceptes.</p>
      <div className="flex w-full gap-2 pt-1">
        <button type="button" className="reg-primary flex-1 inline-flex items-center justify-center gap-1.5" disabled={!code} onClick={() => void shareCode()}><Share2 size={16} aria-hidden="true" />Envoyer mon code</button>
        <button type="button" className="reg-secondary px-4 inline-flex items-center justify-center gap-1.5" disabled={!code} onClick={() => void copyCode()} aria-label="Copier mon code ami"><Copy size={16} aria-hidden="true" />Copier</button>
      </div>
    </div>
    <form className="flex gap-2" onSubmit={event => void submit(event)}>
      <label htmlFor="friend-code-input" className="sr-only">Code ami de ton ami</label>
      <input id="friend-code-input" value={value} onChange={event => { setValue(event.target.value.toUpperCase()); setMessage(null); }} placeholder="Code de ton ami" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={12} inputMode="text"
        className="min-w-0 flex-1 h-12 rounded-[14px] bg-[#0B0B0D] px-3 text-[16px] font-bold tracking-[0.1em] text-zinc-100 shadow-[inset_0_0_0_1px_#3f3f46] placeholder:font-semibold placeholder:tracking-normal placeholder:text-zinc-600 focus:outline-none focus:shadow-[inset_0_0_0_1.5px_#E5A93D]" />
      <button type="submit" disabled={busy || !value.trim()} className="reg-primary px-4">Envoyer</button>
    </form>
    {message && <p role="status" className={message.ok ? 'text-[13px] text-emerald-300' : 'text-[13px] text-rose-300'}>{message.text}</p>}
  </div>;
}

/** Demandes reçues, demandes envoyées et liste d'amis. */
export function FriendsManager({ onOpenFriend }: { onOpenFriend: (uid: string) => void }) {
  const overview = useFriendsStore(state => state.overview);
  const status = useFriendsStore(state => state.status);
  const error = useFriendsStore(state => state.error);
  const accept = useFriendsStore(state => state.accept);
  const remove = useFriendsStore(state => state.remove);
  const [adding, setAdding] = useState(false);
  const now = Date.now();
  if (!overview) return <p className="reg-intro" role="status">{status === 'error' ? (error || 'Amis indisponibles pour le moment.') : 'Chargement de tes amis…'}</p>;
  const pending = overview.incoming.length + overview.outgoing.length;
  return <>
    {pending > 0 && <SettingsGroup title="Demandes">
      {overview.incoming.map(request => <PendingRow key={request.uid} uid={request.uid} name={request.name} sub="Veut être ton ami"
        primary={{ label: 'Accepter', run: () => accept(request.uid) }} secondary={{ label: 'Refuser', run: () => remove(request.uid) }} />)}
      {overview.outgoing.map(request => <PendingRow key={request.uid} uid={request.uid} name={request.name} sub="Demande envoyée, en attente"
        secondary={{ label: 'Annuler', run: () => remove(request.uid) }} />)}
    </SettingsGroup>}
    <SettingsGroup title={overview.friends.length ? `Mes amis · ${overview.friends.length}` : 'Mes amis'}>
      {overview.friends.map(friend => <button key={friend.uid} type="button" className="reg-row" onClick={() => onOpenFriend(friend.uid)}>
        <span className="reg-row-icon friend-row-avatar" aria-hidden="true"><FriendAvatar uid={friend.uid} name={friend.name} size={34} ring="#18181b" dot={isFriendRecentlyActive(friend.card?.updatedAt, now)} /></span>
        <span className="reg-row-text"><span className="reg-row-label">{friend.name}</span><span className="reg-row-sub">{friendSubtitle(friend, now)}</span></span>
      </button>)}
      <SettingsRow icon={UserPlus} label="Ajouter un ami" sub={overview.friends.length ? 'Avec son code, ou en lui envoyant le tien' : 'Aucun ami pour l’instant : envoie ton code'} expanded={adding} chevron={false} onClick={() => setAdding(value => !value)} />
    </SettingsGroup>
    {(adding || (overview.friends.length === 0 && pending === 0)) && <FriendCodePanel />}
  </>;
}

/** Page Réglages > Amis. */
export function FriendsSettingsPage() {
  const enabled = useFriendsStore(state => state.enabled);
  const setEnabled = useFriendsStore(state => state.setEnabled);
  const sharing = useFriendsStore(state => state.overview?.sharing ?? true);
  const setSharing = useFriendsStore(state => state.setSharing);
  const [sharingBusy, setSharingBusy] = useState(false);
  const toggleSharing = async () => {
    setSharingBusy(true);
    const ok = await setSharing(!sharing);
    setSharingBusy(false);
    if (!ok) useToastStore.getState().showToast('Partage non modifié : pas de connexion. Réessaie.', 'error');
  };
  const openFriend = useFriendsStore(state => state.openFriend);
  useEffect(() => { if (enabled) void useFriendsStore.getState().refresh({ force: Date.now() - useFriendsStore.getState().loadedAt > 60_000 }); }, [enabled]);
  return <>
    <p className="reg-intro">Vois où en sont tes amis sur À voir et les fiches séries et films, et parlez-en sans vous spoiler.</p>
    <SettingsGroup>
      <SettingsRow icon={Users} label="Activer les amis" sub={enabled ? 'Pastilles sur À voir et les fiches' : 'Rien n’est affiché ni chargé'} toggle={enabled} onClick={() => setEnabled(!enabled)} />
    </SettingsGroup>
    {enabled && <>
      <FriendsManager onOpenFriend={openFriend} />
      <SettingsGroup title="Ce que mes amis voient" foot="Séries et films suivis, où tu en es, tes notes. Jamais tes téléchargements, Plex ni tes appareils.">
        <SettingsRow icon={Eye} label="Partager mon activité" sub={sharing ? 'Tes amis voient où tu en es' : 'Tes amis ne voient rien'} toggle={sharing} busy={sharingBusy} disabled={sharingBusy} onClick={() => void toggleSharing()} />
      </SettingsGroup>
    </>}
  </>;
}

export function friendsSettingsSummary(enabled: boolean, friends: readonly FriendSummary[] | undefined, incoming: number): string {
  if (!enabled) return 'Désactivé';
  if (incoming > 0) return `${incoming} demande${incoming > 1 ? 's' : ''} d’ami`;
  if (!friends?.length) return 'Voir ce que regardent tes amis';
  const names = friends.slice(0, 3).map(friend => friend.name).join(', ');
  return friends.length > 3 ? `${names} et ${friends.length - 3} autre${friends.length > 4 ? 's' : ''}` : names;
}

function Poster({ item, onOpen, badge, sub }: { item: FriendCardItem; onOpen: () => void; badge?: string; sub: string }) {
  const url = POSTER(item.p);
  return <button type="button" onClick={onOpen} className="w-[104px] shrink-0 text-left touch-manipulation">
    <span className="relative block h-[150px] overflow-hidden rounded-[14px] bg-zinc-800 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]">
      {url ? <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" /> : <span className="flex h-full items-center justify-center p-2 text-center text-[12px] text-zinc-500">{item.t}</span>}
      {badge && <span className="absolute left-1.5 top-1.5 flex h-5 items-center rounded-md px-1.5 text-[10px] font-extrabold" style={{ background: 'rgba(9,9,11,0.8)', color: FRIEND_TEXT }}>{badge}</span>}
    </span>
    <span className="seenit-media-title mt-1.5 block truncate text-[13px] font-bold">{item.t}</span>
    <span className="block truncate text-[11.5px] text-zinc-400">{sub}</span>
  </button>;
}

function relationToMe(item: FriendCardItem, mine: Show | undefined): string {
  if (!mine) return 'Pas dans ta liste';
  if (item.k.startsWith('movie:')) return mine.status === 'completed' ? 'Tu l’as vu' : 'Dans ta liste À voir';
  if (mine.status === 'dropped') return 'Tu l’as abandonnée';
  if (mine.status === 'completed') return 'Tu l’as finie';
  const gap = item.n !== undefined ? mySeenRegularCount(mine) - item.n : 0;
  if (gap > 0) return `Toi : ${gap} ép. devant`;
  if (gap < 0) return `Toi : ${-gap} ép. derrière`;
  return 'Pareil que toi';
}

function activityLabel(item: FriendCardItem): string {
  const movie = item.k.startsWith('movie:');
  if (item.st === 'completed') return movie ? 'Film vu' : 'A fini la série';
  if (item.st === 'plan_to_watch') return 'Ajouté à sa liste';
  if (item.st === 'dropped') return 'Abandonné';
  return item.s !== undefined ? `Vu ${episodeCode(item.s, item.e!)}` : 'Commencée';
}

const RECENT_WINDOW_MS = 14 * 24 * 3_600_000;

/** Feuille d'un ami : ce qu'il regarde, son activité récente, ce qu'il a adoré et pas toi. */
function FriendProfile({ friend, onOpenMedia }: { friend: FriendSummary; onOpenMedia: (tmdbId: number, mediaType: 'tv' | 'movie') => void }) {
  const shows = useShowsStore(state => state.shows);
  const remove = useFriendsStore(state => state.remove);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const now = Date.now();
  const mineByKey = useMemo(() => new Map(shows.map(show => [`${show.mediaType}:${show.tmdbId}`, show])), [shows]);
  const items = friend.card?.items ?? [];
  const watching = items.filter(item => item.st === 'watching' && item.s !== undefined).slice(0, 10);
  const recent = items.filter(item => now - item.at < RECENT_WINDOW_MS && !watching.slice(0, 3).includes(item)).slice(0, 6);
  const loved = items.filter(item => (item.r ?? 0) >= 8 && !mineByKey.has(item.k)).sort((a, b) => (b.r ?? 0) - (a.r ?? 0)).slice(0, 6);
  const common = items.filter(item => mineByKey.has(item.k));
  const commonSeries = common.filter(item => item.k.startsWith('tv:')).length, commonMovies = common.length - commonSeries;
  const open = (item: FriendCardItem) => {
    const [type, id] = item.k.split(':');
    // Les deux feuilles se ferment (leur entrée Retour est nettoyée au démontage) avant d'ouvrir la fiche.
    useFriendsStore.getState().openFriend(null);
    useFriendsStore.getState().setListOpen(false);
    onOpenMedia(Number(id), type === 'movie' ? 'movie' : 'tv');
  };
  const ago = friend.card ? formatFriendAgo(friend.card.updatedAt, now) : null;
  return <div className="flex flex-col gap-5">
    <div className="flex items-center gap-3.5">
      <FriendAvatar uid={friend.uid} name={friend.name} size={56} ring="#111114" dot={isFriendRecentlyActive(friend.card?.updatedAt, now)} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="text-[22px] font-extrabold text-white">{friend.name}</p>
        <p className="mt-0.5 text-[12.5px] text-zinc-400">{[ago ? `Actif ${ago}` : null, common.length ? `${commonSeries} série${commonSeries > 1 ? 's' : ''} et ${commonMovies} film${commonMovies > 1 ? 's' : ''} en commun` : null].filter(Boolean).join(' · ') || friendNoCardText(friend).short}</p>
      </div>
    </div>
    {!friend.card && <p className="text-[14px] text-zinc-400">{friendNoCardText(friend).long}</p>}
    {watching.length > 0 && <section className="flex flex-col gap-2.5" aria-label="En ce moment">
      <h3 className="text-[18px] font-bold text-white">En ce moment</h3>
      <div className="-mx-5 flex gap-3 overflow-x-auto px-5 pb-1">
        {watching.map(item => <Poster key={item.k} item={item} badge={episodeCode(item.s!, item.e!)} sub={relationToMe(item, mineByKey.get(item.k))} onOpen={() => open(item)} />)}
      </div>
    </section>}
    {recent.length > 0 && <section className="flex flex-col gap-1" aria-label="Récemment">
      <div className="flex items-baseline justify-between"><h3 className="text-[18px] font-bold text-white">Récemment</h3><span className="text-[12px] text-zinc-500">14 derniers jours</span></div>
      {recent.map(item => <button key={item.k} type="button" onClick={() => open(item)} className="flex items-center gap-3 border-t border-white/5 py-2.5 text-left first-of-type:border-t-0">
        {POSTER(item.p) ? <img src={POSTER(item.p)!} alt="" loading="lazy" className="h-[58px] w-10 rounded-lg object-cover" /> : <span className="h-[58px] w-10 rounded-lg bg-zinc-800" />}
        <span className="min-w-0 flex-1 leading-tight">
          <span className="seenit-media-title block truncate text-[14px] font-bold">{item.t}</span>
          <span className="mt-0.5 block truncate text-[12px] text-zinc-400">{activityLabel(item)} · {formatFriendAgo(item.at, now)}</span>
          <span className="mt-0.5 block truncate text-[11.5px] text-zinc-500">{relationToMe(item, mineByKey.get(item.k))}</span>
        </span>
        {item.r && <span className="text-[13px] font-extrabold text-[#F2C36B]">★ {formatFriendRating(item.r)}</span>}
      </button>)}
    </section>}
    {loved.length > 0 && <section className="flex flex-col gap-2" aria-label={`${friend.name} a adoré, pas encore toi`}>
      <h3 className="text-[18px] font-bold text-white">{friend.name} a adoré, pas encore toi</h3>
      <div className="flex flex-wrap gap-2">{loved.map(item => <button key={item.k} type="button" onClick={() => open(item)} className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#18181b] px-2.5 text-[12.5px] font-bold text-zinc-200 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]">{item.t} <span className="text-[#F2C36B]">★ {formatFriendRating(item.r!)}</span></button>)}</div>
    </section>}
    <button type="button" onClick={() => setConfirmRemove(true)} className="self-start text-[13px] font-bold text-zinc-500 underline-offset-2 hover:underline">Retirer {friend.name} de mes amis</button>
    {confirmRemove && <SettingsConfirm title={`Retirer ${friend.name} ?`} body="Vous ne verrez plus l’activité l’un de l’autre. Tu pourras l’ajouter à nouveau avec son code." confirmLabel="Retirer"
      onCancel={() => setConfirmRemove(false)} onConfirm={() => { setConfirmRemove(false); void remove(friend.uid).then(ok => {
        // Un échec garde la fiche ouverte et le dit, pour qu'on puisse réessayer (revue #1128).
        // Seule la fiche de cet ami se ferme : fermer le sommet pourrait viser les Réglages ou la liste (revue #1128).
        if (ok) { if (useFriendsStore.getState().openFriendUid === friend.uid) useFriendsStore.getState().openFriend(null); }
        else useToastStore.getState().showToast(`Impossible de retirer ${friend.name} pour le moment. Réessaie.`, 'error');
      }); }} />}
  </div>;
}

function Sheet({ label, onClose, covered = false, children }: { label: string; onClose: () => void; covered?: boolean; children: ReactNode }) {
  // Montée à la racine mais ouverte aussi depuis les Réglages ou une fiche : toujours au-dessus (revue #1128).
  // Couverte par la fiche d'un ami, la liste reste montée (Retour y ramène) mais n'est plus dessinée : deux feuilles
  // empilées se voyaient l'une derrière l'autre (retour v1.4.362).
  return <DialogLayer label={label} onDismiss={onClose} aboveOpenDialogs data-sheet-layer="" className={`fixed inset-0 z-[70] flex items-end justify-center bg-black/60${covered ? ' invisible' : ''}`} onClick={() => closeTopDialog()}>
    <section className="relative flex max-h-[88dvh] w-full max-w-md flex-col rounded-t-[26px] bg-[#111114] shadow-[0_-1px_0_rgba(255,255,255,0.08)]" onClick={event => event.stopPropagation()}>
      <div data-sheet-grabber="" className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-zinc-700" aria-hidden="true" />
      <button type="button" onClick={() => closeTopDialog()} aria-label="Fermer" className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-full text-zinc-400"><X size={20} /></button>
      <div className="reg-root overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4 !bg-transparent">{children}</div>
    </section>
  </DialogLayer>;
}

/** Feuilles « Mes amis » et fiche d'un ami, montées une fois au niveau de l'appli. */
export function FriendsLayer({ onOpenMedia }: { onOpenMedia: (tmdbId: number, mediaType: 'tv' | 'movie') => void }) {
  const enabled = useFriendsStore(state => state.enabled);
  const listOpen = useFriendsStore(state => state.listOpen);
  const openFriendUid = useFriendsStore(state => state.openFriendUid);
  const friend = useFriendsStore(state => state.overview?.friends.find(entry => entry.uid === state.openFriendUid) ?? null);
  const { setListOpen, openFriend } = useFriendsStore.getState();
  if (!enabled) return null;
  return <>
    {listOpen && <Sheet label="Mes amis" onClose={() => setListOpen(false)} covered={Boolean(openFriendUid && friend)}>
      <div className="reg-page !p-0 !gap-4"><h2 className="text-[22px] font-extrabold text-white">Amis</h2><FriendsManager onOpenFriend={uid => openFriend(uid)} /></div>
    </Sheet>}
    {openFriendUid && friend && <Sheet label={`Activité de ${friend.name}`} onClose={() => openFriend(null)}>
      <FriendProfile friend={friend} onOpenMedia={onOpenMedia} />
    </Sheet>}
  </>;
}

/** Bouton discret de l'en-tête À voir : n'apparaît qu'avec au moins un ami ou une demande reçue. */
export function FriendsHeaderButton() {
  const enabled = useFriendsStore(state => state.enabled);
  const friends = useFriendsStore(state => state.overview?.friends);
  const incoming = useFriendsStore(state => state.overview?.incoming.length ?? 0);
  const setListOpen = useFriendsStore(state => state.setListOpen);
  if (!enabled || (!friends?.length && !incoming)) return null;
  const now = Date.now();
  const shown = (friends ?? []).slice(0, 2);
  const active = (friends ?? []).some(friend => isFriendRecentlyActive(friend.card?.updatedAt, now));
  return <button type="button" onClick={() => setListOpen(true)} data-friends-button=""
    aria-label={incoming ? `Amis, ${incoming} demande${incoming > 1 ? 's' : ''} reçue${incoming > 1 ? 's' : ''}` : 'Amis'}
    className="relative flex h-10 min-w-10 items-center justify-center rounded-full px-1.5 touch-manipulation" style={{ background: 'rgba(142,162,255,0.14)' }}>
    <span className="flex -space-x-2">{shown.length ? shown.map((friend, index) => <FriendAvatar key={friend.uid} uid={friend.uid} name={friend.name} size={28} ring="#14151f" dot={index === 0 && active} />) : <Users size={19} className="text-[#8EA2FF]" aria-hidden="true" />}</span>
    {incoming > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#E5A93D] px-1 text-[11px] font-extrabold text-black">{incoming}</span>}
  </button>;
}
