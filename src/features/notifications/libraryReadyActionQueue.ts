/**
 * Issue #1113 (revue Codex #1111) — les actions rapides d'une notification (Désarchiver, Vu, Ce soir, ouvrir
 * la plateforme) agissent sur une série de la bibliothèque. Au démarrage à froid, le clic Android arrive souvent
 * avant que la bibliothèque de l'utilisateur soit chargée : `shows.find(...)` ne trouvait rien et l'action était
 * perdue sans retour. Ces actions attendent donc que la bibliothèque soit prête, puis sont rejouées une seule fois.
 */
export type LibraryActionPayload = { type?: string; [key: string]: unknown };

const MAX_PENDING_LIBRARY_ACTIONS = 8;

export function needsLoadedLibrary(payload: LibraryActionPayload | null | undefined): boolean {
  return typeof payload?.type === 'string' && payload.type.startsWith('QUICK_ACTION_');
}

export function createLibraryReadyActionQueue<T extends LibraryActionPayload>() {
  const pending: T[] = [];
  return {
    /** Retient l'action si la bibliothèque n'est pas encore prête ; `false` si elle peut s'exécuter tout de suite. */
    defer(payload: T, libraryReady: boolean): boolean {
      if (libraryReady || !needsLoadedLibrary(payload)) return false;
      if (pending.length < MAX_PENDING_LIBRARY_ACTIONS) pending.push(payload);
      return true;
    },
    /** Rend les actions retenues une seule fois, dans leur ordre d'arrivée. */
    drain(): T[] {
      return pending.splice(0);
    },
    pendingCount(): number {
      return pending.length;
    },
  };
}
