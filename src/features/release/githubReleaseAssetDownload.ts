/**
 * Accès authentifié aux assets de release GitHub (dépôt privé, 01/12/2026).
 *
 * Depuis que `julfou7/seenit-app` est privé, `browser_download_url` répond 404 sans jeton. Seule
 * l'API `GET /repos/{repo}/releases/assets/{id}` avec `Accept: application/octet-stream` et le
 * `GITHUB_PAT` du backend sert encore le fichier : GitHub répond par une redirection vers une URL
 * signée et éphémère de `*.githubusercontent.com`, qui ne demande plus de jeton.
 */

export const GITHUB_RELEASE_REPOSITORY = 'julfou7/seenit-app';

const RELEASE_ASSET_API_PREFIX = `https://api.github.com/repos/${GITHUB_RELEASE_REPOSITORY}/releases/assets/`;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export type AssetFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface GithubReleaseAssetLike {
  name?: unknown;
  url?: unknown;
  browser_download_url?: unknown;
}

export class GithubReleaseAssetError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'GithubReleaseAssetError';
    this.status = status;
    this.code = code;
  }
}

/** URL API canonique de l'asset (dépôt officiel, identifiant numérique), sinon `null`. */
export function officialReleaseAssetApiUrl(asset: GithubReleaseAssetLike | null | undefined): string | null {
  const url = typeof asset?.url === 'string' ? asset.url : '';
  if (!url.startsWith(RELEASE_ASSET_API_PREFIX)) return null;
  return /^\d+$/.test(url.slice(RELEASE_ASSET_API_PREFIX.length)) ? url : null;
}

export function githubAssetHeaders(githubToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/octet-stream',
    'User-Agent': 'SeenIt-Backend',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (githubToken?.trim()) headers.Authorization = `Bearer ${githubToken.trim()}`;
  return headers;
}

/** Seules les URL signées HTTPS du stockage GitHub sont relayées vers l'APK. */
export function isGithubSignedAssetLocation(location: string): boolean {
  try {
    const url = new URL(location);
    return url.protocol === 'https:'
      && url.username === ''
      && url.password === ''
      && url.hostname.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

/**
 * Résout, pour la release officielle la plus récente, l'URL signée de `SeenIt-vX.Y.Z.apk`.
 * La version demandée doit être exactement celle de `releases/latest` : le backend ne sert
 * jamais une version arbitraire ni un autre fichier du dépôt.
 */
export async function resolveLatestApkDownloadLocation(
  version: string,
  options: { fetchImpl?: AssetFetchLike; githubToken?: string } = {}
): Promise<string> {
  if (!SEMVER_RE.test(version)) {
    throw new GithubReleaseAssetError(400, 'invalid_version', 'Version invalide');
  }
  const fetchImpl = options.fetchImpl || fetch;
  const jsonHeaders = { ...githubAssetHeaders(options.githubToken), Accept: 'application/vnd.github+json' };

  let releaseResponse: Response;
  try {
    releaseResponse = await fetchImpl(`https://api.github.com/repos/${GITHUB_RELEASE_REPOSITORY}/releases/latest`, { headers: jsonHeaders });
  } catch {
    throw new GithubReleaseAssetError(502, 'github_unavailable', 'GitHub est indisponible');
  }
  if (!releaseResponse.ok) {
    throw new GithubReleaseAssetError(502, 'github_release_unavailable', `GitHub a refusé la release (${releaseResponse.status})`);
  }
  const release = await releaseResponse.json().catch(() => null) as { tag_name?: unknown; assets?: unknown } | null;
  if (release?.tag_name !== `v${version}`) {
    throw new GithubReleaseAssetError(404, 'not_latest_release', 'Cette version n’est pas la dernière release');
  }
  const apkName = `SeenIt-v${version}.apk`;
  const assets = Array.isArray(release.assets) ? release.assets as GithubReleaseAssetLike[] : [];
  const matches = assets.filter(asset => asset?.name === apkName);
  const assetUrl = matches.length === 1 ? officialReleaseAssetApiUrl(matches[0]) : null;
  if (!assetUrl) {
    throw new GithubReleaseAssetError(502, 'release_asset_missing', 'APK officiel introuvable dans la release');
  }

  let assetResponse: Response;
  try {
    assetResponse = await fetchImpl(assetUrl, { headers: githubAssetHeaders(options.githubToken), redirect: 'manual' });
  } catch {
    throw new GithubReleaseAssetError(502, 'github_unavailable', 'GitHub est indisponible');
  }
  const location = assetResponse.headers.get('location') || '';
  if (assetResponse.status < 300 || assetResponse.status >= 400 || !isGithubSignedAssetLocation(location)) {
    throw new GithubReleaseAssetError(502, 'asset_redirect_invalid', `GitHub n’a pas fourni l’APK (${assetResponse.status})`);
  }
  return location;
}

const OFFICIAL_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * Réponse publique de `/api/update/releases` : la liste est lue avec le jeton du dépôt privé, donc
 * seules les releases officielles publiées (ni brouillon, ni pré-release, tag `vX.Y.Z`) sortent, et
 * seulement les champs lus par l'application.
 */
export function toPublicReleaseList(payload: unknown): Record<string, unknown>[] {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const release = item as Record<string, unknown>;
    if (release.draft !== false || release.prerelease !== false) return [];
    if (typeof release.tag_name !== 'string' || !OFFICIAL_TAG_RE.test(release.tag_name)) return [];
    const assets = Array.isArray(release.assets) ? release.assets : [];
    return [{
      tag_name: release.tag_name,
      name: release.name,
      body: release.body,
      published_at: release.published_at,
      html_url: release.html_url,
      draft: false,
      prerelease: false,
      assets: assets.flatMap(asset => {
        if (!asset || typeof asset !== 'object') return [];
        const { name, browser_download_url, digest } = asset as Record<string, unknown>;
        return [{ name, browser_download_url, digest }];
      })
    }];
  });
}
