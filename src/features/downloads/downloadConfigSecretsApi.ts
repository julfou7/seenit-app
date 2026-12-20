import { authenticatedFetch } from '../../lib/apiAuth';
import type { DownloadClientConfig } from './downloadConfigBoundary';
import { pickDownloadConfigSecrets, type DownloadConfigSecrets, type RevealedDownloadSecrets } from './downloadConfigSecrets';

export { pickDownloadConfigSecrets, selectDownloadSecretsToSeal, withoutDownloadConfigSecrets } from './downloadConfigSecrets';
import { isDownloadConfigSecretField } from '../security/settingsSecretFormat';

/** SEENIT-SECURITY-006 : lecture et écriture des secrets de téléchargement par le backend, seul détenteur de la clé. */
const ENDPOINT = '/api/settings/download-config/secrets';

export async function revealDownloadConfigSecrets(uid: string): Promise<RevealedDownloadSecrets> {
  const response = await authenticatedFetch(ENDPOINT, { method: 'GET', cache: 'no-store' }, uid);
  const data: unknown = await response.json().catch(() => null);
  const record = data && typeof data === 'object' ? data as { values?: unknown; unreadable?: unknown } : null;
  if (!response.ok || !record?.values || typeof record.values !== 'object') throw new Error('Réglages chiffrés indisponibles.');
  const unreadable = Array.isArray(record.unreadable) ? record.unreadable.filter(isDownloadConfigSecretField) : [];
  const values = pickDownloadConfigSecrets(record.values as Partial<DownloadClientConfig>);
  for (const field of unreadable) delete values[field];
  return { values, unreadable };
}

export async function sealDownloadConfigSecrets(uid: string, values: DownloadConfigSecrets): Promise<void> {
  const response = await authenticatedFetch(ENDPOINT, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values })
  }, uid);
  if (!response.ok) throw new Error('Enregistrement chiffré des clés impossible.');
}
