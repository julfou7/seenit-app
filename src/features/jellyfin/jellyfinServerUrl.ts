/**
 * SEENIT-JELLYFIN-001 : adresse d'un serveur Jellyfin auto-hébergé, telle que l'utilisateur la tape ou la copie
 * depuis son navigateur (`192.168.1.10`, `jellyfin.exemple.fr`, `http://nas:8096/web/#/home`).
 */
const DEFAULT_HTTP_PORT = '8096';

/** Adresse du réseau local : seule situation où le HTTP non chiffré est essayé sans que l'utilisateur l'ait écrit. */
export function isLocalJellyfinHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  if (/\.(local|lan|home|internal)$/.test(host) || (!host.includes('.') && !host.includes(':'))) return true;
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
  const [a, b] = octets;
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Adresses de base à essayer, dans l'ordre. Vide si la saisie n'est pas une adresse http(s).
 * Un nom public sans `http://` explicite n'est jamais essayé en clair : le mot de passe y passerait.
 */
export function jellyfinServerCandidates(input: string): string[] {
  const raw = input.trim();
  if (!raw) return [];
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw)?.[1].toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https') return [];
  let url: URL;
  try {
    url = new URL(scheme ? raw : `http://${raw}`);
  } catch {
    return [];
  }
  if (!url.hostname || url.username || url.password) return [];
  // Garde un sous-chemin de reverse proxy (`/jellyfin`), pas la page de l'interface Web.
  const path = url.pathname.replace(/\/web(\/.*)?$/i, '').replace(/\/+$/, '');
  const base = (protocol: string, port = url.port) => `${protocol}://${url.hostname}${port ? `:${port}` : ''}${path}`;
  if (scheme) return [base(scheme)];
  if (!isLocalJellyfinHost(url.hostname)) {
    // `new URL('http://x:80')` efface le port 80 : sans importance, HTTPS prend alors son port par défaut.
    return [base('https')];
  }
  return url.port ? [base('http'), base('https')] : [base('http', DEFAULT_HTTP_PORT), base('http'), base('https')];
}
