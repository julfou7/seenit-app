import { authenticatedFetch } from '../../lib/apiAuth';
import type { DownloadClientConfig } from './downloadConfigBoundary';
import { pickDownloadConfigSecrets, type DownloadConfigSecrets } from './downloadConfigSecrets';

/** SEENIT-SECURITY-006 : lecture et écriture des secrets de téléchargement par le backend, seul détenteur de la clé. */
const ENDPOINT = '/api/settings/download-config/secrets';

export async function revealDownloadConfigSecrets(uid: string): Promise<DownloadConfigSecrets> {
  const response = await authenticatedFetch(ENDPOINT, { method: 'GET' }, uid);
  const data: unknown = await response.json().catch(() => null);
  const values = data && typeof data === 'object' ? (data as { values?: unknown }).values : null;
  if (!response.ok || !values || typeof values !== 'object') throw new Error('Réglages chiffrés indisponibles.');
  return pickDownloadConfigSecrets(values as Partial<DownloadClientConfig>);
}

export async function sealDownloadConfigSecrets(uid: string, values: DownloadConfigSecrets): Promise<void> {
  const response = await authenticatedFetch(ENDPOINT, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values })
  }, uid);
  if (!response.ok) throw new Error('Enregistrement chiffré des clés impossible.');
}
