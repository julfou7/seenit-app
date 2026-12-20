import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activatePlexUserScope,
  compactPlexResolutionCache,
  getPlexLastSyncTimestamp,
  getStoredPlexToken,
  mergePlexResolutionCaches,
  PLEX_CREDENTIALS_CHANGED_EVENT,
  PLEX_CREDENTIALS_CLEARED_EVENT,
  reconcilePlexTokenWithCloud,
  setPlexLastSyncTimestamp,
  storePlexCredentials
} from '../src/features/plex/plexStorage.ts';

class MemoryStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  clear(): void {
    this.values.clear();
  }
}

test.beforeEach(() => {
  (globalThis as any).localStorage = new MemoryStorage();
});

test('compacte et fusionne le cache de résolution Plex partagé sans champs lourds', () => {
  const local = {
    'tv:plex:one': { id: 1, name: 'Série', overview: 'très long', poster_path: '/one.jpg' }
  };
  const cloud = {
    'movie:plex:two': { id: 2, title: 'Film', videos: { results: [1, 2, 3] } }
  };

  assert.deepEqual(compactPlexResolutionCache(local), {
    'tv:plex:one': { id: 1, name: 'Série', poster_path: '/one.jpg' }
  });
  assert.deepEqual(mergePlexResolutionCaches(local, cloud), {
    'tv:plex:one': { id: 1, name: 'Série', poster_path: '/one.jpg' },
    'movie:plex:two': { id: 2, title: 'Film' }
  });
});

test('isole le jeton et le curseur Plex par UID SeenIt', () => {
  activatePlexUserScope('user-a');
  storePlexCredentials('user-a', 'token-a');
  setPlexLastSyncTimestamp('user-a', 1000);

  assert.equal(activatePlexUserScope('user-a'), false);

  assert.equal(getStoredPlexToken('user-a'), 'token-a');
  assert.equal(getStoredPlexToken('user-b'), null);
  assert.equal(getPlexLastSyncTimestamp('user-a'), 1000);
  assert.equal(getPlexLastSyncTimestamp('user-b'), undefined);
});

test("purge le jeton Plex précédent lors d'un changement de compte", () => {
  activatePlexUserScope('user-a');
  storePlexCredentials('user-a', 'token-a');
  localStorage.setItem('plex_auth_token', 'legacy-token');

  assert.equal(activatePlexUserScope('user-b'), true);
  assert.equal(getStoredPlexToken('user-a'), null);
  assert.equal(getStoredPlexToken('user-b'), null);
  assert.equal(localStorage.getItem('plex_auth_token'), null);
});

test('SEENIT-PLEX-004 une déconnexion Plex faite ailleurs efface le jeton local sans le recopier', async () => {
  activatePlexUserScope('user-a');
  storePlexCredentials('user-a', 'stale-token');
  setPlexLastSyncTimestamp('user-a', 1000);

  const cleared: unknown[] = [];
  const scope = globalThis as { window?: unknown };
  scope.window = { dispatchEvent: (event: CustomEvent) => { if (event.type === PLEX_CREDENTIALS_CLEARED_EVENT) cleared.push(event.detail.uid); return true; } };
  try {
    assert.equal(await reconcilePlexTokenWithCloud('user-a', {}), null);
  } finally {
    delete scope.window;
  }
  assert.deepEqual(cleared, ['user-a'], 'les Réglages ouverts sont prévenus de la déconnexion');
  assert.equal(getStoredPlexToken('user-a'), null);
  assert.equal(getPlexLastSyncTimestamp('user-a'), undefined);

  assert.equal(await reconcilePlexTokenWithCloud('user-a', { authToken: 'cloud-token', username: 'ludo' }), 'cloud-token');
  assert.equal(getStoredPlexToken('user-a'), 'cloud-token');
  assert.equal(await reconcilePlexTokenWithCloud('user-b', { authToken: '  ' }), null);
});

test('SEENIT-PLEX-004 écrire ou effacer le jeton Plex prévient la fenêtre courante', () => {
  const changed: unknown[] = [];
  const scope = globalThis as { window?: unknown };
  scope.window = { dispatchEvent: (event: CustomEvent) => { if (event.type === PLEX_CREDENTIALS_CHANGED_EVENT) changed.push(event.detail.uid); return true; } };
  try {
    storePlexCredentials('user-a', 'cloud-token');
    void reconcilePlexTokenWithCloud('user-a', {});
  } finally {
    delete scope.window;
  }
  assert.deepEqual(changed, ['user-a', 'user-a'], 'l’icône de l’accueil se met à jour sans changement de synchro');
});
