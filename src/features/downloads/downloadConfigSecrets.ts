import {
  DOWNLOAD_CONFIG_SECRET_FIELDS,
  isSealedSettingsSecret,
  type DownloadConfigSecretField
} from '../security/settingsSecretFormat.ts';
import type { DownloadClientConfig } from './downloadConfigBoundary.ts';

/**
 * SEENIT-SECURITY-006 : les clés Sonarr/Radarr/C411 et le mot de passe qBittorrent sont scellés par le
 * backend dans Firestore. L'appareil, qui appelle ces services directement, obtient les valeurs en clair
 * par l'API authentifiée et ne les écrit jamais lui-même dans le document.
 */
export type DownloadConfigSecrets = Partial<Record<DownloadConfigSecretField, string>>;

export interface DownloadConfigSecretSplit {
  /** Champs utilisables tels quels (les secrets stockés en sont retirés). */
  visible: Partial<DownloadClientConfig>;
  /** Empreinte des secrets stockés ; vide quand aucun secret n'est enregistré. */
  storedFingerprint: string;
  hasSealedSecret: boolean;
}

export function splitStoredDownloadSecrets(parsed: Partial<DownloadClientConfig>): DownloadConfigSecretSplit {
  const visible: Partial<DownloadClientConfig> = { ...parsed };
  const stored: string[] = [];
  let hasSealedSecret = false;
  for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) {
    const value = parsed[field];
    delete visible[field];
    stored.push(typeof value === 'string' ? value : '');
    if (isSealedSettingsSecret(value)) hasSealedSecret = true;
  }
  return {
    visible,
    storedFingerprint: stored.some(Boolean) ? stored.join('\u0000') : '',
    hasSealedSecret
  };
}

export function pickDownloadConfigSecrets(config: Partial<DownloadClientConfig>): DownloadConfigSecrets {
  const values: DownloadConfigSecrets = {};
  for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) values[field] = typeof config[field] === 'string' ? config[field] : '';
  return values;
}

export interface RevealedDownloadSecrets {
  values: DownloadConfigSecrets;
  /** Champs stockés que le backend n'a pas pu déchiffrer : jamais écrasés par une valeur vide. */
  unreadable: readonly DownloadConfigSecretField[];
}

/**
 * Secrets à confier au backend lors d'un enregistrement. Un champ dont la valeur stockée n'est pas connue
 * (lecture en échec ou illisible) n'est envoyé que si l'utilisateur vient d'y saisir une valeur.
 */
export function selectDownloadSecretsToSeal(current: DownloadConfigSecrets, known: RevealedDownloadSecrets | null): DownloadConfigSecrets {
  const selected: DownloadConfigSecrets = {};
  for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) {
    const value = current[field] || '';
    if ((known && !known.unreadable.includes(field)) || value) selected[field] = value;
  }
  return selected;
}

export function withoutDownloadConfigSecrets<T extends Partial<DownloadClientConfig>>(config: T): Omit<T, DownloadConfigSecretField> {
  const copy: Partial<DownloadClientConfig> = { ...config };
  for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) delete copy[field];
  return copy as Omit<T, DownloadConfigSecretField>;
}
