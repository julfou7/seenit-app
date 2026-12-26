import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { PastViewing, Show } from '../src/types.ts';
import { addManualViewing, archiveViewings, isSettledPlay, pastViewingEntries, redateViewing, removeViewing, withSyncedPlay } from '../src/features/history/pastViewings.ts';
import { isPlexEpisodeAlreadyWatched } from '../src/features/plex/plexIdentity.ts';
import { mergePlexProgressMutation } from '../src/features/plex/plexProgressMerge.ts';
import { buildYearHeadline } from '../src/features/profile/profileYearRecap.ts';
import { buildProfileYearStats, collectProfileViewings, countUndatedProfileViewings } from '../src/features/profile/profileYearStats.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const FIRST = new Date(2026, 1, 10, 21).getTime(), SECOND = new Date(2026, 6, 4, 21).getTime();
const film = (extra: Partial<Show> = {}): Show => ({
  id: 'film', userId: 'u', tmdbId: 603, title: 'Matrix', mediaType: 'movie', posterPath: null, backdropPath: null, status: 'completed', isArchived: false,
  createdAt: 1, updatedAt: 1, lastWatchedAt: FIRST, seenEpisodes: ['movie'],
  episodeRecords: { movie: { watchedAt: FIRST, watchedTimeKnown: true, source: 'plex', plexImported: true, runtime: 136, rating: 9 } }, ...extra,
});
const past = (show: Pick<Show, 'pastViewings'>, key = 'movie') => (show.pastViewings?.[key] || []).filter(viewing => !viewing.removed).map(viewing => viewing.watchedAt);

test('SEENIT-PROFILE-008 une lecture synchronisée d’un titre déjà vu ajoute un visionnage, sauf si c’est la même séance', () => {
  const replayed = withSyncedPlay(film(), 'movie', SECOND, 'jellyfin')!;
  assert.deepEqual(replayed.episodeRecords.movie, { watchedAt: SECOND, watchedTimeKnown: true, source: 'jellyfin', plexImported: false, runtime: 136, rating: 9 }, 'note et durée gardées ; Plex ne possède plus ce Vu');
  assert.deepEqual(replayed.pastViewings, { movie: [{ watchedAt: FIRST, watchedTimeKnown: true, source: 'plex', runtime: 136 }] });
  assert.equal(replayed.lastWatchedAt, SECOND);
  for (const known of [SECOND, FIRST, SECOND + 11 * HOUR, FIRST - 11 * HOUR]) assert.equal(withSyncedPlay(replayed, 'movie', known, 'plex', true), null, 'déjà connue');
  assert.equal(withSyncedPlay(film(), 'movie', null, 'plex', true), null, 'sans date prouvée');

  // Vu marqué à la main le lendemain : la lecture de la veille est ce visionnage, pas un second.
  const marked = film({ episodeRecords: { movie: { watchedAt: FIRST, source: 'seenit' } } });
  assert.equal(withSyncedPlay(marked, 'movie', FIRST - 20 * HOUR, 'plex', true), null);
  assert.ok(withSyncedPlay(marked, 'movie', SECOND, 'plex'), 'une lecture plus récente en est un');
  // Jour connu sans heure (midi) : la lecture du même soir reste la même séance.
  const dayOnly = film({ episodeRecords: { movie: { watchedAt: new Date(2026, 1, 10, 12).getTime(), watchedTimeKnown: false, source: 'seenit' } } });
  assert.equal(withSyncedPlay(dayOnly, 'movie', new Date(2026, 1, 11, 1).getTime(), 'plex'), null);
  // Lecture plus ancienne : seulement entre deux lignes d'historique Plex.
  assert.deepEqual(past(withSyncedPlay(film(), 'movie', FIRST - 30 * DAY, 'plex', true)!), [FIRST - 30 * DAY]);
  assert.equal(withSyncedPlay(film(), 'movie', FIRST - 30 * DAY, 'jellyfin'), null);
});

test('SEENIT-PROFILE-008 ajouter, redater et retirer un visionnage à la main ; une lecture retirée ne revient pas', () => {
  const now = SECOND;
  const added = { ...film(), ...addManualViewing(film(), 'movie', now) };
  assert.deepEqual([added.episodeRecords.movie.watchedAt, added.episodeRecords.movie.source, past(added)], [now, 'seenit', [FIRST]]);

  const earlier = { ...added, ...redateViewing(added, 'movie', null, FIRST - DAY * 5, false)! };
  assert.deepEqual([earlier.episodeRecords.movie.watchedAt, earlier.episodeRecords.movie.plexImported, past(earlier)], [FIRST, false, [FIRST - DAY * 5]], 'le plus récent reste le visionnage courant');
  const moved = { ...added, ...redateViewing(added, 'movie', FIRST, FIRST - DAY * 9, true)! };
  assert.equal(withSyncedPlay(moved, 'movie', FIRST, 'plex', true), null, 'la date Plex corrigée ne revient pas');

  const withoutPast = { ...added, ...removeViewing(added, 'movie', FIRST)! };
  assert.deepEqual([withoutPast.episodeRecords.movie.watchedAt, past(withoutPast)], [now, []]);
  assert.equal(withSyncedPlay({ ...withoutPast, episodeRecords: { movie: { watchedAt: now, source: 'plex' } } }, 'movie', FIRST, 'plex', true), null, 'retirée puis relue par la synchro complète');
  const withoutLatest = { ...added, ...removeViewing(added, 'movie', null)! };
  assert.deepEqual([withoutLatest.episodeRecords.movie.watchedAt, past(withoutLatest)], [FIRST, []], 'le précédent redevient le visionnage courant');
  assert.equal(removeViewing(film(), 'movie', null), null, 'le seul visionnage : c’est « Marquer non vu »');
  for (const show of [added, earlier, moved, withoutPast, withoutLatest]) assert.equal(JSON.stringify(Object.values({ ...show.episodeRecords.movie })).includes('null'), false);
  for (const patch of [addManualViewing(film({ episodeRecords: {} }), 'movie', now), redateViewing(film({ episodeRecords: {} }), 'movie', null, now, true)!]) {
    assert.equal(Object.values(patch.episodeRecords.movie).includes(undefined), false, 'Firestore refuse undefined');
    for (const viewing of patch.pastViewings?.movie || []) assert.equal(Object.values(viewing).includes(undefined), false);
  }
});

test('SEENIT-PROFILE-008 « Revoir la série » garde les visionnages faits et attend une vraie nouvelle lecture', () => {
  const show = film({ id: 'serie', mediaType: 'tv', seenEpisodes: ['1x1', 'S01E02'], episodeRecords: { '1x1': { watchedAt: FIRST, watchedTimeKnown: true, source: 'plex', episodeTitle: 'Pilote' }, S01E02: { watchedAt: FIRST + HOUR, source: 'seenit' }, '1x9': { watchedAt: 5 } } });
  const restarted: Show = { ...show, pastViewings: archiveViewings(show), seenEpisodes: [], episodeRecords: {}, status: 'watching' };
  assert.deepEqual(pastViewingEntries(restarted).map(({ key, viewing }) => [key, viewing.watchedAt]), [['1x1', FIRST], ['1x2', FIRST + HOUR]], 'jamais un enregistrement orphelin');
  assert.equal(isPlexEpisodeAlreadyWatched(restarted, 1, 1), false, 'la progression repart bien de zéro');
  assert.equal(isSettledPlay(restarted, '1x1', FIRST), true, 'l’ancienne lecture ne remet pas l’épisode vu');
  assert.equal(isSettledPlay(restarted, '1x1', null), true);
  assert.equal(isSettledPlay(restarted, '1x1', SECOND), false, 'une nouvelle lecture, si');
  assert.equal(isSettledPlay(film({ seenEpisodes: [], episodeRecords: {} }), 'movie', FIRST), false, 'sans visionnage passé, rien ne change');
  assert.equal(collectProfileViewings([restarted]).length, 2);
  assert.match(readFileSync('src/screens/ShowDetailScreenCore.tsx', 'utf8'), /seenEpisodes: \[\], episodeRecords: \{\}, pastViewings: archiveViewings\(show\)/);
});

test('SEENIT-PROFILE-008 un film revu compte deux fois en temps et une fois en nombre de films', () => {
  const show = withSyncedPlay(film(), 'movie', SECOND, 'plex')!;
  const viewings = collectProfileViewings([show]);
  const stats = buildProfileYearStats(viewings, 2026, new Date(2026, 11, 26).getTime());
  assert.deepEqual([stats.minutes, stats.films, stats.months[1], stats.months[6], stats.monthFilms[1], stats.monthFilms[6]], [272, 1, 136, 136, 1, 1]);
  assert.match(buildYearHeadline(viewings, 2026).summary, /· 1 film ·/);
  const undated: PastViewing = { watchedAt: FIRST, undated: true };
  const partial = { ...show, pastViewings: { movie: [undated] } };
  assert.equal(collectProfileViewings([partial]).length, 1, 'une date de fiche ne se compte pas');
  assert.equal(countUndatedProfileViewings([partial]), 1);
});

test('SEENIT-PROFILE-008 la fusion n’écrit que les visionnages ajoutés par la synchro', () => {
  const baseline = film({ pastViewings: { a: [{ watchedAt: 1 }] } });
  const candidate = withSyncedPlay(baseline, 'movie', SECOND, 'plex')!;
  const current = { ...baseline, pastViewings: { a: [{ watchedAt: 2 }] } };
  assert.deepEqual(mergePlexProgressMutation(current, baseline, candidate).pastViewings, { a: [{ watchedAt: 2 }], movie: candidate.pastViewings!.movie });
  assert.equal('pastViewings' in mergePlexProgressMutation(film(), film(), film()), false, 'aucun champ vide ajouté aux fiches');
});
