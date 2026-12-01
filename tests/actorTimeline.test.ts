import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { ActorCredit } from '../src/features/people/actorCredits.ts';
import { actorCreditNotability, groupActorTimeline, inCinemaWindow, isSecondaryActorCredit, selectNotableActorCredits, sortActorTimeline } from '../src/features/people/actorTimeline.ts';

const credit = (id: number, extra: Partial<ActorCredit> = {}): ActorCredit => ({ id, media_type: 'movie', title: `Titre${id}`, release_date: '2010-05-01', ...extra });

test('SEENIT-UX-019 #958 la fiche acteur range sa filmographie en frise par année avec ses incontournables', () => {
  // Documentaires, émissions (talk-show, téléréalité, actualités) et apparitions « Lui-même » sont secondaires.
  assert.equal(isSecondaryActorCredit(credit(1, { genre_ids: [99] })), true, 'documentaire');
  assert.equal(isSecondaryActorCredit(credit(2, { media_type: 'tv', genre_ids: [10767] })), true, 'talk-show');
  assert.equal(isSecondaryActorCredit(credit(3, { media_type: 'tv', genre_ids: [10764] })), true, 'téléréalité');
  assert.equal(isSecondaryActorCredit(credit(4, { character: 'Himself' })), true);
  assert.equal(isSecondaryActorCredit(credit(5, { character: 'Lui-même' })), true);
  assert.equal(isSecondaryActorCredit(credit(6, { character: 'Elle-même (archives)' })), true);
  // Cas voisins : une fiction n'est jamais écartée pour son titre ou un rôle qui contient « self ».
  assert.equal(isSecondaryActorCredit(credit(7, { title: 'Documentaire', genre_ids: [18], character: 'Selfridge' })), false);
  assert.equal(isSecondaryActorCredit(credit(8, { media_type: 'tv', genre_ids: [18, 10765], character: 'Eleven' })), false);

  // Incontournable : premier rôle d'un titre connu et bien noté, plutôt qu'un petit rôle ou un titre confidentiel.
  const lead = credit(10, { order: 0, vote_count: 20000, vote_average: 8.1 });
  const cameo = credit(11, { order: 25, vote_count: 20000, vote_average: 8.1 });
  const obscure = credit(12, { order: 0, vote_count: 12, vote_average: 9.5 });
  const seriesLead = credit(13, { media_type: 'tv', first_air_date: '2016-07-15', release_date: undefined, episode_count: 34, vote_count: 9000, vote_average: 8.6 });
  const doc = credit(14, { genre_ids: [99], order: 0, vote_count: 20000, vote_average: 9 });
  const upcoming = credit(15, { release_date: '2027-03-01', order: 0, vote_count: 20000, vote_average: 9 });
  assert.ok(actorCreditNotability(lead) > actorCreditNotability(cameo));
  assert.ok(actorCreditNotability(lead) > actorCreditNotability(obscure));
  assert.equal(actorCreditNotability(doc), 0);
  const notable = selectNotableActorCredits([cameo, obscure, doc, upcoming, seriesLead, lead], '2026-12-01');
  assert.deepEqual(notable.map(item => item.id), [10, 13], 'ni documentaire, ni projet à venir, ni petit rôle');
  assert.equal(selectNotableActorCredits([lead, seriesLead], '2026-12-01', 1).length, 1);

  // Frise : du plus récent au plus ancien, une entrée par année, dates inconnues à la fin.
  const sorted = sortActorTimeline([credit(20, { release_date: '2012-01-01' }), credit(21, { release_date: '' }), credit(22, { release_date: '2019-06-01' }), credit(23, { media_type: 'tv', release_date: undefined, first_air_date: '2019-02-01' })]);
  assert.deepEqual(sorted.map(item => item.id), [22, 23, 20, 21]);
  assert.deepEqual(groupActorTimeline(sorted).map(group => [group.year, group.credits.length]), [['2019', 2], ['2012', 1], ['', 1]]);

  // La fiche branche la frise, le filtre « Docs et émissions » masqué par défaut et les incontournables.
  const profile = readFileSync(new URL('../src/components/MovieActorProfile.tsx', import.meta.url), 'utf8');
  assert.match(profile, /const \[showSecondary, setShowSecondary\] = useState\(false\)/);
  assert.match(profile, /aria-pressed=\{showSecondary\}/);
  assert.match(profile, /<h3>Incontournables<\/h3>/);
  // Retour terrain v1.4.357 : plus rien d'ancien au-dessus de la frise, seulement « N vus sur M » sous le nom.
  assert.doesNotMatch(profile, /Vus ensemble<\/h3>|À voir avec \{|actor-profile__ring|actor-profile__todo/);
  assert.match(profile, /className="actor-profile__stat"/);
  // Retour v1.4.357 : « Bientôt » ouvre la frise (pointillés), puis « Aujourd'hui » et les films à l'affiche.
  assert.doesNotMatch(profile, /<h3>Bientôt<\/h3>/);
  assert.match(profile, /className="actor-timeline__year is-future"/);
  assert.match(profile, /className="actor-timeline__now"/);
  // Revue #1119 : « Afficher plus » focalise le premier titre révélé, sans compter les cartes « Au cinéma ».
  assert.match(profile, /useRevealFocus<HTMLElement>\('\.actor-timeline__year:not\(\.is-cinema\) \.actor-profile__card'\)/);
  assert.match(profile, /isMovieAtCinema\(\{ \.\.\.result\.value, id: credit\.id, media_type: 'movie'/);
  assert.equal(inCinemaWindow('2026-11-12', '2026-12-01'), true);
  assert.equal(inCinemaWindow('2026-09-01', '2026-12-01'), false, 'au-delà de 75 jours');
  assert.equal(inCinemaWindow('2026-12-05', '2026-12-01'), false, 'pas encore sorti : reste dans À venir');
  assert.equal(inCinemaWindow(undefined, '2026-12-01'), false);
  // Revue #1119 : une sortie française tardive (sortie mondiale en juin) reste sondée sur 18 mois.
  assert.equal(inCinemaWindow('2026-06-01', '2026-12-01', 548), true);
  assert.match(profile, /inCinemaWindow\(credit\.release_date, today, CINEMA_PROBE_DAYS\)/);
  assert.match(profile, /className="actor-timeline"/);
  assert.match(profile, /const counted = \(credit: ActorCredit\) => !isSecondaryActorCredit\(credit\) \|\| seenKeys\.has\(actorCreditKey\(credit\)\)/);
  // Revue #1118 : une émission à venir reste accessible dans « Bientôt » quand « Docs et émissions » est actif.
  assert.match(profile, /partitionActorCredits\(candidates\.filter\(credit => counted\(credit\) \|\| \(showSecondary && upcoming\(credit\)\)\)/);
  assert.match(profile, /const secondaryCount = candidates\.filter\(isSecondaryActorCredit\)\.length/);
});
