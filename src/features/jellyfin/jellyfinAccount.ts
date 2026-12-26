import { deleteDoc, doc, getDocFromServer, onSnapshot, runTransaction, type DocumentData, type Transaction } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { authenticatedFetch } from '../../lib/apiAuth';
import { signOutOfJellyfin, type JellyfinServer, type JellyfinSession } from './jellyfinApi';
import { writeJellyfinHint } from './jellyfinAutoSync';

/**
 * SEENIT-SECURITY-008 : le compte Jellyfin vit dans `users/{uid}/settings/jellyfin`. Son jeton est scellé par le
 * backend, seul à l'écrire, et n'est jamais gardé sur l'appareil : chaque synchro le demande puis l'oublie.
 */
const ENDPOINT = '/api/settings/jellyfin/token';

export interface JellyfinAccount {
  serverUrl: string;
  serverName: string;
  serverId: string;
  userId: string;
  username: string;
  /** Change à chaque connexion : une synchro lancée avec un ancien jeton n'écrit plus rien. */
  accessTokenId: string;
  lastSyncTimestamp: number | null;
  playCursor: number | null;
  recentPlays: string[];
  /** Les lectures déjà traitées avant la 1.4.402 ont été relues pour y trouver les revisionnages (#1234). */
  rewatchesRead: boolean;
}

export class JellyfinDisconnectedError extends Error {
  constructor() {
    super('Jellyfin a été déconnecté pendant la synchronisation');
    this.name = 'JellyfinDisconnectedError';
  }
}

const accountRef = (uid: string) => doc(db, 'users', uid, 'settings', 'jellyfin');
const asText = (value: unknown): string => typeof value === 'string' ? value : '';
const asTime = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

export function readJellyfinAccount(data: DocumentData | undefined): JellyfinAccount | null {
  if (!asText(data?.accessToken) || !asText(data?.accessTokenId) || !asText(data?.serverUrl) || !asText(data?.userId)) return null;
  return {
    serverUrl: asText(data?.serverUrl), serverName: asText(data?.serverName) || 'Jellyfin', serverId: asText(data?.serverId),
    userId: asText(data?.userId), username: asText(data?.username), accessTokenId: asText(data?.accessTokenId),
    lastSyncTimestamp: asTime(data?.lastSyncTimestamp), playCursor: asTime(data?.playCursor),
    recentPlays: Array.isArray(data?.recentPlays) ? data.recentPlays.filter((key: unknown): key is string => typeof key === 'string') : [],
    rewatchesRead: data?.rewatchesRead === true,
  };
}

function rememberAccount(uid: string, account: JellyfinAccount | null): void {
  writeJellyfinHint(uid, { connected: Boolean(account), checkedAt: Date.now(), lastSync: account?.lastSyncTimestamp ?? null });
}

export async function loadJellyfinAccount(uid: string): Promise<JellyfinAccount | null> {
  const snapshot = await getDocFromServer(accountRef(uid));
  const account = readJellyfinAccount(snapshot.exists() ? snapshot.data() : undefined);
  rememberAccount(uid, account);
  return account;
}

const ACCOUNT_ANSWER_MS = 10_000;

/**
 * `onUnavailable` : écoute refusée, ou aucune réponse sûre à temps. L'écoute reste alors ouverte : une réponse tardive
 * passe quand même par `onChange`.
 */
export function watchJellyfinAccount(uid: string, onChange: (account: JellyfinAccount | null) => void, onUnavailable: () => void, timeoutMs = ACCOUNT_ANSWER_MS): () => void {
  const timer = setTimeout(onUnavailable, timeoutMs);
  // Sans les métadonnées, Firestore rend une absence déjà en cache puis se tait quand le serveur la confirme.
  const unsubscribe = onSnapshot(accountRef(uid), { includeMetadataChanges: true }, snapshot => {
    const account = readJellyfinAccount(snapshot.exists() ? snapshot.data() : undefined);
    // Un cache local vide ne vaut pas déconnexion.
    if (!account && snapshot.metadata.fromCache) return;
    clearTimeout(timer);
    rememberAccount(uid, account);
    onChange(account);
  }, () => { clearTimeout(timer); onUnavailable(); });
  return () => { clearTimeout(timer); unsubscribe(); };
}

export async function saveJellyfinAccount(uid: string, server: JellyfinServer, session: { accessToken: string; userId: string; username: string }): Promise<void> {
  const response = await authenticatedFetch(ENDPOINT, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessToken: session.accessToken, userId: session.userId, username: session.username, serverUrl: server.url, serverName: server.name, serverId: server.id }),
  }, uid);
  if (!response.ok) throw new Error('Enregistrement chiffré du compte Jellyfin impossible.');
}

export async function openJellyfinSession(uid: string, account: JellyfinAccount): Promise<JellyfinSession> {
  const response = await authenticatedFetch(ENDPOINT, { method: 'GET', cache: 'no-store' }, uid);
  const data: unknown = await response.json().catch(() => null);
  const record = data && typeof data === 'object' ? data as { accessToken?: unknown; accessTokenId?: unknown } : null;
  if (!response.ok || !record || typeof record.accessToken !== 'string' || !record.accessToken) throw new Error('Jeton Jellyfin chiffré indisponible.');
  // Reconnecté entre-temps à un autre serveur : son jeton ne doit pas partir vers l'ancienne adresse.
  if (record.accessTokenId !== account.accessTokenId) throw new JellyfinDisconnectedError();
  return { serverUrl: account.serverUrl, userId: account.userId, accessToken: record.accessToken, uid };
}

/** À appeler dans la transaction qui écrit : une déconnexion concurrente la fait échouer. */
export async function assertJellyfinAccount(transaction: Pick<Transaction, 'get'>, uid: string, account: JellyfinAccount): Promise<void> {
  const snapshot = await transaction.get(accountRef(uid));
  if (readJellyfinAccount(snapshot.exists() ? snapshot.data() : undefined)?.accessTokenId !== account.accessTokenId) throw new JellyfinDisconnectedError();
}

export async function commitJellyfinCursor(uid: string, account: JellyfinAccount, values: { lastSyncTimestamp: number; playCursor: number; recentPlays: string[]; rewatchesRead: true }): Promise<void> {
  await runTransaction(db, async transaction => {
    await assertJellyfinAccount(transaction, uid, account);
    transaction.update(accountRef(uid), values);
  });
  rememberAccount(uid, { ...account, ...values });
}

export async function disconnectJellyfin(uid: string, account: JellyfinAccount): Promise<void> {
  // Le jeton est relu avant la suppression du document, pour être aussi révoqué chez Jellyfin.
  const session = await openJellyfinSession(uid, account).catch(() => null);
  await deleteDoc(accountRef(uid));
  rememberAccount(uid, null);
  if (session) void signOutOfJellyfin(session).catch(() => undefined);
}
