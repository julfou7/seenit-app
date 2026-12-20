import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { plexTokenFingerprint, sha256Hex } from '../src/features/plex/plexTokenFingerprint.ts';
import { getStoredPlexToken, reconcilePlexTokenWithCloud, storePlexCredentials } from '../src/features/plex/plexStorage.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SEALED = 'enc:v1:aaa.bbb.ccc';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; }
  };
}
(globalThis as { localStorage?: unknown }).localStorage ??= memoryStorage();

test('SEENIT-SECURITY-007 l’empreinte du jeton Plex est un SHA-256 identique au client et au backend', () => {
  for (const sample of ['', 'abc', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), 'é€😀'.repeat(40)]) {
    assert.equal(sha256Hex(sample), createHash('sha256').update(sample, 'utf8').digest('hex'));
  }
  const id = plexTokenFingerprint(' plex-token ');
  assert.equal(id, plexTokenFingerprint('plex-token'));
  assert.match(id, /^sha256:[0-9a-f]{64}$/);
  assert.equal(id.includes('plex-token'), false);
  assert.notEqual(id, plexTokenFingerprint('other-token'));
});

test('SEENIT-SECURITY-007 un jeton scellé se réconcilie par empreinte et ne se déchiffre qu’en cas d’écart', async () => {
  let reveals = 0;
  const reveal = async () => { reveals += 1; return { authToken: 'cloud-token', username: 'ludo' }; };
  const sealedState = { authToken: SEALED, authTokenId: plexTokenFingerprint('cloud-token'), username: 'ludo' };

  // Appareil sans jeton local : le backend révèle le jeton une fois, puis l'empreinte suffit.
  assert.equal(await reconcilePlexTokenWithCloud('seal-a', sealedState, reveal), 'cloud-token');
  assert.equal(getStoredPlexToken('seal-a'), 'cloud-token');
  assert.equal(await reconcilePlexTokenWithCloud('seal-a', sealedState, reveal), 'cloud-token');
  assert.equal(reveals, 1);

  // Jeton local périmé (reconnexion ailleurs) : le chiffré n'est jamais pris pour un jeton.
  storePlexCredentials('seal-a', 'stale-token');
  assert.equal(await reconcilePlexTokenWithCloud('seal-a', sealedState, reveal), 'cloud-token');
  assert.equal(reveals, 2);
  assert.notEqual(getStoredPlexToken('seal-a'), SEALED);
  await assert.rejects(reconcilePlexTokenWithCloud('seal-b', sealedState));

  // Jeton hérité en clair : utilisable tout de suite, et la lecture serveur le scelle au passage.
  assert.equal(await reconcilePlexTokenWithCloud('seal-c', { authToken: 'legacy-token' }, reveal), 'legacy-token');
  assert.equal(reveals, 3);
  assert.equal(await reconcilePlexTokenWithCloud('seal-c', {}, reveal), null);
  assert.equal(getStoredPlexToken('seal-c'), null);
});

test('SEENIT-SECURITY-007 le jeton Plex n’est écrit et lu que par le backend, la révocation compare l’empreinte', () => {
  const server = read('../server.ts');
  const settings = read('../src/screens/SettingsScreenCore.tsx');
  const revocation = read('../src/features/plex/plexTokenRevocation.ts');
  const engine = read('../src/features/plex/plexSyncEngine.ts');
  const rules = read('../firestore.rules');

  const getRoute = server.slice(server.indexOf("app.get('/api/settings/plex/token'"), server.indexOf("app.put('/api/settings/plex/token'"));
  assert.match(getRoute, /requireAuth/);
  assert.match(getRoute, /adminDb\.runTransaction\(async transaction => \{\n\s+const snapshot = await transaction\.get\(plexRef\);/);
  assert.match(getRoute, /authTokenId: plexTokenFingerprint\(plaintext\)/);
  assert.match(getRoute, /res\.set\('Cache-Control', 'private, no-store'\)/);
  assert.match(server, /authToken: sealSettingsSecret\(SETTINGS_ENCRYPTION_KEY, plexTokenAad\(uid\), authToken\),\n\s+authTokenId: plexTokenFingerprint\(authToken\)/);
  assert.match(server, /settingsSecretAad\(uid, 'plex', 'authToken'\)/);

  assert.doesNotMatch(settings, /setDoc\(plexRef/);
  assert.match(settings, /await sealPlexToken\(uid, res\.authToken, username\);/);
  assert.doesNotMatch(settings, /setPlexToken\(snapPlex|storePlexCredentials\([^,]+, snapPlex|cloudPlexToken/, "le chiffré n’est jamais pris pour un jeton");
  assert.equal((settings.match(/reconcilePlexTokenWithCloud\(plexUid, /g) || []).length, 2);
  assert.match(engine, /await reconcilePlexTokenWithCloud\(user\.uid, cloudPlexState, \(\) => import\('\.\/plexTokenApi'\)\.then\(api => api\.revealPlexToken\(user\.uid\)\)\)/);
  assert.match(revocation, /if \(cloudTokenId\) return cloudTokenId !== plexTokenFingerprint\(token\);/);

  assert.match(rules, /\/settings\/plex,\n\s+\['authToken', 'authTokenId'\]/);
  assert.match(rules, /plexSecretsUntouched\(userId\);/);
});
