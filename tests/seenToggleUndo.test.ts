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

test('SEENIT-UX-006 #804 Annuler un film vu depuis la fiche efface aussi sa date de Vu', () => {
  const before = { ...base, mediaType: 'movie', status: 'plan_to_watch', isArchived: false, seenEpisodes: [], episodeRecords: {} } as unknown as Show;
  const patch = seenToggleUndoPatch(before);
  assert.equal(patch.status, 'plan_to_watch');
  assert.deepEqual(patch.episodeRecords, {}, 'aucun Vu fantôme daté ne reste après Annuler');
  assert.equal(patch.lastWatchedAt, null);

  // Les trois annulations de la fiche (épisode, saison, film) passent par le même état complet.
  const core = readFileSync('src/screens/ShowDetailScreenCore.tsx', 'utf8');
  assert.equal((core.match(/\.\.\.seenToggleUndoPatch\((?:previousShow|savedShow)\)/g) || []).length, 3);
  assert.match(core, /\.\.\.seenToggleUndoPatch\(savedShow\), seenEpisodes: [^\n]*isFavorite: savedShow\.isFavorite/, 'seul le film rétablit le favori qu’il a retiré');
  assert.doesNotMatch(core, /seenEpisodes: prevSeenEpisodes, episodeRecords: prevEpisodeRecords, lastWatchedAt/, 'plus d’annulation partielle sans statut');
});
