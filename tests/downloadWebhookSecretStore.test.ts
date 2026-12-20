import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planPersonalWebhookConfig } from '../src/features/downloads/downloadWebhookSecretStore.ts';

const serverSource = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');

test('SEENIT-SECURITY-005 le secret webhook vit côté serveur et l’ancien champ settings est migré puis effacé', () => {
  const uid = 'owner';
  // Secret déjà côté serveur : réutilisé, rien à migrer.
  assert.deepEqual(
    planPersonalWebhookConfig(uid, { settings: { endpointId: 'e1' }, endpoint: { uid, secret: 's-server' } }, false),
    { kind: 'reuse', endpointId: 'e1', secret: 's-server', migrateLegacySecret: false }
  );
  // Ancien secret dans settings : même secret, recopié puis effacé (l'URL configurée dans Sonarr/Radarr reste valide).
  assert.deepEqual(
    planPersonalWebhookConfig(uid, { settings: { endpointId: 'e1', secret: 's-legacy' }, endpoint: { uid } }, false),
    { kind: 'reuse', endpointId: 'e1', secret: 's-legacy', migrateLegacySecret: true }
  );
  // Les deux présents : la valeur serveur fait foi, le champ client est tout de même effacé.
  assert.deepEqual(
    planPersonalWebhookConfig(uid, { settings: { endpointId: 'e1', secret: 'old' }, endpoint: { uid, secret: 'new' } }, false),
    { kind: 'reuse', endpointId: 'e1', secret: 'new', migrateLegacySecret: true }
  );
  // Rotation, endpoint absent, endpoint d'un autre compte ou secret introuvable : nouvel endpoint.
  assert.deepEqual(planPersonalWebhookConfig(uid, { settings: { endpointId: 'e1' }, endpoint: { uid, secret: 's' } }, true), { kind: 'create' });
  assert.deepEqual(planPersonalWebhookConfig(uid, { settings: { endpointId: 'e1', secret: 's' }, endpoint: null }, false), { kind: 'create' });
  assert.deepEqual(planPersonalWebhookConfig(uid, { settings: { endpointId: 'e1', secret: 's' }, endpoint: { uid: 'other', secret: 's' } }, false), { kind: 'create' });
  assert.deepEqual(planPersonalWebhookConfig(uid, { settings: { endpointId: 'e1' }, endpoint: { uid } }, false), { kind: 'create' });
  assert.deepEqual(planPersonalWebhookConfig(uid, { settings: {}, endpoint: null }, false), { kind: 'create' });

  // Production : le serveur n'écrit plus jamais le secret dans settings et l'efface à chaque création ou migration.
  const body = serverSource.slice(serverSource.indexOf('const ensurePersonalWebhookConfig'), serverSource.indexOf("app.get('/api/webhooks/config'"));
  assert.match(body, /planPersonalWebhookConfig\(uid,/);
  assert.match(body, /transaction\.set\(settingsRef, \{ endpointId, secret: FieldValue\.delete\(\), rotatedAt: new Date\(\) \}, \{ merge: true \}\)/);
  assert.match(body, /transaction\.set\(settingsRef, \{ secret: FieldValue\.delete\(\) \}, \{ merge: true \}\)/);
  assert.doesNotMatch(body, /settingsRef, \{ endpointId, secret, /);
  // Retour Codex PR #1183 : un endpointId réécrit vers l'endpoint d'un autre compte n'est jamais supprimé.
  assert.match(body, /if \(currentEndpointRef && currentEndpoint\?\.exists && currentEndpoint\.get\('uid'\) === uid\) \{\n\s+transaction\.delete\(currentEndpointRef\);/);
  assert.doesNotMatch(body, /transaction\.delete\(adminDb\.doc\(`downloadWebhookEndpoints\/\$\{String\(current\.endpointId\)\}`\)\)/);
});
