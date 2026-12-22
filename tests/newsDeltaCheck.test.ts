import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  hasNewsWorthyChange,
  NEWS_DELTA_CHECK_INTERVAL_MS,
  pruneNewsDeltaChecks,
  selectNewsDeltaCandidates,
  type NewsDeltaShow,
} from '../src/features/news/newsDeltaCheck.ts';
import { newsEventId } from '../src/features/news/newsEventId.ts';

const now = 1_800_000_000_000;
const day = 24 * 60 * 60 * 1000;
const show = (id: string, extra: Partial<NewsDeltaShow> = {}): NewsDeltaShow => ({
  id, mediaType: 'tv', status: 'watching', tmdbId: Number(id), tmdbStatus: 'Returning Series', lastSyncedAt: now - 3 * day, totalEpisodes: 10,
  nextEpisodeToAir: { season_number: 2, episode_number: 1, air_date: '2027-03-01' }, ...extra,
});

test('SEENIT-NEWS-001 #437 une série suivie que la synchro ne relit pas est contrôlée au plus une fois par 12 h, la plus ancienne d’abord', () => {
  const shows = [
    show('1', { lastSyncedAt: now - 5 * day }),
    show('2', { lastSyncedAt: now - 1 * day }),
    show('3', { lastSyncedAt: now - 2 * 60 * 60 * 1000 }), // synchronisée il y a 2 h : rien à contrôler
    show('4', { status: 'dropped' }),
    show('5', { mediaType: 'movie' }),
    show('6', { tmdbStatus: undefined }), // jamais synchronisée : la synchro normale s'en charge
    show('7'),
    show('8', { tmdbStatus: 'Ended', lastSyncedAt: now - 20 * day }), // une série terminée peut être renouvelée
  ];
  const checks = { '2': now - 60 * 60 * 1000 };
  const picked = selectNewsDeltaCandidates(shows, new Set(['7']), checks, now).map(item => item.id);
  assert.deepEqual(picked, ['8', '1']);
  assert.deepEqual(selectNewsDeltaCandidates(shows, new Set(), {}, now, 1).map(item => item.id), ['8'], 'borne d’appels par passage');
  assert.equal(NEWS_DELTA_CHECK_INTERVAL_MS, 12 * 60 * 60 * 1000);
});

test('SEENIT-NEWS-001 #437 seule une fiche TMDB qui contredit la dernière synchro déclenche une resynchro ciblée', () => {
  const stored = show('1');
  assert.equal(hasNewsWorthyChange(stored, { status: 'Returning Series', number_of_episodes: 10, next_episode_to_air: { season_number: 2, episode_number: 1, air_date: '2027-03-01' } }), false);
  assert.equal(hasNewsWorthyChange(stored, { status: 'Canceled' }), true, 'annulation');
  assert.equal(hasNewsWorthyChange(show('2', { tmdbStatus: 'Ended', nextEpisodeToAir: null }), { status: 'Returning Series' }), true, 'renouvellement');
  assert.equal(hasNewsWorthyChange(stored, { next_episode_to_air: { season_number: 2, episode_number: 1, air_date: '2027-04-12' } }), true, 'date déplacée');
  assert.equal(hasNewsWorthyChange(show('3', { nextEpisodeToAir: null }), { next_episode_to_air: { season_number: 3, episode_number: 1, air_date: '2027-09-01' } }), true, 'nouvelle saison datée');
  assert.equal(hasNewsWorthyChange(stored, { number_of_episodes: 12 }), true, 'épisodes ajoutés');
  // Un champ absent ou une réponse vide ne prouve aucun changement.
  assert.equal(hasNewsWorthyChange(stored, {}), false);
  assert.equal(hasNewsWorthyChange(stored, null), false);
  assert.equal(hasNewsWorthyChange(stored, { next_episode_to_air: null, number_of_episodes: 0 }), false);
});

test('SEENIT-NEWS-001 #437 une même actualité garde le même document sur PWA et APK, et les contrôles locaux restent bornés', () => {
  assert.equal(newsEventId('NEW_SEASON', '1399', 'S9E1'), 'NEW_SEASON_1399_S9E1');
  assert.equal(newsEventId('CANCELED', '1399'), newsEventId('CANCELED', '1399'));
  assert.notEqual(newsEventId('NEW_SEASON', '1399', 'S9E1'), newsEventId('NEW_SEASON', '1399', 'S10E1'));
  assert.match(newsEventId('ENDED', 'a/b c'), /^[A-Za-z0-9_-]+$/, 'aucun « / » qui casserait le chemin Firestore');
  assert.deepEqual(pruneNewsDeltaChecks({ '1': now - day, '2': now - 40 * day, '9': now }, new Set(['1', '2']), now), { '1': now - day });

  const worker = readFileSync(new URL('../src/hooks/useDetailsSyncWorker.ts', import.meta.url), 'utf8');
  assert.match(worker, /if \(!forceAll\) tvShowsToSync\.push\(\.\.\.await \(await import\('\.\.\/features\/news\/newsDeltaSync'\)\)\.selectShowsWithNewsDelta\(userUid, shows, tvShowsToSync\)\)/);
  const events = readFileSync(new URL('../src/features/news/seriesNewsEvents.ts', import.meta.url), 'utf8');
  assert.match(worker, /\(await import\('\.\.\/features\/news\/seriesNewsEvents'\)\)\.recordSeriesNews\(/);
  assert.match(events, /setDoc\(doc\(db, 'users', userUid, 'news', newsEventId\('CANCELED'/);
  assert.match(events, /setDoc\(doc\(db, 'users', userUid, 'news', newsEventId\('ENDED'/);
  assert.match(events, /setDoc\(doc\(db, 'users', userUid, 'news', newsEventId\(newsType, String\(showId\), eventKey\)\), docData\)/);
  assert.doesNotMatch(events, /addDoc/);
});
