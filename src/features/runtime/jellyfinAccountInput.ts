export interface JellyfinAccountInput {
  accessToken: string;
  serverUrl: string;
  serverName: string;
  serverId: string;
  userId: string;
  username: string;
}

const text = (value: unknown, max: number): string | null => typeof value === 'string' && value.length <= max ? value.trim() : null;

/** Compte Jellyfin reçu de l'appareil, ou null dès qu'un champ est absent, trop long ou mal formé. */
export function parseJellyfinAccountInput(input: unknown): JellyfinAccountInput | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const body = input as Record<string, unknown>;
  const accessToken = text(body.accessToken, 512), serverUrl = text(body.serverUrl, 512), serverName = text(body.serverName, 256);
  const serverId = text(body.serverId, 64), userId = text(body.userId, 64), username = text(body.username, 256);
  if (!accessToken || !serverUrl || serverName === null || username === null) return null;
  if (!serverId || !userId || !/^[0-9a-f-]+$/i.test(serverId) || !/^[0-9a-f-]+$/i.test(userId)) return null;
  try {
    const url = new URL(serverUrl);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) return null;
  } catch {
    return null;
  }
  return { accessToken, serverUrl, serverName, serverId, userId, username };
}
