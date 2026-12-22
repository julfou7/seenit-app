import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  loadSettingsEncryptionKey,
  openSettingsSecret,
  readStoredSettingsSecret,
  sealSettingsSecret,
  settingsSecretAad
} from '../src/features/security/settingsSecretCipher.ts';
import { isSealedSettingsSecret } from '../src/features/security/settingsSecretFormat.ts';
import {
  pickDownloadConfigSecrets,
  revealedSecretsForStore,
  selectDownloadSecretsToSeal,
  splitStoredDownloadSecrets,
  withoutDownloadConfigSecrets
} from '../src/features/downloads/downloadConfigSecrets.ts';

const serverSource = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const storeSource = readFileSync(new URL('../src/store/downloadConfigStore.ts', import.meta.url), 'utf8');

test('SEENIT-SECURITY-006 les secrets de réglages sont scellés par compte et par champ', () => {
  const key = randomBytes(32);
  assert.equal(loadSettingsEncryptionKey(key.toString('base64'))?.equals(key), true);
  assert.equal(loadSettingsEncryptionKey(randomBytes(16).toString('base64')), null);
  assert.equal(loadSettingsEncryptionKey(undefined), null);

  const aad = settingsSecretAad('uid-a', 'downloadConfig', 'sonarrApiKey');
  const sealed = sealSettingsSecret(key, aad, 'sonarr-secret');
  assert.equal(isSealedSettingsSecret(sealed), true);
  assert.equal(sealed.includes('sonarr-secret'), false);
  assert.notEqual(sealSettingsSecret(key, aad, 'sonarr-secret'), sealed, 'IV aléatoire');
  assert.equal(openSettingsSecret(key, aad, sealed), 'sonarr-secret');

  // Copiée vers un autre compte ou un autre champ, ou altérée, la valeur ne s'ouvre pas.
  assert.throws(() => openSettingsSecret(key, settingsSecretAad('uid-b', 'downloadConfig', 'sonarrApiKey'), sealed));
  assert.throws(() => openSettingsSecret(key, settingsSecretAad('uid-a', 'downloadConfig', 'radarrApiKey'), sealed));
  assert.throws(() => openSettingsSecret(randomBytes(32), aad, sealed));
  assert.throws(() => openSettingsSecret(key, aad, sealed.slice(0, -2) + (sealed.endsWith('A') ? 'BB' : 'AA')));

  assert.equal(readStoredSettingsSecret(key, aad, sealed), 'sonarr-secret');
  assert.equal(readStoredSettingsSecret(key, aad, ' legacy '), 'legacy', 'valeur héritée en clair');
  assert.equal(readStoredSettingsSecret(key, aad, undefined), '');
  assert.equal(readStoredSettingsSecret(null, aad, sealed), null, 'sans clé, jamais de chiffré rendu comme clé');
  assert.equal(readStoredSettingsSecret(randomBytes(32), aad, sealed), null);
});

test('SEENIT-SECURITY-006 le client ne lit ni n’écrit jamais lui-même les secrets du document', () => {
  const split = splitStoredDownloadSecrets({ sonarrUrl: 'http://nas:8989', sonarrApiKey: 'enc:v1:a.b.c', radarrApiKey: '' });
  assert.equal(split.visible.sonarrUrl, 'http://nas:8989');
  assert.equal('sonarrApiKey' in split.visible, false);
  assert.equal(split.hasSealedSecret, true);
  assert.notEqual(split.storedFingerprint, '');
  assert.equal(splitStoredDownloadSecrets({ sonarrUrl: 'x', sonarrApiKey: '' }).storedFingerprint, '');
  assert.equal(splitStoredDownloadSecrets({ sonarrApiKey: 'legacy-plain' }).hasSealedSecret, false);
  assert.notEqual(splitStoredDownloadSecrets({ sonarrApiKey: 'legacy-plain' }).storedFingerprint, '', 'hérité en clair : migration au premier passage');

  assert.deepEqual(pickDownloadConfigSecrets({ c411ApiKey: 'c', qbittorrentPassword: 'p' }), {
    c411ApiKey: 'c', sonarrApiKey: '', radarrApiKey: '', qbittorrentPassword: 'p'
  });
  assert.deepEqual(withoutDownloadConfigSecrets({ sonarrUrl: 'u', sonarrApiKey: 's', qbittorrentPassword: 'p' }), { sonarrUrl: 'u' });

  // Retours Codex PR #1185 : une valeur stockée inconnue (lecture en échec ou chiffré illisible) n'est jamais
  // remplacée par un champ vide lors d'un enregistrement.
  const current = { c411ApiKey: '', sonarrApiKey: 'typed', radarrApiKey: '', qbittorrentPassword: '' };
  assert.deepEqual(selectDownloadSecretsToSeal(current, null), { sonarrApiKey: 'typed' });
  assert.deepEqual(selectDownloadSecretsToSeal(current, { values: {}, unreadable: ['radarrApiKey'] }), { sonarrApiKey: 'typed' });
  assert.equal(selectDownloadSecretsToSeal({ ...current, radarrApiKey: 'retyped' }, { values: {}, unreadable: ['radarrApiKey'] }).radarrApiKey, 'retyped');
  // Effacer une clé connue est une modification : la valeur vide part.
  assert.deepEqual(selectDownloadSecretsToSeal({ ...current, sonarrApiKey: '' }, { values: { sonarrApiKey: 'old' }, unreadable: [] }), { sonarrApiKey: '' });
  // Lecture périmée (un autre onglet a changé une clé) : seuls les champs modifiés ici partent.
  const stale = { values: { c411ApiKey: 'old-c411', sonarrApiKey: 'old-sonarr', radarrApiKey: '', qbittorrentPassword: '' }, unreadable: [] };
  assert.deepEqual(selectDownloadSecretsToSeal({ ...stale.values }, stale), {});
  assert.deepEqual(selectDownloadSecretsToSeal({ ...stale.values, sonarrApiKey: 'new-sonarr' }, stale), { sonarrApiKey: 'new-sonarr' });
  // Champ devenu illisible : vidé dans le store, donc pas pris pour une saisie au prochain enregistrement.
  const corrupted = { values: { c411ApiKey: 'c' }, unreadable: ['sonarrApiKey' as const] };
  const reloaded = revealedSecretsForStore(corrupted);
  assert.deepEqual(reloaded, { c411ApiKey: 'c', sonarrApiKey: '', radarrApiKey: '', qbittorrentPassword: '' });
  assert.equal('sonarrApiKey' in selectDownloadSecretsToSeal({ ...reloaded }, corrupted), false);
  assert.match(storeSource, /const secrets = revealedSecretsForStore\(revealedSecrets\);/);
  assert.match(storeSource, /\.\.\.revealedSecretsForStore\(revealedSecrets\) \}/);
  assert.match(storeSource, /api\.selectDownloadSecretsToSeal\(api\.pickDownloadConfigSecrets\(dataToSave\), known\)/);
  assert.doesNotMatch(storeSource, /\bfresh\b/);
  const saveFlow = storeSource.slice(storeSource.indexOf('api.sealDownloadConfigSecrets(user.uid, secrets)'));
  assert.match(saveFlow, /if \(known && revealedSecrets === known && requestEpoch === downloadConfigEpoch[^\n]*\n\s*revealedSecrets = \{ \.\.\.known, values: \{ \.\.\.known\.values, \.\.\.secrets \} \};\n\s*set\(\{ \.\.\.secrets \}\);/, 'cache et store promus après le PUT accepté');
  // Les règles refusent toute écriture client des champs secrets (anciens clients compris).
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /\['c411ApiKey', 'sonarrApiKey', 'radarrApiKey', 'qbittorrentPassword'\]/);
  assert.match(rules, /allow write: if request\.auth != null && request\.auth\.uid == userId && downloadSecretsUntouched\(userId\) && jellyfinSecretsUntouched\(userId\) && plexSecretsUntouched\(userId\);/);
  assert.match(storeSource, /if \(latestStoredFingerprint\?\.uid !== uid \|\| latestStoredFingerprint\.fingerprint !== storedFingerprint\) return;/);
  assert.match(serverSource, /if \(plaintext === null\) unreadable\.push\(field\);/);

  // Production : le store écrit le document sans secrets et confie ceux-ci au backend.
  assert.match(storeSource, /setDoc\(docRef, api\.withoutDownloadConfigSecrets\(dataToSave\), \{ merge: true \}\)/);
  assert.match(storeSource, /api\.sealDownloadConfigSecrets\(user\.uid, secrets\)/);
  assert.match(storeSource, /applyCloudDownloadConfig\(listenerUid, listenerEpoch, parseDownloadConfigDocument\(snapshot\.data\(\)\)\)/);
  // Le backend scelle, migre les valeurs héritées et lit la clé C411 scellée.
  assert.match(serverSource, /app\.get\('\/api\/settings\/download-config\/secrets', requireAuth/);
  assert.match(serverSource, /app\.put\('\/api\/settings\/download-config\/secrets', requireAuth/);
  // Retours Codex PR #1185 : réponse en clair jamais mise en cache, migration transactionnelle.
  const revealRoute = serverSource.slice(serverSource.indexOf("app.get('/api/settings/download-config/secrets'"), serverSource.indexOf("app.put('/api/settings/download-config/secrets'"));
  assert.match(revealRoute, /res\.set\('Cache-Control', 'private, no-store'\)/);
  assert.match(revealRoute, /adminDb\.runTransaction\(async transaction => \{\n\s+const snapshot = await transaction\.get\(configRef\);/);
  assert.match(revealRoute, /transaction\.set\(configRef, migration, \{ merge: true \}\)/);
  assert.doesNotMatch(revealRoute, /await configRef\.(get|set)\(/);
  assert.equal((serverSource.match(/readDownloadConfigSecret\(userId, configSnapshot, 'c411ApiKey'\)/g) || []).length, 3);
  assert.doesNotMatch(serverSource, /configSnapshot\.get\('c411ApiKey'\)/);
});
