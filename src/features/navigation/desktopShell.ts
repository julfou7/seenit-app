import { useEffect, useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';

/**
 * #467 — Shell desktop de la PWA : à partir de cette largeur, la PWA Web utilise une barre latérale et
 * toute la largeur de la fenêtre. L'APK Android garde toujours le shell mobile, même sur grand écran.
 */
export const DESKTOP_SHELL_MIN_WIDTH = 1024;
export const DESKTOP_SHELL_QUERY = `(min-width: ${DESKTOP_SHELL_MIN_WIDTH}px)`;

export type ShellMode = 'desktop' | 'mobile';

/** Ordre de la barre latérale (#467) : À voir → Explorer → Téléchargements (si activés) → Moi. */
export function desktopNavigationTabIds(downloadsEnabled: boolean): Array<'watchlist' | 'discover' | 'downloads' | 'profile'> {
  return downloadsEnabled ? ['watchlist', 'discover', 'downloads', 'profile'] : ['watchlist', 'discover', 'profile'];
}

export function resolveShellMode({ native, wide }: { native: boolean; wide: boolean }): ShellMode {
  return !native && wide ? 'desktop' : 'mobile';
}

function readWide(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(DESKTOP_SHELL_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(DESKTOP_SHELL_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function readShellMode(): ShellMode {
  return resolveShellMode({ native: Capacitor.isNativePlatform(), wide: readWide() });
}

/** Mode du shell courant ; suit le redimensionnement de la fenêtre. */
export function useShellMode(): ShellMode {
  return useSyncExternalStore(subscribe, readShellMode, () => 'mobile');
}

/**
 * Publie le mode sur `<html data-shell>` : les feuilles de style adaptent les couches fixes (fiche média,
 * Réglages, feuilles, toasts) sans dupliquer les écrans. À appeler une seule fois, par le shell de l'appli.
 */
export function usePublishedShellMode(): ShellMode {
  const mode = useShellMode();
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.shell = mode;
    return () => { delete root.dataset.shell; };
  }, [mode]);
  return mode;
}
