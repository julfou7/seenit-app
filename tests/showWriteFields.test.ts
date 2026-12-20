import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('#1173 les ajouts de média n’écrivent plus de champs jamais lus et la synchro supprime seasonsCache', () => {
  for (const path of ['src/screens/LibraryScreen.tsx', 'src/screens/DiscoverScreen.tsx', 'src/screens/DiscoverHero.tsx', 'src/screens/PersonDetailModal.tsx']) {
    const source = readFileSync(path, 'utf8');
    assert.doesNotMatch(source, /seasonRecords: \{\}/, `${path} : seasonRecords n’est lu nulle part`);
    assert.doesNotMatch(source, /\brating: (?:media\.vote_average|rating \?)/, `${path} : la note TMDB vient des détails, pas du document`);
  }
  const worker = readFileSync('src/hooks/useDetailsSyncWorker.ts', 'utf8');
  assert.equal((worker.match(/updatePayload\['seasonsCache'\] = deleteField\(\);/g) || []).length, 2);
  assert.doesNotMatch(worker, /updatePayload\['seasonsCache'\] = null;/);
  assert.equal((worker.match(/updateShowOptimistic\(showId, \{ \.\.\.updatePayload, seasonsCache: undefined \}\)/g) || []).length, 2, 'le store local ne reçoit jamais la sentinelle Firestore');
});
