import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import type { Show } from '../src/types.ts';
import { resolveNextEpisodeToAir } from '../src/features/shows/nextAirPointer.ts';
import { hasSeasonReleaseDue } from '../src/features/shows/seasonProgressEvidence.ts';

// Retour terrain du 29/12 : « Harry Potter est absent […] j'ai vu épisode 1 et 2, je devrais avoir le 3 dans le calendrier ».
const dates = { 1: '2026-12-25', 2: '2026-12-25', 3: '2027-01-03', 4: '2027-01-10' };
const proof = (season: number, episode_air_dates: Record<string, string | null>) => ({ [String(season)]: {
  season_number: season, episode_count: Object.keys(episode_air_dates).length, known_episodes_in_season: Object.keys(episode_air_dates).length, last_season_number: season,
  season_total_unknown: false, last_known_episode_type: 'finale', last_known_episode_air_date: null, total_evidence_version: 5, total_checked_at: 1, episode_air_dates,
} });
const series = (overrides: Partial<Show> = {}): Show => ({
  id: 'hp', userId: 'u1', tmdbId: 224377, title: 'Série hebdomadaire', mediaType: 'tv', status: 'watching', isArchived: false, posterPath: null, backdropPath: null,
  createdAt: 0, updatedAt: 0, seenEpisodes: ['1x1', '1x2'], episodeRecords: {}, seasonProgress: proof(1, dates) as Show['seasonProgress'],
  nextEpisodeToAir: { season_number: 1, episode_number: 1, air_date: '2026-12-25', name: 'Le Survivant' }, nextEpisodeToWatch: null, ...overrides,
} as Show);
const code = (show: Show, today: string) => { const next = resolveNextEpisodeToAir(show, today); return next && `${next.season_number}x${next.episode_number}@${next.air_date}`; };

test('SEENIT-UX-014 #1237 un prochain épisode passé laisse la place à la prochaine date connue de la saison', () => {
  assert.equal(code(series(), '2026-12-29'), '1x3@2027-01-03');
  assert.equal(code(series({ seenEpisodes: ['S1E1', 's01e02'] }), '2026-12-25'), '1x3@2027-01-03', 'déjà vus le jour même');
  assert.equal(code(series({ seenEpisodes: ['1x1'] }), '2026-12-25'), '1x2@2026-12-25', 'le second épisode du jour reste à voir');
  assert.equal(code(series({ seenEpisodes: [] }), '2026-12-29'), '1x3@2027-01-03', 'un retard ne masque pas la prochaine sortie');
});

test('SEENIT-UX-014 #1237 le prochain épisode enregistré reste prioritaire, et rien n’est inventé', () => {
  const stored = series({ nextEpisodeToAir: { season_number: 1, episode_number: 3, air_date: '2027-01-04', name: 'Titre' } });
  assert.equal(code(stored, '2026-12-29'), '1x3@2027-01-04');
  assert.equal(resolveNextEpisodeToAir(stored, '2026-12-29')?.name, 'Titre');
  assert.equal(code(series(), '2027-01-11'), null, 'saison finie');
  assert.equal(code(series({ seasonProgress: proof(1, { 1: '2026-12-25', 3: null }) as Show['seasonProgress'] }), '2026-12-29'), null, 'épisode sans date');
  assert.equal(code(series({ seasonProgress: proof(0, { 1: '2027-01-03' }) as Show['seasonProgress'] }), '2026-12-29'), null, 'épisodes spéciaux ignorés');
  assert.equal(code(series({ seasonProgress: undefined }), '2026-12-29'), null);
});

test('SEENIT-UX-014 #1237 une série synchronisée le jour d’une sortie est relue une fois le lendemain', () => {
  const at = (value: string) => new Date(value).getTime();
  const show = series({ lastSyncedAt: at('2026-12-25T21:42:41') });
  assert.equal(hasSeasonReleaseDue(show, at('2026-12-25T23:59:00')), false);
  assert.equal(hasSeasonReleaseDue(show, at('2026-12-26T00:01:00')), true);
  assert.equal(hasSeasonReleaseDue({ ...show, lastSyncedAt: at('2026-12-26T00:01:00') }, at('2026-12-29T12:00:00')), false, 'jamais en boucle');
  assert.equal(hasSeasonReleaseDue({ ...show, nextEpisodeToAir: null }, at('2026-12-29T12:00:00')), false);
});

test('SEENIT-UX-014 #1237 la vraie sélection d’À venir et des rappels montre l’épisode 3', async () => {
  const bundle = await build({ entryPoints: ['src/components/cards/UpcomingShowCard.tsx'], bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'silent',
    plugins: [{ name: 'ports', setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => args.kind === 'entry-point' || /nextAirPointer|lib\/utils$/.test(args.path) ? undefined : { path: args.path, namespace: 'port' });
      builder.onLoad({ filter: /lib[\\/]utils\.ts$/ }, () => ({ contents: `export const cn=()=>'',getEpisodeRelativeAirDate=()=>'',getTodayStr=()=>'2026-12-29',getCalendarDaysDiff=d=>Math.round((Date.parse(d)-Date.parse('2026-12-29'))/864e5);` }));
      builder.onLoad({ filter: /.*/, namespace: 'port' }, () => ({ contents: 'module.exports=new Proxy({},{get:(_,key)=>key==="memo"?(value=>value):()=>null});' }));
    } }] });
  const { getUpcomingEpisodeInfo } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
  const upcoming = getUpcomingEpisodeInfo(series());
  assert.equal(`${upcoming.season_number}x${upcoming.episode_number}@${upcoming.air_date}`, '1x3@2027-01-03');
  assert.equal(getUpcomingEpisodeInfo(series({ isArchived: true })), null);
  assert.equal(getUpcomingEpisodeInfo(series({ status: 'dropped' })), null);
});
