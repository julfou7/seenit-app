import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seenToggleUndoPatch } from '../src/features/shows/seenToggleUndo.ts';
import type { Show } from '../src/types.ts';

const base = {
  id: 'show-1', userId: 'u', tmdbId: 1399, title: 'Série', mediaType: 'tv', posterPath: null, backdropPath: null,
  createdAt: 1, updatedAt: 1, isFavorite: true,
} as const;

test('SEENIT-UX-006 #804 Annuler après le dernier épisode vu depuis la fiche rétablit « En cours », la date et le prochain épisode', () => {
  const before = {
    ...base, status: 'watching', isArchived: false, seenEpisodes: ['1x1'], episodeRecords: { '1x1': { watchedAt: 10 } },
    lastWatchedAt: 10, nextEpisodeToWatch: { season_number: 1, episode_number: 2 },
  } as Show;
  // Le marquage du dernier épisode passe la série en « completed » et l'archive automatiquement.
  const patch = seenToggleUndoPatch(before);
  assert.equal(patch.status, 'watching', 'le statut est rétabli (#804 : il restait « completed »)');
  assert.deepEqual(patch.seenEpisodes, ['1x1']);
  assert.deepEqual(patch.episodeRecords, { '1x1': { watchedAt: 10 } });
  assert.equal(patch.lastWatchedAt, 10);
  assert.deepEqual(patch.nextEpisodeToWatch, { season_number: 1, episode_number: 2 });
  assert.equal(patch.isArchived, false);
  assert.equal('isFavorite' in patch, false, 'un favori changé avant Annuler n’est pas écrasé (épisode, saison)');
});

test('SEENIT-UX-006 #804 Annuler un film vu depuis la fiche efface aussi sa date de Vu, sans toucher au reste', () => {
  // Les annulations épisode et saison passent par l'état complet ; celle du film ne rétablit que ce que son Vu change.
  const core = readFileSync('src/screens/ShowDetailScreenCore.tsx', 'utf8');
  assert.equal((core.match(/\.\.\.seenToggleUndoPatch\(previousShow\)/g) || []).length, 2);
  assert.doesNotMatch(core, /seenEpisodes: prevSeenEpisodes, episodeRecords: prevEpisodeRecords, lastWatchedAt/, 'plus d’annulation partielle sans statut');
  const movieUndo = core.match(/if \(savedShow\.id\) await updateShow\(savedShow\.id, \{ seenEpisodes: savedShow\.seenEpisodes \|\| \(seen \? \['movie'\] : \[\]\)[^\n]*/)?.[0] || '';
  assert.match(movieUndo, /episodeRecords: savedShow\.episodeRecords \|\| \{\}/, 'aucun Vu fantôme daté ne reste après Annuler');
  assert.match(movieUndo, /lastWatchedAt: savedShow\.lastWatchedAt \?\? null/);
  assert.match(movieUndo, /status: savedShow\.status/);
  assert.match(movieUndo, /isFavorite: savedShow\.isFavorite/, 'le Vu du film retire le favori, Annuler le rétablit');
  assert.doesNotMatch(movieUndo, /isArchived|nextEpisodeToWatch|seenToggleUndoPatch/, 'un archivage fait entre-temps n’est pas annulé');
});
