/**
 * SEENIT-SECURITY-006 : format des secrets de réglages scellés côté serveur. Ce module ne dépend
 * d'aucune API Node pour rester importable par le client, qui n'a jamais la clé.
 */
export const SEALED_SETTINGS_SECRET_PREFIX = 'enc:v1:';

export const DOWNLOAD_CONFIG_SECRET_FIELDS = [
  'c411ApiKey',
  'sonarrApiKey',
  'radarrApiKey',
  'qbittorrentPassword'
] as const;

export type DownloadConfigSecretField = (typeof DOWNLOAD_CONFIG_SECRET_FIELDS)[number];

export function isSealedSettingsSecret(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(SEALED_SETTINGS_SECRET_PREFIX);
}

export function isDownloadConfigSecretField(value: unknown): value is DownloadConfigSecretField {
  return typeof value === 'string' && (DOWNLOAD_CONFIG_SECRET_FIELDS as readonly string[]).includes(value);
}
