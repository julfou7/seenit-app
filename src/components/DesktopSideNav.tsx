import { lazy, Suspense, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { Settings, UserPlus } from 'lucide-react';
import { useDownloadConfigStore } from '../store/downloadConfigStore';
import { isDownloadFeatureEnabled } from '../features/downloads/downloadFeatureVisibility';
import { resolveActiveTabTap, type ActiveTabTapState } from '../features/navigation/activeTabTap';
import { NAVIGATION_TABS, resolveRootNavigationTab, type RootNavigationTab } from '../features/navigation/tabPresentation';
import { useFriendsStore } from '../features/friends/friendsStore';
import { desktopNavigationTabIds } from '../features/navigation/desktopShell';
import { NavigationTabButton } from './NavigationTabButton';
import { FriendAvatar, isFriendRecentlyActive } from './friends/FriendBits';
import { friendSubtitle } from './friends/FriendsPanels';
import { auth } from '../lib/firebase';
import './desktopShell.css';
const DownloadNavBadge = lazy(() => import('./DownloadNavBadge').then(module => ({ default: module.DownloadNavBadge })));

const DESKTOP_LABELS: Partial<Record<RootNavigationTab, string>> = { downloads: 'Téléchargements' };
const MAX_SIDEBAR_FRIENDS = 4;

interface Props {
  currentTab: string;
  onTabChange: (tab: RootNavigationTab) => void;
  onActiveTabClick?: () => void;
  onActiveTabDoubleClick?: () => void;
  onLongPress: (tab: RootNavigationTab) => void;
  onOpenSettings: () => void;
}

function SidebarFriends() {
  const enabled = useFriendsStore(state => state.enabled);
  const friends = useFriendsStore(state => state.overview?.friends);
  const incoming = useFriendsStore(state => state.overview?.incoming.length ?? 0);
  if (!enabled) return null;
  const { openFriend, setListOpen } = useFriendsStore.getState();
  const now = Date.now();
  const shown = (friends ?? []).slice(0, MAX_SIDEBAR_FRIENDS);
  return <section className="desktop-nav__friends" aria-label="Amis">
    <h2 className="desktop-nav__heading">Amis{incoming > 0 && <span className="desktop-nav__count" aria-label={`${incoming} demande${incoming > 1 ? 's' : ''} reçue${incoming > 1 ? 's' : ''}`}>{incoming}</span>}</h2>
    {shown.map(friend => <button key={friend.uid} type="button" className="desktop-nav__friend" onClick={() => { void useFriendsStore.getState().refresh(); openFriend(friend.uid); }}>
      <FriendAvatar uid={friend.uid} name={friend.name} size={34} ring="#0c0c0f" dot={isFriendRecentlyActive(friend.card?.updatedAt, now)} />
      <span className="desktop-nav__friend-text"><span>{friend.name}</span><small>{friendSubtitle(friend, now)}</small></span>
    </button>)}
    <button type="button" className="desktop-nav__friend desktop-nav__friend--more" onClick={() => { void useFriendsStore.getState().refresh(); setListOpen(true); }}>
      <span className="desktop-nav__friend-icon" aria-hidden="true"><UserPlus size={17} /></span>
      <span className="desktop-nav__friend-text"><span>{shown.length ? 'Tous mes amis' : 'Ajouter un ami'}</span></span>
    </button>
  </section>;
}

/** #467 — Navigation latérale persistante de la PWA sur grand écran ; remplace la barre basse. */
export function DesktopSideNav({ currentTab, onTabChange, onActiveTabClick, onActiveTabDoubleClick, onLongPress, onOpenSettings }: Props) {
  const lastActiveTapRef = useRef<ActiveTabTapState | null>(null);
  const downloadsEnabled = useDownloadConfigStore(isDownloadFeatureEnabled);
  const [downloadLabel, setDownloadLabel] = useState('Téléchargements');
  const rootTab = resolveRootNavigationTab(currentTab);
  const tabs = desktopNavigationTabIds(downloadsEnabled)
    .map(id => NAVIGATION_TABS.find(tab => tab.id === id)!)
    .map(tab => ({ ...tab, label: DESKTOP_LABELS[tab.id] ?? tab.label }));
  const handleTabClick = (event: MouseEvent<HTMLButtonElement>, tabId: RootNavigationTab) => {
    event.preventDefault();
    const resolution = resolveActiveTabTap(rootTab || currentTab, tabId, event.detail === 0 ? null : lastActiveTapRef.current, Date.now());
    lastActiveTapRef.current = event.detail === 0 ? null : resolution.nextTap;
    if (resolution.action === 'change-tab') onTabChange(tabId);
    else if (resolution.action === 'active-double') onActiveTabDoubleClick?.();
    else onActiveTabClick?.();
  };
  const name = auth.currentUser?.displayName?.trim() || 'Mon compte';
  return <aside className="desktop-nav" data-desktop-nav="">
    <div className="desktop-nav__brand"><img src="/brand/seenit-logo-sombre.svg" alt="SeenIt" width="132" height="43" /></div>
    <nav className="desktop-nav__tabs" aria-label="Navigation principale">
      {tabs.map(tab => <NavigationTabButton key={tab.id} tab={tab} active={rootTab === tab.id}
        label={tab.id === 'downloads' && downloadLabel !== 'Télécharger' ? downloadLabel : tab.label}
        onActivate={event => handleTabClick(event, tab.id)}
        onCancelGesture={() => { lastActiveTapRef.current = null; }} onLongPress={() => onLongPress(tab.id)}>
        {tab.id === 'downloads' && <Suspense fallback={null}><DownloadNavBadge active={rootTab === 'downloads'} onLabelChange={setDownloadLabel} /></Suspense>}
      </NavigationTabButton>)}
    </nav>
    <SidebarFriends />
    <button type="button" className="desktop-nav__account" onClick={onOpenSettings} aria-current={currentTab === 'settings' ? 'page' : undefined}>
      <span className="desktop-nav__avatar" aria-hidden="true">{(name[0] || 'S').toUpperCase()}</span>
      <span className="desktop-nav__friend-text"><span>{name}</span><small>Réglages</small></span>
      <Settings size={18} aria-hidden="true" className="desktop-nav__account-gear" />
    </button>
  </aside>;
}
