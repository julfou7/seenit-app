import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { celebrationHeadline, detectCompletionCelebration, episodeSeenToast } from '../src/features/shows/completionCelebration.ts';

const season2 = [
  { episode_number: 1, air_date: '2026-01-01' },
  { episode_number: 2, air_date: '2026-01-08' },
  { episode_number: 3, air_date: '2026-01-15' },
];
const base = { season: 2, wasSeen: false, seasonEpisodes: season2, today: '2026-11-14', nextEpisodeToWatch: { season_number: 3, episode_number: 1 }, seriesEnded: false };

test('#436 la fin réelle d’une saison célèbre exactement une fois', () => {
  const previousSeen = ['2x1', '2x2'];
  const nextSeen = new Set([...previousSeen, '2x3']);
  assert.deepEqual(detectCompletionCelebration({ ...base, previousSeen, nextSeen }), { kind: 'season', season: 2 });
  // Déjà complète avant (re-marquage) : rien.
  assert.equal(detectCompletionCelebration({ ...base, previousSeen: ['2x1', '2x2', '2x3'], nextSeen: new Set(['2x1', '2x2', '2x3']) }), null);
});

test('#436 aucun faux positif : épisode manquant, décochage, saison inconnue, épisode non diffusé', () => {
  // Le final est vu mais 2x1 manque encore.
  assert.equal(detectCompletionCelebration({ ...base, previousSeen: ['2x2'], nextSeen: new Set(['2x2', '2x3']) }), null);
  // Décocher ne célèbre jamais.
  assert.equal(detectCompletionCelebration({ ...base, wasSeen: true, previousSeen: ['2x1', '2x2', '2x3'], nextSeen: new Set(['2x1', '2x2']) }), null);
  // Liste d'épisodes inconnue : pas d'heuristique sur le numéro.
  assert.equal(detectCompletionCelebration({ ...base, seasonEpisodes: null, previousSeen: ['2x1', '2x2'], nextSeen: new Set(['2x1', '2x2', '2x3']) }), null);
  // Retour terrain du 23/11 (Singapura S01, 4 vus sur 6) : un épisode encore annoncé, daté ou non, bloque la célébration.
  const withFuture = [...season2, { episode_number: 4, air_date: '2026-12-01' }];
  assert.equal(detectCompletionCelebration({ ...base, seasonEpisodes: withFuture, previousSeen: ['2x1', '2x2'], nextSeen: new Set(['2x1', '2x2', '2x3']) }), null);
  const withUndated = [...season2, { episode_number: 4, air_date: null }];
  assert.equal(detectCompletionCelebration({ ...base, seasonEpisodes: withUndated, previousSeen: ['2x1', '2x2'], nextSeen: new Set(['2x1', '2x2', '2x3']) }), null);
  // Le jour où le dernier épisode est diffusé et vu, la saison est bien célébrée.
  assert.deepEqual(detectCompletionCelebration({ ...base, today: '2026-12-01', seasonEpisodes: withFuture, previousSeen: ['2x1', '2x2', '2x3'], nextSeen: new Set(['2x1', '2x2', '2x3', '2x4']) }), { kind: 'season', season: 2 });
  // Spéciaux (saison 0) exclus.
  assert.equal(detectCompletionCelebration({ ...base, season: 0, seasonEpisodes: [{ episode_number: 1, air_date: '2020-01-01' }], previousSeen: [], nextSeen: new Set(['0x1']) }), null);
});

test('#436 final absolu : série terminée seulement si plus rien à voir et série finie', () => {
  const previousSeen = ['2x1', '2x2'];
  const nextSeen = new Set([...previousSeen, '2x3']);
  assert.deepEqual(detectCompletionCelebration({ ...base, previousSeen, nextSeen, nextEpisodeToWatch: null, seriesEnded: true }), { kind: 'series' });
  // Plus rien à voir mais la série continue : fin de saison seulement.
  assert.deepEqual(detectCompletionCelebration({ ...base, previousSeen, nextSeen, nextEpisodeToWatch: null, seriesEnded: false }), { kind: 'season', season: 2 });
});

test('#1046 une seule confirmation : la fin de saison remplace le texte du toast « vu », branchée sur le marquage individuel uniquement', () => {
  assert.equal(episodeSeenToast({ title: 'Lupin', season: 3, episode: 7, celebration: null }), '« Lupin » S03 | E07 marqué comme vu !');
  assert.deepEqual(episodeSeenToast({ title: 'Lupin', season: 3, episode: 7, posterPath: '/p.jpg', celebration: { kind: 'season', season: 3 } }),
    { title: 'Lupin', subtitle: 'S03 | E07', action: 'Saison 3 terminée !', posterPath: '/p.jpg', celebration: 'season' });
  assert.equal(celebrationHeadline({ kind: 'series' }), 'Série terminée, bravo !');

  const core = readFileSync('src/screens/ShowDetailScreenCore.tsx', 'utf8');
  const toggleEpisode = core.slice(core.indexOf('const toggleEpisodeSeen'), core.indexOf('const toggleSeasonSeen'));
  const toggleSeason = core.slice(core.indexOf('const toggleSeasonSeen'), core.indexOf('const toggleSeasonSeen') + 4000);
  assert.match(toggleEpisode, /const celebration = detectCompletionCelebration\(\{ season, wasSeen,/);
  assert.match(toggleEpisode, /episodeSeenToast\(\{ title: showTitleStr, season, episode, posterPath: currentShow\.posterPath, celebration \}\)/);
  assert.doesNotMatch(toggleSeason, /celebrat/i, 'l’action de masse ne célèbre pas');
  // Plus de bandeau en haut de l'écran : un seul retour, à l'emplacement des toasts.
  assert.doesNotMatch(readFileSync('src/App.tsx', 'utf8'), /CompletionCelebration/);
  assert.equal(existsSync('src/components/CompletionCelebration.tsx'), false);
  const toast = readFileSync('src/components/ToastContainer.tsx', 'utf8');
  assert.match(toast, /const Celebrate = parsed\.celebration === 'series' \? Trophy : PartyPopper;/);
  assert.match(toast, /motion-safe:animate-bounce/, 'animation coupée par prefers-reduced-motion');
});

test('#1046 la carte Continuer fait sortir l’ancien épisode avant d’afficher le nouveau', () => {
  const css = readFileSync('src/components/cards/seriesEpisodeCard.css', 'utf8');
  const seconds = (value: string) => Number(value.replace('s', '')) * 1000;
  const [, outDuration] = css.match(/\.series-8f__ghost \{[^}]*animation:srOut ([\d.]+s)/) || [];
  const [, inDuration, inDelay] = css.match(/\.series-8f__incoming \{ animation:srIn ([\d.]+s) ([\d.]+s) both; \}/) || [];
  assert.ok(outDuration && inDuration && inDelay, 'animations trouvées');
  assert.ok(seconds(inDelay) >= seconds(outDuration), 'le nouvel épisode entre après la sortie de l’ancien');
  const advance = Number(readFileSync('src/features/watchlist/watchFeedback.ts', 'utf8').match(/WATCH_ADVANCE_MS = (\d+)/)?.[1]);
  assert.ok(advance >= seconds(inDelay) + seconds(inDuration), 'la phase dure le temps des deux animations');
});
