import { createHash, timingSafeEqual } from 'node:crypto';

export interface NotificationDeviceCandidate {
  ownerUid: string;
  token: string;
  platform: 'web' | 'android';
  plexAvailabilityBackgroundV1?: boolean;
}

export function hashDownloadSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function downloadSecretMatches(expectedHash: string, secret: string): boolean {
  const expected = Buffer.from(expectedHash, 'hex');
  const actual = Buffer.from(hashDownloadSecret(secret), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function isInvalidFcmTokenError(code?: string): boolean {
  return code === 'messaging/registration-token-not-registered'
    || code === 'messaging/invalid-registration-token'
    || code === 'messaging/invalid-argument';
}

export function selectUserNotificationDevices(
  uid: string,
  candidates: NotificationDeviceCandidate[]
): NotificationDeviceCandidate[] {
  const seenTokens = new Set<string>();
  return candidates.filter(candidate => {
    const token = candidate.token.trim();
    if (candidate.ownerUid !== uid || token.length <= 20 || seenTokens.has(token)) return false;
    seenTokens.add(token);
    return true;
  });
}

export function isAllowedServiceProxyPath(rawUrl: string, method: string): boolean {
  let pathname = '';
  let search: URLSearchParams;
  try {
    const url = new URL(rawUrl);
    pathname = url.pathname.replace(/\/+$/, '') || '/';
    search = url.searchParams;
  } catch {
    return false;
  }
  // « Retirer » de Téléchargés (v1.4.284) : un film ou une série sort de Radarr/Sonarr, fichiers toujours gardés.
  // Le proxy n'accepte cette suppression qu'avec `deleteFiles=false` explicite : jamais d'effacement de fichier.
  if (method === 'DELETE' && /^\/api\/v3\/(?:series|movie)\/\d+$/.test(pathname)) return search.get('deleteFiles') === 'false' && search.getAll('deleteFiles').length === 1;
  const allowed: Array<{ method: string; path: RegExp }> = [
    { method: 'GET', path: /^\/api\/v3\/(?:system\/status|qualityprofile|qualitydefinition|rootfolder|diskspace|health|indexer|indexerstatus|config\/indexer|config\/mediamanagement|series(?:\/lookup)?|episode|movie(?:\/lookup)?|queue|history(?:\/since)?|calendar|wanted\/missing|release|parse|manualimport|notification(?:\/schema)?)$/ },
    // Lecture d'une ressource par identifiant (programmation, déprogrammation, nettoyage de pack) : GET seul.
    { method: 'GET', path: /^\/api\/v3\/(?:series|episode|movie)\/\d+$/ },
    // Retour du 15/11 : « Retester les indexers » (test seul, aucun réglage d'indexer modifié).
    { method: 'POST', path: /^\/api\/v3\/(?:series|movie|command|release(?:\/push)?|notification|indexer\/testall)$/ },
    { method: 'PUT', path: /^\/api\/v3\/(?:series|movie)(?:\/\d+)?$|^\/api\/v3\/(?:episode|notification)\/\d+$/ },
    { method: 'DELETE', path: /^\/api\/v3\/queue\/\d+$/ },
    { method: 'GET', path: /^\/api\/v2\/(?:app\/version|torrents\/(?:info|files|trackers))$/ },
    { method: 'POST', path: /^\/api\/v2\/(?:auth\/login|torrents\/(?:add|delete|filePrio|pause|resume|stop|start))$/ }
  ];
  return allowed.some(rule => rule.method === method && rule.path.test(pathname));
}
