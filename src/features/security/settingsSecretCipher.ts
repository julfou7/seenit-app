import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { SEALED_SETTINGS_SECRET_PREFIX, isSealedSettingsSecret } from './settingsSecretFormat.ts';

/**
 * SEENIT-SECURITY-006 : chiffrement AES-256-GCM des secrets de réglages par utilisateur.
 * La clé (32 octets, base64) vient de Secret Manager (`SETTINGS_ENCRYPTION_KEY`) et ne quitte jamais
 * le backend. Les données associées lient chaque valeur à son compte, son document et son champ :
 * une valeur copiée vers un autre compte ou un autre champ ne se déchiffre pas.
 */
export function loadSettingsEncryptionKey(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const key = Buffer.from(raw.trim(), 'base64');
  return key.length === 32 ? key : null;
}

export function settingsSecretAad(uid: string, documentId: string, field: string): Buffer {
  return Buffer.from(`seenit:${uid}:${documentId}:${field}`, 'utf8');
}

export function sealSettingsSecret(key: Buffer, aad: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return SEALED_SETTINGS_SECRET_PREFIX + [iv, tag, ciphertext].map(part => part.toString('base64url')).join('.');
}

export function openSettingsSecret(key: Buffer, aad: Buffer, sealed: string): string {
  if (!isSealedSettingsSecret(sealed)) throw new Error('Secret non scellé');
  const parts = sealed.slice(SEALED_SETTINGS_SECRET_PREFIX.length).split('.');
  if (parts.length !== 3) throw new Error('Secret scellé invalide');
  const [iv, tag, ciphertext] = parts.map(part => Buffer.from(part, 'base64url'));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Secret scellé invalide');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Valeur en clair d'un champ stocké, scellé ou encore hérité en clair ; `null` si illisible. */
export function readStoredSettingsSecret(key: Buffer | null, aad: Buffer, stored: unknown): string | null {
  if (typeof stored !== 'string') return '';
  if (!isSealedSettingsSecret(stored)) return stored.trim();
  if (!key) return null;
  try {
    return openSettingsSecret(key, aad, stored);
  } catch {
    return null;
  }
}
