import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Show } from '../src/types.ts';

const read = (file: string) => readFileSync(file, 'utf8');

test('SEENIT-DATA-011 le type Show décrit les champs réellement écrits par la synchro et l’archivage', () => {
  const archived: Pick<Show, 'archiveSource' | 'inactivityArchivedAt' | 'calendarDatesRevision' | 'networks'> = {
    archiveSource: 'inactivity', inactivityArchivedAt: 1, calendarDatesRevision: 2, networks: null
  };
  const restored: Pick<Show, 'archiveSource'> = { archiveSource: null };
  assert.equal(archived.archiveSource, 'inactivity');
  assert.equal(restored.archiveSource, null);
  const types = read('src/types.ts');
  assert.doesNotMatch(types, /nextEpisodeToWatch\?: any/);
  assert.match(types, /nextEpisodeToWatch\?: NextEpisodeToWatchPointer \| null/);
});

test('SEENIT-DATA-011 un ajout n’écrit jamais null pour un champ absent', () => {
  const source = read('src/hooks/useShows.ts');
  const add = source.slice(source.indexOf('const normalizedShowData = normalizeTrackedMediaState(showData);'));
  assert.match(add.slice(0, 400), /if \(val !== undefined\) cleanData\[key\] = val;/, 'ajout : champ absent omis');
  assert.doesNotMatch(add.slice(0, 400), /val === undefined \? null : val/);
});
