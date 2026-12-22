import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { CURRENT_APP_VERSION } from '../../store/updateStore';
import { sha256Hex } from '../plex/plexTokenFingerprint';
import { jellyfinServerCandidates } from './jellyfinServerUrl';

/**
 * SEENIT-JELLYFIN-001 : l'appareil appelle directement le serveur Jellyfin. Il est auto-hébergé, souvent joignable
 * depuis le seul réseau de la maison : le backend SeenIt ne le voit pas, et n'a donc jamais à contacter une adresse
 * choisie par un utilisateur.
 */
export type JellyfinErrorCode = 'invalid_url' | 'insecure_web' | 'unreachable' | 'not_jellyfin' | 'credentials' | 'unauthorized' | 'starting' | 'http';

export class JellyfinError extends Error {
  readonly code: JellyfinErrorCode;
  constructor(code: JellyfinErrorCode, message: string) {
    super(message);
    this.name = 'JellyfinError';
    this.code = code;
  }
}

export interface JellyfinServer { url: string; id: string; name: string }
export interface JellyfinSession { serverUrl: string; userId: string; accessToken: string; uid: string }
export type JellyfinQuery = Record<string, string | number | boolean>;

const CONNECT_TIMEOUT_MS = 8_000;
const READ_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 8_000;

const headerValue = (value: string) => value.replace(/[^\x20-\x7e]|["\\]/g, '');

/** Un identifiant d'appareil par compte SeenIt : le jeton est partagé entre ses appareils, sans exposer l'UID. */
export function buildJellyfinAuthorization(uid: string, accessToken?: string): string {
  const fields = [
    'Client="SeenIt"', 'Device="SeenIt"',
    `DeviceId="seenit-${sha256Hex(`seenit:jellyfin-device:${uid}`).slice(0, 24)}"`,
    `Version="${headerValue(CURRENT_APP_VERSION)}"`,
  ];
  if (accessToken) fields.push(`Token="${headerValue(accessToken)}"`);
  return `MediaBrowser ${fields.join(', ')}`;
}

function parseBody(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  try { return JSON.parse(data) as unknown; } catch { return null; }
}

async function request(url: string, options: {
  method: 'GET' | 'POST'; uid: string; accessToken?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal;
}): Promise<{ status: number; data: unknown }> {
  const { method, uid, accessToken, body, timeoutMs = READ_TIMEOUT_MS, signal } = options;
  signal?.throwIfAborted();
  const headers: Record<string, string> = { Accept: 'application/json', Authorization: buildJellyfinAuthorization(uid, accessToken) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    if (Capacitor.isNativePlatform()) {
      const response = await CapacitorHttp.request({
        url, method, headers, ...(body !== undefined ? { data: body } : {}),
        connectTimeout: Math.min(CONNECT_TIMEOUT_MS, timeoutMs), readTimeout: timeoutMs,
        // Ni le mot de passe ni le jeton ne suivent une redirection vers un autre serveur.
        disableRedirects: true,
      });
      signal?.throwIfAborted();
      return { status: response.status, data: parseBody(response.data) };
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(url, {
      method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return { status: response.status, data: parseBody(await response.text()) };
  } catch (error) {
    signal?.throwIfAborted();
    throw new JellyfinError('unreachable', `Serveur Jellyfin injoignable depuis cet appareil${error instanceof Error && /timed? ?out|timeout/i.test(`${error.name} ${error.message}`) ? ' (délai dépassé)' : ''}.`);
  }
}

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asText = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/** Trouve le serveur à partir de la saisie, sans rien envoyer de secret. */
export async function findJellyfinServer(input: string, uid: string): Promise<JellyfinServer> {
  const candidates = jellyfinServerCandidates(input);
  if (candidates.length === 0) throw new JellyfinError('invalid_url', 'Adresse invalide. Exemple : https://jellyfin.exemple.fr ou 192.168.1.10:8096');
  // Une page HTTPS ne peut pas appeler un serveur HTTP : le navigateur bloque la requête.
  const usable = Capacitor.isNativePlatform() ? candidates : candidates.filter(url => url.startsWith('https:'));
  const insecure = () => new JellyfinError('insecure_web', 'Dans le navigateur, ton serveur doit être en https. Une adresse locale en http fonctionne depuis l’application Android.');
  if (usable.length === 0) throw insecure();
  let failure: JellyfinError | null = null;
  for (const url of usable) {
    try {
      const { status, data } = await request(`${url}/System/Info/Public`, { method: 'GET', uid, timeoutMs: PROBE_TIMEOUT_MS });
      const info = asRecord(data);
      const id = asText(info.Id);
      if (status === 503 || (status === 200 && asText(info.id))) { failure = new JellyfinError('starting', 'Jellyfin est en train de démarrer. Réessaie dans une minute.'); break; }
      if (status === 200 && id && /jellyfin/i.test(asText(info.ProductName))) return { url, id, name: asText(info.ServerName) || 'Jellyfin' };
      failure = status >= 300 && status < 400
        ? new JellyfinError('not_jellyfin', 'Cette adresse redirige ailleurs. Indique l’adresse finale, avec https://.')
        : new JellyfinError('not_jellyfin', 'Aucun serveur Jellyfin ne répond à cette adresse.');
    } catch (error) {
      // Une réponse « ce n'est pas Jellyfin » renseigne mieux qu'une adresse voisine muette.
      if (!failure) failure = error instanceof JellyfinError ? error : new JellyfinError('unreachable', 'Serveur Jellyfin injoignable depuis cet appareil.');
    }
  }
  // `192.168.1.10` tapé dans la PWA : le HTTPS est muet et le HTTP n'a pas pu être essayé.
  if (usable.length < candidates.length && failure?.code === 'unreachable') throw insecure();
  throw failure ?? new JellyfinError('unreachable', 'Serveur Jellyfin injoignable depuis cet appareil.');
}

/** Le mot de passe ne sert qu'à cet appel : seul le jeton rendu par Jellyfin est conservé. */
export async function signInToJellyfin(server: JellyfinServer, username: string, password: string, uid: string): Promise<{ accessToken: string; userId: string; username: string }> {
  const { status, data } = await request(`${server.url}/Users/AuthenticateByName`, {
    method: 'POST', uid, body: { Username: username, Pw: password }, timeoutMs: 20_000,
  });
  if (status === 401 || status === 403) throw new JellyfinError('credentials', 'Identifiant ou mot de passe refusé par Jellyfin.');
  const session = asRecord(data), user = asRecord(session.User);
  const accessToken = asText(session.AccessToken), userId = asText(user.Id);
  if (status !== 200 || !accessToken || !userId) throw new JellyfinError('http', `Connexion à Jellyfin impossible (réponse ${status}).`);
  return { accessToken, userId, username: asText(user.Name) || username };
}

export async function readJellyfin(session: JellyfinSession, path: string, query: JellyfinQuery, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const search = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
  const { status, data } = await request(`${session.serverUrl}${path}?${search}`, { method: 'GET', uid: session.uid, accessToken: session.accessToken, signal });
  if (status === 401 || status === 403) throw new JellyfinError('unauthorized', 'Jellyfin ne reconnaît plus SeenIt : reconnecte ton compte dans les Réglages.');
  if (status !== 200 || !data || typeof data !== 'object') throw new JellyfinError('http', `Jellyfin a répondu ${status}.`);
  return asRecord(data);
}

/** Révoque le jeton sur le serveur ; au mieux, car le serveur peut être éteint. */
export async function signOutOfJellyfin(session: JellyfinSession): Promise<void> {
  await request(`${session.serverUrl}/Sessions/Logout`, { method: 'POST', uid: session.uid, accessToken: session.accessToken, timeoutMs: PROBE_TIMEOUT_MS });
}
