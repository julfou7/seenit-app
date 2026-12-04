import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import './friends.css';
import { ChevronLeft, Copy, Eye, Share2, UserPlus, Users, X } from 'lucide-react';
import { useFriendsStore } from '../../features/friends/friendsStore';
import { formatFriendCode, normalizeFriendCode, type FriendCardItem, type FriendSummary } from '../../features/friends/friendsCore';
import { episodeCode, formatFriendAgo, FRIEND_OPEN_MEDIA_EVENT } from '../../features/friends/friendPresentation';
import { useToastStore } from '../../store/toastStore';
import { closeTopDialog } from '../../features/navigation/dialogStack';
import { DialogLayer } from '../ui/DialogLayer';
import { SettingsGroup, SettingsRow } from '../settings/SettingsUi';
import { FriendAvatar } from './FriendBits';
import { FriendPage } from './FriendPage';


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
        <span className="reg-row-icon friend-row-avatar" aria-hidden="true"><FriendAvatar uid={friend.uid} name={friend.name} size={34} ring="#18181b" /></span>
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

function Sheet({ label, onClose, covered = false, children }: { label: string; onClose: () => void; covered?: boolean; children: ReactNode }) {
  // Montée à la racine mais ouverte aussi depuis les Réglages ou une fiche : toujours au-dessus (revue #1128).
  // Couverte par la page d'un ami, la liste reste montée (Retour y ramène) mais n'est plus dessinée : deux feuilles
  // empilées se voyaient l'une derrière l'autre (retour v1.4.362). Elle ne masque alors plus la barre du bas (attribut des Réglages).
  return <DialogLayer label={label} onDismiss={onClose} aboveOpenDialogs data-sheet-layer="" data-settings-layer={covered ? '' : undefined} className={`fixed inset-0 z-[70] flex items-end justify-center bg-black/60${covered ? ' invisible' : ''}`} onClick={() => closeTopDialog()}>
    <section className="relative flex max-h-[88dvh] w-full max-w-md flex-col rounded-t-[26px] bg-[#111114] shadow-[0_-1px_0_rgba(255,255,255,0.08)]" onClick={event => event.stopPropagation()}>
      <div data-sheet-grabber="" className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-zinc-700" aria-hidden="true" />
      <button type="button" onClick={() => closeTopDialog()} aria-label="Fermer" className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-full text-zinc-400"><X size={20} /></button>
      <div className="reg-root overflow-y-auto px-5 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] !bg-transparent">{children}</div>
    </section>
  </DialogLayer>;
}

/**
 * Page d'un ami (retour du 04/12) : un écran comme un sous-écran des Réglages (même en-tête, mêmes marges), opaque sur
 * toute la hauteur, non bloquant pour garder la barre du bas ; changer d'onglet la referme, comme une fiche.
 */
function FriendPageLayer({ friend, onOpenMedia, onClose }: { friend: FriendSummary; onOpenMedia: (tmdbId: number, mediaType: 'tv' | 'movie') => void; onClose: () => void }) {
  const ago = friend.card ? formatFriendAgo(friend.card.updatedAt, Date.now()) : null;
  // Revue #1136 : un dialogue bloquant déjà ouvert (Réglages rapides du compte) passe au-dessus de z-index 1000 ;
  // la page devient alors bloquante elle aussi pour s'empiler au-dessus, sans la barre du bas dans ce seul parcours.
  const [blocking] = useState(() => typeof document !== 'undefined' && Boolean(document.querySelector('[data-dialog-layer][data-dialog-blocking="true"]:not([data-sheet-layer])')));
  return <DialogLayer label={`Activité de ${friend.name}`} onDismiss={onClose} aboveOpenDialogs blocking={blocking} data-settings-layer="" data-friend-page=""
    className="reg-root fixed inset-0 z-[158] mx-auto flex max-w-md flex-col pt-safe">
    <div className="flex-1 overflow-y-auto pb-nav custom-scrollbar">
      <div className="reg-page">
        <div className="reg-head" data-friend-page-header="">
          <button type="button" className="reg-back" aria-label="Retour" onClick={() => closeTopDialog()} data-dialog-initial-focus><ChevronLeft size={21} strokeWidth={2.4} aria-hidden="true" /></button>
          <FriendAvatar uid={friend.uid} name={friend.name} size={40} ring="#0B0B0D" />
          <div className="min-w-0 leading-tight">
            <h2 className="truncate">{friend.name}</h2>
            <p className="mt-0.5 truncate text-[12.5px] font-medium text-zinc-400">{ago ? `Dernière activité ${ago}` : friendNoCardText(friend).short}</p>
          </div>
        </div>
        <FriendPage friend={friend} onOpenMedia={onOpenMedia} onClose={onClose} />
      </div>
    </div>
  </DialogLayer>;
}

/** Feuilles « Mes amis » et page d'un ami, montées une fois au niveau de l'appli. */
export function FriendsLayer({ onOpenMedia }: { onOpenMedia: (tmdbId: number, mediaType: 'tv' | 'movie') => void }) {
  const enabled = useFriendsStore(state => state.enabled);
  const listOpen = useFriendsStore(state => state.listOpen);
  const openFriendUid = useFriendsStore(state => state.openFriendUid);
  const friend = useFriendsStore(state => state.overview?.friends.find(entry => entry.uid === state.openFriendUid) ?? null);
  const { setListOpen, openFriend } = useFriendsStore.getState();
  // Une recommandation touchée dans les notifications ouvre son titre, suivi ou non.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ tmdbId?: number; mediaType?: 'tv' | 'movie' }>).detail;
      if (detail?.tmdbId && detail.tmdbId > 0) onOpenMedia(detail.tmdbId, detail.mediaType === 'movie' ? 'movie' : 'tv');
    };
    window.addEventListener(FRIEND_OPEN_MEDIA_EVENT, handler);
    return () => window.removeEventListener(FRIEND_OPEN_MEDIA_EVENT, handler);
  }, [onOpenMedia]);
  // La barre du bas reste visible sur la page d'un ami : toucher un onglet la referme, avec la liste dessous.
  useEffect(() => {
    const close = () => { const state = useFriendsStore.getState(); if (state.openFriendUid) state.openFriend(null); if (state.listOpen) state.setListOpen(false); };
    window.addEventListener('app-close-modals', close);
    return () => window.removeEventListener('app-close-modals', close);
  }, []);
  if (!enabled) return null;
  return <>
    {listOpen && <Sheet label="Mes amis" onClose={() => setListOpen(false)} covered={Boolean(openFriendUid && friend)}>
      <div className="reg-page !p-0 !gap-4"><h2 className="text-[22px] font-extrabold text-white">Amis</h2><FriendsManager onOpenFriend={uid => openFriend(uid)} /></div>
    </Sheet>}
    {openFriendUid && friend && <FriendPageLayer friend={friend} onOpenMedia={onOpenMedia} onClose={() => openFriend(null)} />}
  </>;
}

/** Retour du 04/12 : les amis ont aussi leur entrée dans Moi, sous l'année en cours. */
export function FriendsMoiRow() {
  const enabled = useFriendsStore(state => state.enabled);
  const friends = useFriendsStore(state => state.overview?.friends);
  const incoming = useFriendsStore(state => state.overview?.incoming.length ?? 0);
  const setListOpen = useFriendsStore(state => state.setListOpen);
  if (!enabled) return null;
  const list = friends ?? [];
  const shown = list.slice(0, 2);
  const title = list.length ? `${list.length} ami${list.length > 1 ? 's' : ''}` : 'Amis';
  const sub = incoming > 0 ? `${incoming} demande${incoming > 1 ? 's' : ''} d’ami` : list.length ? friendsSettingsSummary(true, list, 0) : 'Voir ce que regardent tes amis';
  return <button type="button" className="moi-fate-row" data-moi-friends="" onClick={() => setListOpen(true)}>
    <i aria-hidden="true" style={{ background: 'rgba(142,162,255,0.14)', color: '#8EA2FF' }}>{shown.length
      ? <span className="flex -space-x-2">{shown.map(friend => <FriendAvatar key={friend.uid} uid={friend.uid} name={friend.name} size={shown.length > 1 ? 24 : 30} ring="#151518" />)}</span>
      : <Users size={20} />}</i>
    <span><strong>{title}</strong><small>{sub}</small></span>
    {incoming > 0 && <span className="flex h-[20px] min-w-[20px] flex-none items-center justify-center rounded-full bg-[#E5A93D] px-1 text-[11px] font-extrabold text-black">{incoming}</span>}
    <svg className="moi-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
  </button>;
}

/** Bouton discret de l'en-tête À voir : n'apparaît qu'avec au moins un ami ou une demande reçue. */
export function FriendsHeaderButton() {
  const enabled = useFriendsStore(state => state.enabled);
  const friends = useFriendsStore(state => state.overview?.friends);
  const incoming = useFriendsStore(state => state.overview?.incoming.length ?? 0);
  const setListOpen = useFriendsStore(state => state.setListOpen);
  if (!enabled || (!friends?.length && !incoming)) return null;
  const shown = (friends ?? []).slice(0, 2);
  return <button type="button" onClick={() => setListOpen(true)} data-friends-button=""
    aria-label={incoming ? `Amis, ${incoming} demande${incoming > 1 ? 's' : ''} reçue${incoming > 1 ? 's' : ''}` : 'Amis'}
    className="relative flex h-10 min-w-10 items-center justify-center rounded-full px-1.5 touch-manipulation" style={{ background: 'rgba(142,162,255,0.14)' }}>
    <span className="flex -space-x-2">{shown.length ? shown.map(friend => <FriendAvatar key={friend.uid} uid={friend.uid} name={friend.name} size={28} ring="#14151f" />) : <Users size={19} className="text-[#8EA2FF]" aria-hidden="true" />}</span>
    {incoming > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#E5A93D] px-1 text-[11px] font-extrabold text-black">{incoming}</span>}
  </button>;
}
