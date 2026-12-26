import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planToWatchReset } from '../src/features/shows/planToWatchReset.ts';

test('SEENIT-DATA-012 remettre dans À voir retire la progression et son historique ensemble', () => {
  const show = { status: 'watching' as const, isArchived: true, seenEpisodes: ['1x1', '1x2'],
    episodeRecords: { '1x1': { watchedAt: 1 }, '1x2': { watchedAt: 2, rating: 8 } }, pastViewings: { '1x1': [{ watchedAt: 0 }] } };
  const reset = planToWatchReset(show, 42);
  assert.deepEqual(reset.updates, { status: 'plan_to_watch', seenEpisodes: [], episodeRecords: {}, pastViewings: {}, isArchived: false, updatedAt: 42 });
  for (const key of Object.keys(reset.updates.episodeRecords)) assert.ok(reset.updates.seenEpisodes.includes(key));
  assert.deepEqual(reset.rollback, { status: 'watching', seenEpisodes: ['1x1', '1x2'], episodeRecords: show.episodeRecords, pastViewings: show.pastViewings, isArchived: true });
  const actor = readFileSync('src/components/MovieActorProfile.tsx', 'utf8');
  assert.doesNotMatch(actor, /status: 'plan_to_watch', seenEpisodes: \[\], isArchived: false/, 'plus de remise à zéro partielle');
  assert.equal(actor.match(/planToWatchReset\(current\)/g)?.length, 2);
});
