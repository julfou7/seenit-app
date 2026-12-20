import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orphanReadNewsIds } from '../src/features/notifications/newsReadPruning.ts';

test('#1172 élague les ids lus d’actualités supprimées, seulement depuis un fil complet', () => {
  assert.deepEqual(orphanReadNewsIds(['a', 'b', 'gone', 'gone'], ['a', 'b', 'c'], { complete: true }), ['gone']);
  assert.deepEqual(orphanReadNewsIds(['a', 'gone'], ['a'], { complete: false }), [], 'fil plein ou en cache : rien n’est retiré');
  assert.deepEqual(orphanReadNewsIds([], ['a'], { complete: true }), []);

  const bell = readFileSync('src/components/HomeNotifications.tsx', 'utf8');
  assert.match(bell, /\{ complete: snapshot\.metadata\?\.fromCache === false && snapshot\.size < 50 \}/);
  assert.match(bell, /\{ readNewsIds: arrayRemove\(\.\.\.orphans\) \}, \{ merge: true \}/, 'retrait atomique côté serveur');
  const feed = readFileSync('src/components/ShowNewsFeed.tsx', 'utf8');
  assert.match(feed, /\{ readNewsIds: arrayUnion\(newsId\) \}, \{ merge: true \}/, 'la lecture n’écrase plus toute la liste');
  assert.doesNotMatch(feed, /\{ readNewsIds: updated \}/);
});
