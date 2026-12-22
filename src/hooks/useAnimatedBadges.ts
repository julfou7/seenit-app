import { useCallback, useSyncExternalStore } from 'react';
import { auth } from '../lib/firebase';
import { readUserScopedJson, subscribeUserScopedStorageField, writeUserScopedJson } from '../lib/userIsolation';

/** Bascule booléenne propre au compte connecté, lue et écrite dans le stockage local du compte. */
function useUserScopedFlag(field: string, fallback: boolean) {
  const uid = auth.currentUser?.uid;
  const subscribe = useCallback((listener: () => void) => subscribeUserScopedStorageField(uid, field, listener), [uid, field]);
  const snapshot = useCallback(() => readUserScopedJson(uid, field, fallback), [uid, field, fallback]);
  const enabled = useSyncExternalStore(subscribe, snapshot, () => fallback);
  const setEnabled = (value: boolean) => {
    if (uid && auth.currentUser?.uid === uid) writeUserScopedJson(uid, field, value);
  };
  return [enabled, setEnabled] as const;
}

export function useAnimatedBadges() {
  return useUserScopedFlag('home_animated_badges', true);
}

/** Section « Pas vu depuis un moment » d'À voir : affichée par défaut, masquable dans les Réglages. */
export function useStaleSeriesSection() {
  return useUserScopedFlag('home_stale_series_visible', true);
}

/** Bouton Actualités d'À voir : affiché par défaut ; un appui long le masque, les Réglages le remettent. */
export function useNewsButtonVisible() {
  return useUserScopedFlag('home_news_visible', true);
}
