import { authenticatedFetch } from '../../lib/apiAuth';
import type { RevealedPlexToken } from './plexStorage';

/**
 * SEENIT-SECURITY-007 (#1164) : le jeton Plex du compte est scellé et lu par le backend, seul détenteur
 * de la clé. Le client ne l'écrit jamais lui-même dans `settings/plex`.
 */
const ENDPOINT = '/api/settings/plex/token';

export async function revealPlexToken(uid: string): Promise<RevealedPlexToken> {
  const response = await authenticatedFetch(ENDPOINT, { method: 'GET', cache: 'no-store' }, uid);
  const data: unknown = await response.json().catch(() => null);
  const record = data && typeof data === 'object' ? data as { authToken?: unknown; username?: unknown } : null;
  if (!response.ok || !record || typeof record.authToken !== 'string') throw new Error('Jeton Plex chiffré indisponible.');
  return { authToken: record.authToken, username: typeof record.username === 'string' ? record.username : '' };
}

export async function sealPlexToken(uid: string, authToken: string, username: string): Promise<void> {
  const response = await authenticatedFetch(ENDPOINT, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ authToken, username })
  }, uid);
  if (!response.ok) throw new Error('Enregistrement chiffré du compte Plex impossible.');
}
