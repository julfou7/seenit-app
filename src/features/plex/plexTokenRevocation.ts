import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { PLEX_CREDENTIALS_CLEARED_EVENT } from './plexStorage';
import { plexTokenFingerprint } from './plexTokenFingerprint';

/** Levée quand Plex est déconnecté (ici ou sur un autre appareil) pendant une synchro déjà lancée (#1145). */
export class PlexTokenRevokedError extends Error {
  constructor() {
    super('Plex déconnecté pendant la synchronisation');
    this.name = 'PlexTokenRevokedError';
  }
}

/**
 * Le jeton cloud a disparu ou a changé : une synchro lancée avec `token` n'est plus autorisée.
 * SEENIT-SECURITY-007 (#1164) : le jeton scellé se compare par son empreinte `authTokenId` ; un document
 * hérité encore en clair se compare directement jusqu'à sa migration.
 */
export function isPlexTokenRevoked(cloudState: { authToken?: unknown; authTokenId?: unknown } | undefined, token: string): boolean {
  const cloudToken = typeof cloudState?.authToken === 'string' ? cloudState.authToken.trim() : '';
  if (!cloudToken) return true;
  const cloudTokenId = typeof cloudState?.authTokenId === 'string' ? cloudState.authTokenId : '';
  if (cloudTokenId) return cloudTokenId !== plexTokenFingerprint(token);
  return cloudToken !== token;
}

export interface PlexTokenRevocationWatch {
  readonly revoked: boolean;
  /** Rejetée avec `PlexTokenRevokedError` à la révocation : à mettre en course avec une attente longue. */
  readonly whenRevoked: Promise<never>;
  /** Lève `PlexTokenRevokedError` si le jeton a été révoqué depuis le début de la synchro. */
  assertActive(): void;
  stop(): void;
}

/**
 * SEENIT-PLEX-004 (#1145) : pendant une synchro, `settings/plex` reste écouté. Si le jeton cloud disparaît
 * (« Déconnecter Plex » sur un autre appareil) ou si le jeton local est effacé ici, la synchro en cours
 * s'arrête au lieu de continuer à interroger Plex et à écrire ses résultats. Seuls les instantanés confirmés
 * par le serveur comptent : un cache local vide ne vaut pas déconnexion.
 */
export function watchPlexTokenRevocation(uid: string, token: string): PlexTokenRevocationWatch {
  let revoked = false;
  let stopped = false;
  let rejectRevoked: (error: PlexTokenRevokedError) => void = () => undefined;
  const whenRevoked = new Promise<never>((_resolve, reject) => { rejectRevoked = reject; });
  whenRevoked.catch(() => undefined);
  const revoke = () => {
    if (revoked || stopped) return;
    revoked = true;
    rejectRevoked(new PlexTokenRevokedError());
  };

  let unsubscribe: () => void = () => undefined;
  try {
    unsubscribe = onSnapshot(doc(db, 'users', uid, 'settings', 'plex'), snapshot => {
      if (snapshot.metadata?.fromCache) return;
      if (isPlexTokenRevoked(snapshot.exists() ? snapshot.data() : undefined, token)) revoke();
    }, () => undefined);
  } catch {
    // Sans écoute temps réel, la synchro garde les contrôles du début (lecture serveur de settings/plex).
  }

  const onCleared = (event: Event) => {
    if ((event as CustomEvent<{ uid?: string }>).detail?.uid === uid) revoke();
  };
  const target = typeof window !== 'undefined' ? window : null;
  target?.addEventListener(PLEX_CREDENTIALS_CLEARED_EVENT, onCleared);

  return {
    get revoked() { return revoked; },
    whenRevoked,
    assertActive: () => { if (revoked) throw new PlexTokenRevokedError(); },
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      target?.removeEventListener(PLEX_CREDENTIALS_CLEARED_EVENT, onCleared);
    },
  };
}

/**
 * Revue Codex PR #1157 : relit `settings/plex` dans la transaction qui écrit la bibliothèque. Une déconnexion
 * concurrente fait alors échouer le commit (conflit de lecture) au lieu de laisser passer les écritures.
 */
export async function assertPlexTokenInTransaction(
  transaction: { get: (ref: ReturnType<typeof doc>) => Promise<{ exists: () => boolean; data: () => Record<string, unknown> | undefined }> },
  uid: string,
  token: string
): Promise<void> {
  const snapshot = await transaction.get(doc(db, 'users', uid, 'settings', 'plex'));
  if (isPlexTokenRevoked(snapshot.exists() ? snapshot.data() : undefined, token)) throw new PlexTokenRevokedError();
}
