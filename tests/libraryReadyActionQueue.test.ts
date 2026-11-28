import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLibraryReadyActionQueue, needsLoadedLibrary } from '../src/features/notifications/libraryReadyActionQueue.ts';

test('issue #1113 « Désarchiver » attend la bibliothèque puis est rejoué une seule fois', () => {
  const queue = createLibraryReadyActionQueue<{ type?: string; showId?: string }>();
  assert.equal(queue.defer({ type: 'QUICK_ACTION_UNARCHIVE', showId: 'tv-7' }, false), true);
  assert.equal(queue.pendingCount(), 1);
  assert.deepEqual(queue.drain(), [{ type: 'QUICK_ACTION_UNARCHIVE', showId: 'tv-7' }]);
  assert.deepEqual(queue.drain(), [], 'un second rejeu ne doit rien relancer');
});

test('issue #1113 couvre toute la classe des actions rapides, sans retarder la navigation ni une bibliothèque prête', () => {
  for (const type of ['QUICK_ACTION_UNARCHIVE', 'QUICK_ACTION_MARK_WATCHED', 'QUICK_ACTION_REMIND_TONIGHT', 'QUICK_ACTION_OPEN_PROVIDER']) {
    assert.equal(needsLoadedLibrary({ type }), true, type);
  }
  const queue = createLibraryReadyActionQueue<{ type?: string }>();
  assert.equal(queue.defer({ type: 'NAVIGATE_SHOW' }, false), false);
  assert.equal(queue.defer({ type: 'APP_UPDATE_AVAILABLE' }, false), false);
  assert.equal(queue.defer({ type: 'QUICK_ACTION_UNARCHIVE' }, true), false);
  assert.equal(queue.pendingCount(), 0);
});

test('issue #1113 MainApp retient les actions avant toute recherche de série et les rejoue au chargement', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const defer = app.indexOf('libraryActionQueueRef.current.defer(data, useShowsStore.getState().initialized)');
  const unarchive = app.indexOf("data.type === 'QUICK_ACTION_UNARCHIVE'");
  assert.ok(defer >= 0 && defer < unarchive);
  assert.match(app, /useShowsStore\.subscribe\(replayLibraryActions\)/);
  assert.match(app, /unsubscribeLibraryReady\(\);/);
});
