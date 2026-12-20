import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { averageRating, reliableEpisodeRatings, reliableTitleRating, episodeRank, formatClock, planEpisodes, planMovieEnd, formatRatingChange, seasonAverageLabel, seasonAverages, seasonAveragesView, seasonRatingChange, seasonSegmentStates, settleSeenToggle, upcomingEpisodeLabel } from '../src/features/shows/detailPlanning.ts';
import { buildVerifiedSimilar, directedMovies, movieIdsFromCredits, similarReasonFor } from '../src/features/shows/similarReasons.ts';

test('SEENIT-UX-019 calcule « Fin à » et la soirée sans inventer de durée', () => {
  assert.equal(formatClock(21 * 60 + 40 + 166), '00:26', 'un film de 2 h 46 lancé à 21:40 finit à 00:26');
  const late = planMovieEnd(21 * 60 + 40, 166)!;
  assert.equal(late.end, '00:26');
  assert.equal(late.afterMidnight, 26);
  assert.equal(late.beforeMidnight, 0);
  assert.ok(late.midnightPercent !== null && Math.abs(late.midnightPercent - 70) < 0.01, 'minuit est à 140 min sur une fenêtre de 200');
  const early = planMovieEnd(18 * 60, 100)!;
  assert.equal(early.afterMidnight, 0);
  assert.equal(early.beforeMidnight, 260);
  assert.equal(early.midnightPercent, null, 'minuit hors fenêtre : pas de repère');
  assert.equal(planMovieEnd(20 * 60, 0), null, 'durée inconnue : pas de carte');

  const episodes = [{ runtime: 47 }, { runtime: 47 }, { runtime: null }, { runtime: 47 }];
  const evening = planEpisodes(23 * 60, episodes, episode => episode.runtime);
  assert.deepEqual(evening.plan.map(entry => entry.end), ['23:47', '00:34'], 'la soirée s’arrête au premier épisode sans durée');
  assert.equal(evening.beforeMidnight, 1);
  assert.equal(planEpisodes(20 * 60, episodes.slice(0, 2).concat(episodes[3]), episode => episode.runtime, 2).plan.length, 2, 'au plus la limite demandée');
});

test('SEENIT-UX-019 moyennes de saison et rang à partir des seules notes TMDB connues', () => {
  assert.deepEqual(seasonAverages([{ season_number: 0, vote_average: 9 }, { season_number: 2, vote_average: 8.2 }, { season_number: 1, vote_average: 7.9 }, { season_number: 3, vote_average: 0 }]), [{ season: 1, average: 7.9 }, { season: 2, average: 8.2 }], 'saison 0 et notes absentes exclues, ordre des saisons');
  assert.equal(averageRating([8, 9, 0, undefined, 'x']), 8.5);
  assert.equal(averageRating([0, null]), null);
  assert.deepEqual(episodeRank([8.4, 9.6, 9.1, 0], 9.6), { rank: 1, total: 3 }, 'meilleure note de la saison');
  assert.deepEqual(episodeRank([8.4, 9.6, 9.1], 8.4), { rank: 3, total: 3 });
  assert.equal(episodeRank([8.4], 0), null, 'épisode non noté : pas de rang');
  // Retour v1.4.300 (Le Gang des souris vertes) : deux épisodes notés 10 par une poignée de votes ne font pas une « moyenne 10,0 ».
  assert.deepEqual(reliableEpisodeRatings([{ vote_average: 10, vote_count: 2 }, { vote_average: 10, vote_count: 1 }, { vote_average: 0, vote_count: 0 }]), [0, 0, 0]);
  assert.equal(averageRating(reliableEpisodeRatings([{ vote_average: 10, vote_count: 2 }, { vote_average: 0, vote_count: 0 }])), null);
  assert.deepEqual(reliableEpisodeRatings([{ vote_average: 8.4, vote_count: 12 }, { vote_average: 7 }, { vote_average: 9, vote_count: 2 }]), [8.4, 7, 0], 'sans vote_count connu, la note reste');
  const seasonPanel = readFileSync(new URL('../src/screens/mediaDetail/seriesSections.tsx', import.meta.url), 'utf8');
  assert.match(seasonPanel, /const mean = episodes \? averageRating\(ratings\) : \(season\.vote_average/);
  // Retour terrain du 18/11 : la carte saison ne répète plus les notes d'épisode (elles vivent sur la fiche épisode).
  assert.doesNotMatch(seasonPanel, /ratingBarHeight|h-10 flex items-end|key=\{`bar-/);
  // Retour v1.4.301 : « notes insuffisantes » à la place de la moyenne, et la note du titre en haut de fiche suit la même règle.
  assert.match(seasonPanel, /<span className="text-\[12px\] text-zinc-500">notes insuffisantes<\/span>/);
  assert.deepEqual(reliableTitleRating(10, 2), { value: null, insufficient: true });
  assert.deepEqual(reliableTitleRating(7.8, 1200), { value: 7.8, insufficient: false });
  assert.deepEqual(reliableTitleRating(7.8, undefined), { value: 7.8, insufficient: false }, 'sans nombre de votes connu, la note reste');
  assert.deepEqual(reliableTitleRating(0, 0), { value: null, insufficient: false }, 'sans note, rien');
  const view = readFileSync(new URL('../src/screens/ShowDetailView.tsx', import.meta.url), 'utf8');
  assert.match(view, /reliableTitleRating\(tmdbDetails\?\.vote_average, tmdbDetails\?\.vote_count\)/);
  assert.match(view, /\{titleRating\.insufficient && <DetailChip className="text-zinc-400">Notes TMDB insuffisantes<\/DetailChip>\}/);
});

test('retour terrain du 18/11 : à 2 ou 3 saisons, la moyenne vit dans la tuile de saison ; courbe à partir de 4 saisons notées', () => {
  assert.equal(seasonAveragesView(1, 1), 'none', 'une seule saison : la saison dit sa moyenne');
  assert.equal(seasonAveragesView(2, 2), 'tiles');
  assert.equal(seasonAveragesView(3, 0), 'tiles', 'les tuiles restent les pastilles de saison, même sans note');
  assert.equal(seasonAveragesView(4, 4), 'chart');
  assert.equal(seasonAveragesView(6, 3), 'none', 'quatre saisons ou plus mais moins de quatre notées : pas de courbe à trois points');
  const sections = readFileSync(new URL('../src/screens/mediaDetail/seriesSections.tsx', import.meta.url), 'utf8');
  // « Autant fusionner les deux » : la pastille devient la tuile (nom et année, note colorée, écart, avancement).
  const pills = sections.slice(sections.indexOf('export function SeasonPills'), sections.indexOf('export function SeasonPanel'));
  assert.match(pills, /const tiles = Boolean\(averages\) && seasons\.length <= 3;/);
  assert.match(pills, /\{seasonAverageLabel\(\{ season: season\.season_number, average: 0, year: season\.air_date\?\.slice\(0, 4\) \}, seasons\.length\)\}/);
  // Retour suivant (« trop de couleurs ») : note en blanc et étoile or ; évolution en % colorée ; segments des cartes ;
  // saison vue : anneau Vu en haut à droite et « Vue » au bout des segments.
  assert.doesNotMatch(pills, /RATING_TONE_TEXT|ratingTone/, 'plus de note colorée par niveau dans la tuile');
  assert.match(pills, /text-white"><span className="text-\[#E5A93D\]">★<\/span> \{formatRating\(entry\.average\)\}/);
  assert.match(pills, /change && change > 0 \? 'text-emerald-400' : 'text-rose-400'\)\}>\{change \? formatRatingChange\(change\) : ''\}<\/span>/, 'évolution colorée, rangée réservée même vide (alignement à 3 saisons)');
  // « Mets le logo à la place du Vue, ça fait doublon » : l'anneau Vu seul, au bout des segments.
  assert.match(pills, /\{complete && <SeenItRing size=\{16\} className="shrink-0" \/>\}/);
  assert.doesNotMatch(pills, />Vue<\/span>/);
  assert.match(pills, /data-season-segments/);
  assert.equal(seasonRatingChange(8.1, 7.5), 8);
  assert.equal(seasonRatingChange(5.9, 8.1), -27);
  assert.equal(seasonRatingChange(8.02, 8), null, 'écart arrondi à 0 % : rien');
  assert.equal(seasonRatingChange(8, 0), null, 'saison précédente sans note : rien');
  assert.equal(formatRatingChange(8), '+8 %');
  assert.equal(formatRatingChange(-27), '−27 %');
  assert.deepEqual(seasonSegmentStates({ season: 2, count: 6, seenKeys: ['2x1', '2x2', '1x3'], nextKey: '2x3', episodes: [{ episode_number: 5, air_date: '2026-11-29' }, { episode_number: 6, air_date: '2026-12-06' }], seasonFuture: false, today: '2026-11-18' }), ['seen', 'seen', 'current', 'unseen', 'future', 'future']);
  assert.deepEqual(seasonSegmentStates({ season: 3, count: 0, seenKeys: [], nextKey: null, episodes: null, seasonFuture: true, today: '2026-11-18' }), ['future'], 'saison annoncée sans épisodes : un segment à venir');
  assert.match(pills, /\{future \? 'Bientôt' : 'Pas de note'\}/);
  assert.doesNotMatch(sections.slice(sections.indexOf('export function SeasonAverageChart'), sections.indexOf('export function SeasonPills')), /seasonAverageLabel|data-season-delta/, 'la courbe ne porte plus de tuiles');
  // Nom entier et année à deux tuiles, forme courte à trois ; l'année seulement si TMDB la donne.
  assert.deepEqual(seasonAverages([{ season_number: 1, vote_average: 7.5, air_date: '2025-03-02' }, { season_number: 2, vote_average: 8.1, air_date: null }]), [{ season: 1, average: 7.5, year: '2025' }, { season: 2, average: 8.1 }]);
  assert.equal(seasonAverageLabel({ season: 1, average: 7.5, year: '2025' }, 2), 'Saison 1 (2025)');
  assert.equal(seasonAverageLabel({ season: 2, average: 8.1 }, 2), 'Saison 2');
  assert.equal(seasonAverageLabel({ season: 3, average: 6, year: '2026' }, 3), 'S3 (2026)');
  assert.match(readFileSync(new URL('../src/screens/mediaDetail/episodeSections.tsx', import.meta.url), 'utf8'), /const TONE_TEXT = RATING_TONE_TEXT;/);
  const view = readFileSync(new URL('../src/screens/ShowDetailView.tsx', import.meta.url), 'utf8');
  assert.match(view, /const averagesView = seasonAveragesView\(tmdbSeasons\.length, averages\.length\);/);
  assert.match(view, /\{averagesView === 'chart' && <SeasonAverageChart averages=\{averages\} \/>\}/);
  assert.match(view, /<SeasonPills seasons=\{seasons\} averages=\{averagesView === 'tiles' \? averages : undefined\}/);
  // La saison ne répète pas une moyenne déjà affichée au-dessus ; elle la garde quand la saison n'y figure pas.
  assert.match(view, /averageShownAbove=\{averagesView !== 'none' && averages\.some\(entry => entry\.season === selectedSeason\.season_number\)\}/);
  assert.match(sections, /const showMean = !averageShownAbove;/);
  assert.match(sections, /\{showMean && \(mean !== null/);
  // Saison sans carte, bande-annonce en petite pastille (cible 44 px), « Tout marquer vu » en texte seul (plus d'anneau).
  const panel = sections.slice(sections.indexOf('export function SeasonPanel'));
  assert.doesNotMatch(panel, /<DetailCard|<SeenItRing/);
  assert.match(panel, /data-season-trailer className="shrink-0 min-h-11 inline-flex items-center"><span className="inline-flex h-7 /);
  assert.match(panel, /className="self-end min-h-11 px-3 text-\[13px\] font-bold text-\[#F2C36B\] active:opacity-80">\{fullyWatched \? 'Tout marquer non vu' : 'Tout marquer vu'\}<\/button>/);
  // Lignes à plat de même hauteur, séparées par un filet ; titre et infos sur une ligne chacun.
  assert.match(panel, /'flex items-center gap-2 h-\[62px\] pl-1 pr-1\.5 cursor-pointer border-b border-white\/\[0\.07\] last:border-b-0'/);
  assert.doesNotMatch(panel, /seenit-episode--upcoming|line-clamp-2|repeating-linear-gradient/);
  assert.match(panel, /text-\[14px\] leading-\[1\.35\] font-bold truncate/);
  // À venir : le délai dans la ligne d'infos jusqu'à 7 jours, puis la date ; plus de délai à droite.
  // Retour suivant (« les minutes sur les non vus, dans X jours sur les à venir : pas cohérent ») : code · durée partout,
  // puis la date de sortie d'un épisode à venir ; plus de délai relatif, et le code reste en or, sorti ou pas.
  assert.match(panel, /const release = !aired && episode\.air_date \? new Date\(/);
  assert.match(panel, /<>\{runtime\} min\{release \? <span data-episode-release className="font-bold text-sky-300"> · <span className="max-\[379px\]:hidden">/);
  assert.doesNotMatch(panel, /const until =|upcomingEpisodeLabel|text-sky-300'\)\}>\{episodeCode/);
});

const director = { name: 'Denis Villeneuve', movieIds: new Set([335984, 329865]) };
const lead = { name: 'Timothée Chalamet', movieIds: new Set([157336]) };
const evidence = { director, leadActors: [lead], mainGenre: { id: 878, name: 'Science-fiction' } };

test('SEENIT-RELATION-001 ne propose un similaire qu’avec une raison prouvée par TMDB', () => {
  assert.deepEqual(similarReasonFor({ id: 335984, genre_ids: [878] }, evidence), { kind: 'director', reason: 'Même réalisateur · Denis Villeneuve' }, 'le réalisateur l’emporte sur le genre');
  assert.deepEqual(similarReasonFor({ id: 157336, genre_ids: [878] }, evidence), { kind: 'actor', reason: 'Avec Timothée Chalamet' });
  assert.deepEqual(similarReasonFor({ id: 1, genre_ids: [878] }, evidence), { kind: 'genre', reason: 'Même genre · Science-fiction' });
  assert.equal(similarReasonFor({ id: 2, genre_ids: [18] }, evidence), null, 'sans raison, pas de carte');

  const recommendations = [
    { id: 872585, title: 'Oppenheimer', poster_path: '/o.jpg', genre_ids: [18] },
    { id: 157336, title: 'Interstellar', poster_path: '/i.jpg', genre_ids: [878] },
    { id: 1, title: 'SF', poster_path: '/s.jpg', genre_ids: [878] },
    { id: 438631, title: 'Dune', poster_path: '/d.jpg', genre_ids: [878] },
    { id: 3, title: 'Sans affiche', poster_path: null, genre_ids: [878] },
    { id: 4, title: 'Adulte', poster_path: '/a.jpg', genre_ids: [878], adult: true },
    { id: 5, name: 'Une série', poster_path: '/t.jpg', genre_ids: [878], media_type: 'tv' },
  ];
  const directorFilms = [{ id: 335984, title: 'Blade Runner 2049', poster_path: '/b.jpg', genre_ids: [878] }, { id: 157336, title: 'Doublon', poster_path: '/i.jpg' }];
  const result = buildVerifiedSimilar(693134, recommendations, directorFilms, evidence, new Set([438631]));
  assert.deepEqual(result.map(entry => entry.candidate.id), [335984, 157336, 1], 'réalisateur > acteur > genre ; collection, sans affiche, adulte, série et sans raison écartés');
  assert.deepEqual(result.map(entry => entry.kind), ['director', 'actor', 'genre']);
  assert.equal(buildVerifiedSimilar(693134, [{ id: 693134, poster_path: '/x.jpg', genre_ids: [878] }], [], evidence).length, 0, 'jamais le film courant');
  assert.equal(buildVerifiedSimilar(693134, recommendations, [], evidence, new Set(), 1).length, 1, 'borné');
});

test('SEENIT-RELATION-001 rapproche par identifiant TMDB seulement, jamais par titre ou année', () => {
  const credits = { crew: [{ id: 10, job: 'Director', title: 'A', release_date: '2010-01-01', poster_path: '/a.jpg', popularity: 1 }, { id: 11, job: 'Writer', title: 'B', release_date: '2011-01-01', poster_path: '/b.jpg' }, { id: 12, job: 'Director', title: 'C', release_date: '2999-01-01', poster_path: '/c.jpg' }, { id: 13, job: 'Director', title: 'D', release_date: '2012-01-01', poster_path: '/d.jpg', popularity: 9, media_type: 'tv' }], cast: [{ id: 20 }, { id: 21, media_type: 'tv' }] };
  assert.deepEqual(directedMovies(credits, '2026-11-03').map(movie => movie.id), [10], 'réalisés, sortis, films seulement');
  assert.deepEqual([...movieIdsFromCredits(credits, 'cast')], [20]);
  assert.deepEqual([...movieIdsFromCredits(credits, 'director')], [10, 12]);
  const sameTitle = buildVerifiedSimilar(1, [{ id: 99, title: 'Dune', poster_path: '/x.jpg', genre_ids: [18] }], [], { director: { name: 'X', movieIds: new Set([7]) }, leadActors: [], mainGenre: { id: 878, name: 'SF' } });
  assert.equal(sameTitle.length, 0, 'un titre identique ne crée aucune raison');
  const source = readFileSync('src/features/shows/similarReasons.ts', 'utf8');
  const decision = source.slice(source.indexOf('export function similarReasonFor'), source.indexOf('type CreditEntry'));
  assert.ok(decision.length > 200);
  assert.doesNotMatch(decision, /\.title|release_date|toLowerCase|localeCompare/, 'la décision ne lit ni titre, ni année');
  assert.match(decision, /movieIds\.has\(id\)/, 'personnes rapprochées par ID TMDB de film');
  assert.match(decision, /genre_ids \|\| \[\]\)\.includes\(evidence\.mainGenre\.id\)/, 'genre rapproché par ID TMDB');
});

test('SEENIT-UX-019 le smoke monte les vraies fiches et vérifie leurs parcours', () => {
  const smoke = readFileSync('scripts/pwa-browser-smoke.cjs', 'utf8');
  assert.match(smoke, /\['mediaDetail', client => testMediaDetailHarness\(client\)\]/);
  assert.match(smoke, /await buildMediaDetailHarness\(root\)/);
  const harness = readFileSync('scripts/media-detail-browser-checks.cjs', 'utf8');
  for (const step of ['film : un seul bouton Suivre et une seule tuile diffuseur, ta plateforme avant Plex (#859, 08/11)', 'film suivi : le bouton devient Marquer vu (#859)', 'film vu : logo Vu de SeenIt, plus de « Vu · annuler », plus d’heure de fin', 'anneau Vu dessiné par le compositeur, sans atténuation (#859)', 'anneau Vu final net après l’animation (#859)', 'Fin à épuré : ni « il est », ni « Fini … avant minuit » (#857)', 'note et âge au-dessus de Marquer vu (#857)', 'série : note et âge au-dessus de la progression (#857)', 'bande-annonce en bouton entier, comme la série (#857)', 'bouton Vu des lignes = celui de l’Accueil, anneau animé (#857)', 'Vu de la fiche épisode = anneau de l’Accueil, sans « il est » (#857)', 'squelette épisode au gabarit actuel (#857)', 'Entrée sur Vu ne fait que basculer l’épisode', 'Entrée sur la ligne ouvre l’épisode sans le marquer', 'plus d’onglets', 'le bouton or ouvre le prochain épisode', 'genres TMDB traduits en français', 'rôle « Self » traduit et accordé', 'pastilles alignées', 'un seul Netflix', 'une pastille sélectionne sa saison', 'menu ⋮ : toutes les actions existantes', 'similaires : seulement avec une raison prouvée', 'soirée de trois épisodes', 'masque son résumé', '« Vu, puis E15 » marque et enchaîne', 'réaction enregistrée', 'garde 44 px']) assert.ok(harness.includes(step), step);
  const view = readFileSync('src/screens/ShowDetailView.tsx', 'utf8');
  assert.doesNotMatch(view, /handleTabChange|id="section-about"|>À propos</, 'un seul défilement, sans onglets');
});

test('SEENIT-UX-019 parle français : genres TMDB, rôles génériques et plateformes dédoublonnées', async () => {
  const { frenchCharacterName, frenchGenreName, frenchGenres } = await import('../src/features/shows/frenchLabels.ts');
  const { dedupeProvidersByName, getCleanProviderName } = await import('../src/features/providers/providerNames.ts');
  assert.equal(frenchGenreName({ id: 10764, name: 'Reality' }), 'Téléréalité');
  assert.equal(frenchGenreName({ id: 10765, name: 'Sci-Fi & Fantasy' }), 'Science-fiction & fantastique');
  assert.equal(frenchGenreName({ id: 999999, name: 'Inconnu' }), 'Inconnu', 'genre inconnu : nom fourni conservé');
  assert.deepEqual(frenchGenres([{ id: 18, name: 'Drame' }, { id: 10764, name: 'Reality' }]).map(genre => genre.name), ['Drame', 'Téléréalité']);
  assert.equal(frenchCharacterName('Self', 2), 'Lui-même');
  assert.equal(frenchCharacterName('Self', 1), 'Elle-même');
  assert.equal(frenchCharacterName('Herself'), 'Elle-même');
  assert.equal(frenchCharacterName('Host', 1), 'Présentatrice');
  assert.equal(frenchCharacterName('Maui (voice)'), 'Maui · voix');
  assert.equal(frenchCharacterName('Self - Contestant', 2), 'Lui-même · Contestant');
  assert.equal(frenchCharacterName('Walter White'), 'Walter White', 'un vrai personnage reste tel quel');
  assert.equal(getCleanProviderName({ provider_name: 'Netflix Standard with Ads' }), 'Netflix');
  assert.deepEqual(dedupeProvidersByName([{ provider_id: 8, provider_name: 'Netflix' }, { provider_id: 1796, provider_name: 'Netflix Standard with Ads' }, { provider_id: 337, provider_name: 'Disney Plus' }]).map(provider => [provider.provider_id, provider.provider_name]), [[8, 'Netflix'], [337, 'Disney+']], 'le premier (abonnement) l’emporte');
});

test('SEENIT-UX-019 une seule fiche acteur, la barre visible sur la fiche et un squelette au même gabarit', () => {
  for (const path of ['src/screens/ShowDetailView.tsx', 'src/screens/WatchListView.tsx', 'src/screens/DiscoverViewCore.tsx', 'src/screens/ProfileScreen.tsx']) {
    const source = readFileSync(path, 'utf8');
    assert.match(source, /import \{ PersonProfile as PersonDetailModal \} from '\.\.\/components\/PersonProfile'/, `${path} ouvre la fiche acteur unique`);
    assert.doesNotMatch(source, /from '\.\/PersonDetailModal'/);
  }
  assert.match(readFileSync('src/components/PersonProfile.tsx', 'utf8'), /<MovieActorProfile [^>]*historyMode="external"/);
  assert.match(readFileSync('src/App.tsx', 'utf8'), /label="Fiche média" onDismiss=\{closeShow\} historyMode="external" blocking=\{false\} data-media-layer=""/);
  assert.match(readFileSync('src/components/bottomNav.css', 'utf8'), /:not\(\[data-media-layer\]\)\) \.bottom-nav-shell\{display:none\}/);
  const view = readFileSync('src/screens/ShowDetailView.tsx', 'utf8');
  assert.match(view, /label=\{`Voir \$\{code\}`\}[^\n]*onClick=\{handleWatchNextEpisode\}/, 'le bouton or ouvre l’épisode, il ne marque rien');
  // Retour terrain du 18/11 : genres et thèmes s'ouvrent depuis le haut de fiche, juste sous le hero, plus sous le synopsis.
  // #467 : le corps de fiche est découpé en blocs (une colonne sur mobile, deux sur grand écran) ; les genres restent dans le bloc d'ouverture, rendu sous le hero et avant le synopsis.
  const lead = view.slice(view.indexOf('const detailLead'), view.indexOf('const detailActions'));
  const render = view.slice(view.indexOf('<DetailHero'));
  assert.ok(lead.includes('<ThemesCard') && render.indexOf('{detailLead}') > 0 && render.indexOf('{detailLead}') < render.indexOf('{detailSynopsis}') && render.lastIndexOf('{detailLead}') < render.lastIndexOf('{detailSynopsis}'), 'genres et thèmes sous le hero');
  assert.equal(view.split('<ThemesCard').length, 2, 'une seule rangée de genres et thèmes');
  assert.match(readFileSync('src/screens/MediaDetailColdShell.tsx', 'utf8'), /style=\{\{ height: isSeries \? 300 : 380 \}\}/);
});

test('SEENIT-UX-019 #857 un épisode à venir dit quand il sort, en relatif et daté au-delà d’une semaine', () => {
  assert.equal(upcomingEpisodeLabel('2026-11-04', '2026-11-04'), 'Aujourd’hui');
  assert.equal(upcomingEpisodeLabel('2026-11-05', '2026-11-04'), 'Demain');
  assert.equal(upcomingEpisodeLabel('2026-11-11', '2026-11-04'), 'Dans 7 jours');
  assert.equal(upcomingEpisodeLabel('2026-11-16', '2026-11-04'), 'Dans 12 jours · 16 nov.', 'au-delà de 7 jours : « dans X jours » et la date');
  assert.equal(upcomingEpisodeLabel('2027-01-02', '2026-12-30'), 'Dans 3 jours', 'passage d’année');
  assert.equal(upcomingEpisodeLabel('bientôt', '2026-11-04'), 'Bientôt');
  const rows = readFileSync('src/screens/mediaDetail/seriesSections.tsx', 'utf8');
  assert.doesNotMatch(rows, /!aired && 'opacity-60'/, 'plus de ligne à moitié grisée');
  assert.match(rows, /<SeenItCheckButton className="seenit-check--compositor" celebrationLayer=\{<CompositorCelebration \/>\} isWatched=\{watched\}/, 'bouton Vu des lignes = bouton de l’Accueil');
  const header = readFileSync('src/screens/mediaDetail/episodeSections.tsx', 'utf8');
  assert.match(header, /<SeenItCheckButton \{\.\.\.\(isFuture && !isSeen \? \{\} : \{ className: 'seenit-check--compositor', celebrationLayer: <CompositorCelebration \/> \}\)\} isWatched=\{isSeen\}/);
  assert.doesNotMatch(readFileSync('src/screens/mediaDetail/detailUi.tsx', 'utf8'), /SeenItCheckGlyph/, 'le pictogramme TV a disparu');
  assert.doesNotMatch(readFileSync('src/screens/mediaDetail/movieSections.tsx', 'utf8'), /il est \{formatClock|beforeMidnight\} min avant minuit/, 'ni « il est », ni « Fini X min avant minuit »');
});

test('SEENIT-UX-019 #858 le bouton Vu attend la vraie mutation avant d’annoncer le succès', async () => {
  let finished = false;
  const pending = settleSeenToggle(new Promise<void>(resolve => setTimeout(() => { finished = true; resolve(); }, 20)));
  assert.equal(await pending, undefined);
  assert.equal(finished, true, 'le bouton reste en attente jusqu’à la fin de l’écriture');
  assert.equal(await settleSeenToggle(false), false, 'un échec explicite n’anime pas le succès');
  await assert.rejects(settleSeenToggle(Promise.reject(new Error('Firestore'))), /Firestore/, 'une erreur n’est jamais transformée en succès');
  assert.match(readFileSync('src/screens/mediaDetail/seriesSections.tsx', 'utf8'), /onClick=\{event => settleSeenToggle\(onToggleEpisode\(event, episode\.episode_number\)\)\}/);
  assert.match(readFileSync('src/screens/mediaDetail/episodeSections.tsx', 'utf8'), /settleSeenToggle\(onToggle\(\)\)/);
  assert.match(readFileSync('src/screens/EpisodeDetailModalCore.tsx', 'utf8'), /const handleMainButtonClick = \(\) => \{[\s\S]*?return toggleSeen\(\);/);
});

test('SEENIT-UX-019 #859 film à bouton unique et anneau Vu sur le compositeur', () => {
  const view = readFileSync('src/screens/ShowDetailView.tsx', 'utf8');
  // Maquette DlFilm : le bouton ⬇ du film suit le bouton unique et les tuiles, sous le gate et film absent.
  assert.match(view, /<div className="flex gap-2">\{movieCta\}\{heroProvider && providerTile\(heroProvider\)\}\{canUseFilmMode && !movieAvailable && <MovieDownloadButton /);
  assert.match(view, /if \(!movieFollowed\) return <GoldCta label="Suivre le film"/);
  // Retour terrain du 07/11 : un film vu affiche le logo Vu officiel (anneau or + coche), jamais « Vu · annuler ».
  assert.match(view, /if \(hasSeenMedia\) return <GoldCta tone="done" label=\{<span data-movie-seen className="inline-flex items-center gap-2"><SeenItRing size=\{30\} \/>Vu<\/span>\} ariaLabel="Vu, toucher pour annuler" onClick=\{toggleMovieSeen\} \/>;/);
  assert.doesNotMatch(view, /label="✓ Vu · annuler"/);
  const css = readFileSync('src/components/seenItCheckButton.css', 'utf8');
  const compositor = css.slice(css.indexOf('#859'));
  assert.doesNotMatch(compositor.replace(/@media[\s\S]*$/, ''), /stroke-dashoffset/, 'aucune propriété SVG animée en mode compositeur');
  assert.match(compositor, /@keyframes seenitSweep \{ from \{ transform:rotate\(0\); \} to \{ transform:rotate\(180deg\); \} \}/);
  assert.match(compositor, /\[aria-busy=true\]:disabled \{ opacity:1;/);
  assert.match(readFileSync('src/screens/mediaDetail/seriesSections.tsx', 'utf8'), /<SeenItCheckButton className="seenit-check--compositor" celebrationLayer=/);
});
