import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeSonarrEpisodes, sonarrUpcomingBySeason, withSonarrSeasons, SONARR_UNTITLED_EPISODE } from '../src/features/shows/sonarrUpcomingEpisodes.ts';
import type { ProgrammedItem } from '../src/features/downloads/programmedCalendar.ts';

const episode = (over: Partial<Extract<ProgrammedItem, { kind: 'episode' }>>): ProgrammedItem => ({ kind: 'episode', id: 1, seriesId: 7, seriesTitle: 'Série', season: 1, episode: 1, title: 'TBA', date: '2026-12-25', ...over });

test('SEENIT-DOWNLOAD-013 #908 la fiche reprend les épisodes datés de Sonarr de la série exacte (TMDB, sinon TVDB du pont), jamais par le titre', () => {
  const items: ProgrammedItem[] = [
    episode({ id: 1, tmdbId: 1399, season: 1, episode: 2, date: '2027-01-01' }),
    episode({ id: 2, tmdbId: 1399, season: 1, episode: 1, date: '2026-12-25' }),
    episode({ id: 3, tvdbId: 4242, season: 2, episode: 1, date: '2027-03-01T20:00:00Z' }),
    // Même titre, autre série : ignoré.
    episode({ id: 4, tmdbId: 999, seriesTitle: 'Série', season: 1, episode: 3 }),
    // TMDB ID Sonarr différent mais TVDB identique : une autre série, ignorée.
    episode({ id: 5, tmdbId: 1000, tvdbId: 4242, season: 1, episode: 4 }),
    // Sans date, ou spéciaux (saison 0) : ignorés.
    episode({ id: 6, tmdbId: 1399, season: 1, episode: 5, date: undefined }),
    episode({ id: 7, tmdbId: 1399, season: 0, episode: 1 }),
    { kind: 'movie', id: 8, tmdbId: 1399, title: 'Film', date: '2026-12-01' },
    // Déjà sorti et recherché (wanted/missing) : pas un épisode à venir, ignoré.
    episode({ id: 9, tmdbId: 1399, season: 1, episode: 6, date: '2026-11-01', wanted: true }),
  ];
  const bySeason = sonarrUpcomingBySeason(items, { tmdbId: 1399, tvdbId: 4242 });
  assert.deepEqual([...bySeason.keys()], [1, 2]);
  assert.deepEqual(bySeason.get(1)?.map(entry => [entry.episode_number, entry.air_date, entry.name, entry.seenitSource]), [[1, '2026-12-25', SONARR_UNTITLED_EPISODE, 'sonarr'], [2, '2027-01-01', SONARR_UNTITLED_EPISODE, 'sonarr']]);
  assert.equal(bySeason.get(2)?.[0].episode_number, 1);
  assert.match(String(bySeason.get(2)?.[0].air_date), /^2027-03-0[12]$/, 'jour local de la date Sonarr');
  assert.equal(sonarrUpcomingBySeason(items, { tmdbId: 5 }).size, 0, 'aucune série exacte, rien');
  assert.equal(sonarrUpcomingBySeason(null, { tmdbId: 1399 }).size, 0);
});

test('SEENIT-DOWNLOAD-013 #908 TMDB prime : Sonarr ne complète que les épisodes et saisons que TMDB n’a pas encore', () => {
  const sonarr = sonarrUpcomingBySeason([episode({ tmdbId: 1, season: 1, episode: 1 }), episode({ id: 2, tmdbId: 1, season: 1, episode: 2, date: '2027-01-01' }), episode({ id: 3, tmdbId: 1, season: 3, episode: 1, date: '2027-06-01' })], { tmdbId: 1 });
  const tmdbEpisodes = [{ episode_number: 1, name: 'Le vrai titre', air_date: '2026-12-24' }];
  const merged = mergeSonarrEpisodes(tmdbEpisodes, sonarr.get(1));
  assert.deepEqual(merged?.map(entry => [entry.episode_number, entry.name]), [[1, 'Le vrai titre'], [2, SONARR_UNTITLED_EPISODE]], 'l’épisode connu de TMDB garde ses données');
  assert.deepEqual(mergeSonarrEpisodes(null, sonarr.get(1))?.map(entry => entry.episode_number), [1, 2], 'saison vide chez TMDB : les épisodes Sonarr');
  assert.equal(mergeSonarrEpisodes(null, undefined), null, 'rien à afficher tant que rien n’est chargé');
  assert.equal(mergeSonarrEpisodes([{ episode_number: 1 }, { episode_number: 2 }], sonarr.get(1))?.some(entry => 'seenitSource' in entry), false, 'TMDB a tout publié : plus aucun épisode Sonarr');

  const seasons = withSonarrSeasons([{ season_number: 1, episode_count: 1 }, { season_number: 2, episode_count: 8 }], sonarr);
  assert.deepEqual(seasons.map(season => season.season_number), [1, 2, 3], 'saison seulement connue de Sonarr annoncée');
  assert.deepEqual(seasons[2], { season_number: 3, episode_count: 0, air_date: '2027-06-01', seenitSource: 'sonarr' });
  assert.equal(seasons[0].episode_count, 1, 'les comptes TMDB ne bougent pas');
});

test('SEENIT-DOWNLOAD-013 #908 la fiche série branche les épisodes Sonarr sous le réglage Téléchargements, sans toucher à la progression', () => {
  const view = readFileSync('src/screens/ShowDetailView.tsx', 'utf8');
  assert.match(view, /isSeries && downloadsEnabled \? sonarrUpcomingBySeason\(programmedItems, \{ tmdbId: Number\(effectiveTmdbId\), tvdbId: resolveCanonicalSeriesBridge\(effectiveTmdbId, tmdbDetails\)\?\.tvdbId \}\)/);
  assert.match(view, /const selectedEpisodes = selectedSeason \? episodesOf\(selectedSeason\.season_number\) : null;/);
  assert.match(view, /episodesOf=\{episodesOf\}/);
  assert.match(view, /if \(isSeries && downloadsEnabled\) void useArrSyncStore\.getState\(\)\.sync\(\{ maxAgeMs: 5 \* 60_000 \}\);/, 'fiche ouverte directement : le calendrier Sonarr est relu');
  assert.match(view, /seasons=\{tmdbSeasons\} show=\{show\}>/, 'la carte de progression reste sur les saisons TMDB');
});
