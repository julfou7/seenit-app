import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { showDocumentData } from '../src/features/shows/showDocument.ts';

const read = (file: string) => readFileSync(file, 'utf8');

test('SEENIT-DATA-010 aucune écriture complète d’une fiche ne recopie son identifiant', () => {
  const show = { id: 'abc', tmdbId: 1, title: 'Série', userId: 'u' };
  assert.deepEqual(showDocumentData(show), { tmdbId: 1, title: 'Série', userId: 'u' });
  assert.match(read('src/features/plex/plexResolution.ts'), /v === undefined \|\| k === 'id' \|\|/, 'Plex');

  const writers: Record<string, RegExp> = {
    'src/hooks/useShows.ts': /setDoc\(docRef, showDocumentData\(newShow\)\)/,
    'src/features/shows/removeTrackedMedia.ts': /showDocumentData\(show\)/,
    'src/screens/DiscoverHero.tsx': /setDoc\(docRef, showDocumentData\(savedShow\)\)/,
    'src/screens/WatchListScreen.tsx': /setDoc\(docRef, showDocumentData\(restoredShow\)\)/,
    'src/store/showsStore.ts': /showDocumentData\(coerceProviderAirStatus\(show\)\)/
  };
  for (const [file, pattern] of Object.entries(writers)) assert.match(read(file), pattern, file);
  assert.doesNotMatch(read('src/store/showsStore.ts'), /cleanData\.id\s*=/);
  assert.doesNotMatch(read('src/screens/ShowDetailScreenCore.tsx'), /setDoc\(docRef, savedShow\)/);
});

test('SEENIT-DATA-010 toute lecture de la bibliothèque dérive l’identifiant de la clé', () => {
  for (const file of ['src/store/showsStore.ts', 'src/hooks/useShows.ts', 'src/hooks/useDetailsSyncWorker.ts']) {
    assert.match(read(file), /id: String\((doc|docSnap|showSnap)\.id\)/, file);
  }
});
