import { create } from 'zustand';
import { Show } from '../types';
import {
  buildPlexCompletionMessage,
  filterQueuedToastsByScope,
  normalizePlexItemAction,
  normalizePlexNonVuWording,
  type ToastQueueScope
} from './toastQueuePolicy';
import {
  getActiveNavigationResetPresentation,
  type NavigationTabSymbol,
} from '../features/navigation/tabPresentation';

export type ToastType = 'archive' | 'unfollow' | 'dropped' | 'success' | 'info' | 'follow' | 'error' | 'reminder' | 'favorite' | 'download';
export type ToastScope = ToastQueueScope;

export interface ToastMessageObj {
  title?: string;
  subtitle?: string;
  action: string;
  posterPath?: string | null;
  iconSymbol?: NavigationTabSymbol;
  /**
   * Retour terrain du 09/11 (`USR-2026-11-09-015`) : toucher le titre ou l'image du toast ouvre cette fiche
   * (identité TMDB exacte), quel que soit le type du toast.
   */
  media?: { tmdbId: number; mediaType: 'tv' | 'movie' } | null;
  /** #1046 : fin de saison ou final de série célébrés dans le toast « vu » lui-même. */
  celebration?: 'season' | 'series';
}

export interface ToastItem {
  id: string;
  message: string | ToastMessageObj;
  type: ToastType;
  show?: Show;
  onUndo?: (() => void | Promise<void>) | null;
  duration?: number;
  scope?: ToastScope;
  retainOnScopeClear?: boolean;
}

interface ToastState {
  currentToast: ToastItem | null;
  queue: ToastItem[];
  message: string | ToastMessageObj;
  type: ToastType;
  show?: Show;
  onUndo?: (() => void | Promise<void>) | null;
  visible: boolean;
  showToast: (
    message: string | ToastMessageObj,
    type?: ToastType,
    show?: Show | null,
    onUndo?: (() => void | Promise<void>) | null,
    duration?: number,
    scope?: ToastScope
  ) => void;
  hideToast: () => void;
  processNext: () => void;
  clearQueue: () => void;
  clearQueuedScope: (scope: ToastScope) => void;
}

let dequeueTimer: ReturnType<typeof setTimeout> | null = null;
let plexBatchStats = { watched: 0, unwatched: 0 };

function getToastSearchText(message: string | ToastMessageObj): string {
  if (typeof message === 'string') return message;
  return [message.title, message.subtitle, message.action].filter(Boolean).join(' • ');
}

function normalizeNotificationTestToastMessage(message: string | ToastMessageObj): string | ToastMessageObj {
  if (typeof message !== 'string') return message;
  if (!/(?:Test envoyé à votre téléphone|Test avec le prochain événement|Aucun événement à venir)/i.test(message)) {
    return message;
  }
  return message.replace(/^(?:\u{1F514}|\uFFFD)\s*/u, '');
}

function isPlexToastMessage(message: string | ToastMessageObj): boolean {
  return /plex/i.test(getToastSearchText(message));
}

function isPlexCompletionMessage(message: string | ToastMessageObj): boolean {
  return typeof message === 'string' && /^Synchronisation Plex terminée\b/i.test(message.trim());
}

function normalizePlexToastMessage(message: string | ToastMessageObj): string | ToastMessageObj {
  if (typeof message === 'string') return normalizePlexNonVuWording(message);
  return {
    ...message,
    ...(message.title ? { title: normalizePlexNonVuWording(message.title) } : {}),
    ...(message.subtitle ? { subtitle: normalizePlexNonVuWording(message.subtitle) } : {}),
    action: normalizePlexItemAction(message.action, message.subtitle)
  };
}

function enrichPlexCompletionMessage(message: string): string {
  return buildPlexCompletionMessage(message, plexBatchStats.watched, plexBatchStats.unwatched);
}

function buildPlexCompletionToast(message: string): ToastMessageObj {
  const enriched = enrichPlexCompletionMessage(message);
  const details = enriched
    .replace(/^Synchronisation Plex terminée\s*•\s*/i, '')
    .trim();

  return {
    title: 'PLEX • Synchronisation terminée',
    action: details || 'Synchronisation terminée'
  };
}

export const useToastStore = create<ToastState>((set, get) => ({
  currentToast: null,
  queue: [],
  message: '',
  type: 'info',
  visible: false,
  onUndo: null,

  showToast: (message, type = 'info', show, onUndo, duration = 5000, scope) => {
    let finalShow: Show | undefined = undefined;
    let finalUndo: (() => void | Promise<void>) | null = null;
    const finalDuration = typeof duration === 'number' ? duration : 5000;

    if (typeof show === 'function') {
      finalUndo = show as () => void | Promise<void>;
    } else if (typeof show === 'string') {
      if (typeof onUndo === 'function') {
        finalUndo = onUndo;
      }
    } else if (show && typeof show === 'object' && ('id' in show || 'tmdbId' in show || 'title' in show)) {
      finalShow = show as Show;
      if (typeof onUndo === 'function') {
        finalUndo = onUndo;
      }
    } else if (typeof onUndo === 'function') {
      finalUndo = onUndo;
    }

    const inferredScope: ToastScope | undefined = scope || (isPlexToastMessage(message) ? 'plex' : undefined);
    const searchText = getToastSearchText(message);
    const isCompletion = inferredScope === 'plex' && isPlexCompletionMessage(message);
    let finalMessage = inferredScope === 'plex'
      ? normalizePlexToastMessage(message)
      : normalizeNotificationTestToastMessage(message);

    const resetPresentation = type === 'info'
      ? getActiveNavigationResetPresentation()
      : null;
    if (resetPresentation) {
      finalMessage = typeof finalMessage === 'string'
        ? { action: finalMessage, iconSymbol: resetPresentation.symbol }
        : { ...finalMessage, iconSymbol: resetPresentation.symbol };
    }

    if (inferredScope === 'plex' && !isCompletion) {
      if (/(?:dé-vu|non[- ]vu)\s+sur\s+plex/i.test(searchText)) {
        plexBatchStats.unwatched += 1;
      } else if (/\bvu\s+sur\s+plex\b/i.test(searchText) && !/watchlist/i.test(searchText)) {
        plexBatchStats.watched += 1;
      }
    }

    if (isCompletion && typeof message === 'string') {
      finalMessage = buildPlexCompletionToast(message);
      plexBatchStats = { watched: 0, unwatched: 0 };
    } else if (
      inferredScope === 'plex' &&
      /Plex sera retenté|Erreur de synchronisation Plex|Synchronisation Plex incomplète/i.test(searchText)
    ) {
      plexBatchStats = { watched: 0, unwatched: 0 };
    }

    const newItem: ToastItem = {
      id: Math.random().toString(36).substring(2, 9) + Date.now().toString(36),
      message: finalMessage,
      type,
      show: finalShow,
      onUndo: finalUndo,
      duration: finalDuration,
      // Le bilan final reste identifiable comme Plex par son titre, mais sort du scope
      // purgeable afin que « Ignorer les suivants » ne puisse jamais le supprimer ni
      // continuer d'afficher le bouton quand il ne reste que le résumé final.
      scope: isCompletion ? undefined : inferredScope,
      retainOnScopeClear: false
    };

    const state = get();

    if (!state.visible && !state.currentToast) {
      if (dequeueTimer) clearTimeout(dequeueTimer);
      set({
        currentToast: newItem,
        message: newItem.message,
        type: newItem.type,
        show: newItem.show,
        onUndo: newItem.onUndo,
        visible: true
      });
    } else {
      set((prev) => ({
        queue: [...prev.queue, newItem]
      }));
    }
  },

  hideToast: () => {
    if (dequeueTimer) clearTimeout(dequeueTimer);
    set({ visible: false });
    dequeueTimer = setTimeout(() => {
      get().processNext();
    }, 320);
  },

  processNext: () => {
    const { queue } = get();
    if (queue.length > 0) {
      const nextToast = queue[0];
      const remainingQueue = queue.slice(1);

      set({
        currentToast: nextToast,
        queue: remainingQueue,
        message: nextToast.message,
        type: nextToast.type,
        show: nextToast.show,
        onUndo: nextToast.onUndo,
        visible: true
      });
    } else {
      set({
        currentToast: null,
        visible: false,
        onUndo: null,
        message: ''
      });
    }
  },

  clearQueue: () => {
    if (dequeueTimer) clearTimeout(dequeueTimer);
    plexBatchStats = { watched: 0, unwatched: 0 };
    set({ queue: [], visible: false, currentToast: null, onUndo: null });
  },

  clearQueuedScope: (scope) => {
    set((state) => ({
      queue: filterQueuedToastsByScope(state.queue, scope)
    }));
  }
}));
