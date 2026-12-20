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
 * Valeurs à placer dans le store après une lecture : chaque champ est fixé, un champ illisible est vidé pour
 * qu'une ancienne valeur en mémoire ne soit jamais prise pour une saisie et renvoyée au backend.
 */
export function revealedSecretsForStore(revealed: RevealedDownloadSecrets): Record<DownloadConfigSecretField, string> {
  const values = {} as Record<DownloadConfigSecretField, string>;
  for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) {
    values[field] = revealed.unreadable.includes(field) ? '' : revealed.values[field] || '';
  }
  return values;
}

/**
 * Secrets à confier au backend lors d'un enregistrement. Seule une lecture à jour (`fresh`) autorise à
 * renvoyer toutes les valeurs connues ; sinon seuls les champs que l'utilisateur vient de modifier partent,
 * pour ne jamais réécrire une valeur périmée ou effacer une valeur stockée inconnue.
 */
export function selectDownloadSecretsToSeal(
  current: DownloadConfigSecrets,
  known: RevealedDownloadSecrets | null,
  fresh: boolean
): DownloadConfigSecrets {
  const selected: DownloadConfigSecrets = {};
  for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) {
    const value = current[field] || '';
    const readable = known !== null && !known.unreadable.includes(field);
    const edited = readable ? value !== (known.values[field] || '') : value !== '';
    if ((fresh && readable) || edited) selected[field] = value;
  }
  return selected;
}

export function withoutDownloadConfigSecrets<T extends Partial<DownloadClientConfig>>(config: T): Omit<T, DownloadConfigSecretField> {
  const copy: Partial<DownloadClientConfig> = { ...config };
  for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) delete copy[field];
  return copy as Omit<T, DownloadConfigSecretField>;
}
