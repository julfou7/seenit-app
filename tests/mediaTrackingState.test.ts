import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Show } from '../src/types.ts';
import {
  coerceProviderAirStatus,
  hasRecordedMediaProgress,
  isTrackingStatus,
  isExplicitPendingRewatch,
  normalizeTrackedMediaState,
  shouldNormalizeInitialTrackingState,
} from '../src/features/shows/mediaTrackingState.ts';

const useShowsSource = readFileSync(new URL('../src/hooks/useShows.ts', import.meta.url), 'utf8');
const showsStoreSource = readFileSync(new URL('../src/store/showsStore.ts', import.meta.url), 'utf8');

const base = {
  status: 'watching' as const,
  mediaType: 'tv' as const,
  seenEpisodes: [] as string[],
  episodeRecords: {},
  isFavorite: true,
  notificationsEnabled: true,
  isArchived: false,
  userRating: 8,
};

test('#93 normalise tout suivi sans progression vers plan_to_watch', () => {
  assert.equal(shouldNormalizeInitialTrackingState(base), true);
  assert.equal(normalizeTrackedMediaState(base).status, 'plan_to_watch');

  const movie = normalizeTrackedMediaState({ ...base, mediaType: 'movie' as const });
  assert.equal(movie.status, 'plan_to_watch');
});

test('#93 conserve watching dès qu’une progression existe', () => {
  const withSeenEpisode = { ...base, seenEpisodes: ['S01E01'] };
  assert.equal(hasRecordedMediaProgress(withSeenEpisode), true);
  assert.equal(normalizeTrackedMediaState(withSeenEpisode).status, 'watching');

  const withRecord = { ...base, episodeRecords: { S01E01: { watchedAt: 123 } } };
  assert.equal(hasRecordedMediaProgress(withRecord), true);
  assert.equal(normalizeTrackedMediaState(withRecord).status, 'watching');
});

test('#93 conserve le Revoir explicite avant S1E1', () => {
  const rewatch = {
    ...base,
    lastWatchedAt: 123,
    nextEpisodeToWatch: { season_number: 1, episode_number: 1 },
  };
  assert.equal(isExplicitPendingRewatch(rewatch), true);
  assert.equal(normalizeTrackedMediaState(rewatch).status, 'watching');
});

test('#93 préserve les intentions orthogonales et reste idempotent', () => {
  const once = normalizeTrackedMediaState(base);
  const twice = normalizeTrackedMediaState(once);

  assert.equal(once.status, 'plan_to_watch');
  assert.equal(once.isFavorite, true);
  assert.equal(once.notificationsEnabled, true);
  assert.equal(once.isArchived, false);
  assert.equal(once.userRating, 8);
  assert.deepEqual(twice, once);
});

test('#93 applique la même normalisation partagée aux créations, mises à jour et legacy', () => {
  const normalizerUses = useShowsSource.match(/normalizeTrackedMediaState/g) || [];
  assert.ok(normalizerUses.length >= 2, 'addShow et updateShow doivent partager le normaliseur');
  assert.match(useShowsSource, /shouldNormalizeInitialTrackingState/);
  assert.match(useShowsSource, /LEGACY_NORMALIZATION_BATCH_SIZE/);
});

test('SEENIT-DATA-009 un statut de diffusion TMDB dans status redevient un statut de suivi', () => {
  const legacy = (status: string, extra: Record<string, unknown> = {}) =>
    ({ ...base, seenEpisodes: ['1x1', '1x2'], totalEpisodes: 2, ...extra, status }) as unknown as Partial<Show> & Pick<Show, 'status'>;

  const upToDate = coerceProviderAirStatus(legacy('Ended'));
  assert.equal(upToDate.status, 'completed');
  assert.equal(upToDate.tmdbStatus, 'Ended');

  const behind = coerceProviderAirStatus(legacy('Canceled', { totalEpisodes: 10, nextEpisodeToWatch: { season_number: 1, episode_number: 3 } }));
  assert.equal(behind.status, 'watching');
  assert.equal(behind.tmdbStatus, 'Canceled');

  const noNext = coerceProviderAirStatus(legacy('Ended', { totalEpisodes: 0 }));
  assert.equal(noNext.status, 'completed');

  const keepsTmdb = coerceProviderAirStatus(legacy('Ended', { tmdbStatus: 'Returning Series' }));
  assert.equal(keepsTmdb.tmdbStatus, 'Returning Series');

  for (const status of ['watching', 'completed', 'plan_to_watch', 'dropped'] as const) {
    const media = { ...base, status };
    assert.equal(coerceProviderAirStatus(media), media, `${status} reste inchangé`);
    assert.equal(isTrackingStatus(status), true);
  }
  assert.equal(isTrackingStatus('Ended'), false);
  assert.equal(normalizeTrackedMediaState(legacy('Ended')).status, 'completed');

  // Lecture (fusion Firestore) et écriture (envoi groupé) passent toutes deux par la conversion.
  assert.match(showsStoreSource, /finalShows\.push\(coerceProviderAirStatus\(/);
  assert.match(showsStoreSource, /Object\.entries\(showDocumentData\(coerceProviderAirStatus\(show\)\)\)/);
});
