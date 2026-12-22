import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { articleImage, articleSummary, decodeXmlEntities, parseRssFeed, safeArticleUrl, plainText } from '../src/features/news/rssFeed.ts';
import { createNewsScoopReader, NEWS_SCOOP_CACHE_MS, NEWS_SCOOP_SOURCES, type NewsScoopSource } from '../src/features/news/newsScoopsBackend.ts';
import { classifyScoop, matchScoopToShow } from '../src/features/news/newsScoopMatching.ts';
import { accumulateScoops, buildNewsEntries, foldRelatedScoops, newsLayout, videoThumbnail, frenchMovieReleases, movieReleaseEntry, newsCandidateMovies, newsEntryGroup, visibleNewsEntries, mergeNewsEntries, newsAge, newsDayGroup, rememberRead, scoopEntries, structuredEntries, videoCandidateShows, videoEntries, type ScoopPayload } from '../src/features/news/newsFeedV2.ts';
import type { Show } from '../src/types.ts';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const show = (id: string, title: string, extra: Partial<Show> = {}) => ({ id, userId: 'u1', tmdbId: Number(id), title, mediaType: 'tv', status: 'watching', seenEpisodes: [], ...extra }) as unknown as Show;

const RSS = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[Silo : la saison 3 a une date &amp; un teaser]]></title><link>https://www.allocine.fr/article/fichearticle_gen_carticle=1.html#xtor=RSS</link>
<pubDate>Tue, 22 Dec 2026 09:00:00 +0100</pubDate><guid>https://www.allocine.fr/article/1</guid><category>Séries</category></item>
<item><title>Lien piégé</title><link>javascript:alert(1)</link><pubDate>Tue, 22 Dec 2026 09:00:00 +0100</pubDate></item>
<item><title>Autre site</title><link>https://evil.example/allocine.fr</link><pubDate>Tue, 22 Dec 2026 09:00:00 +0100</pubDate></item>
<item><title>Futur</title><link>https://www.allocine.fr/article/2</link><pubDate>Tue, 29 Dec 2026 09:00:00 +0100</pubDate></item>
</channel></rss>`;

test('SEENIT-NEWS-002 flux RSS : texte propre, liens https du seul site source, date jamais future', () => {
  const items = parseRssFeed(RSS, 'allocine', 'allocine.fr', NOW);
  assert.equal(items.length, 2, 'le lien javascript: et le lien d’un autre domaine sont rejetés');
  assert.equal(items[0].title, 'Silo : la saison 3 a une date & un teaser');
  assert.equal(items[0].url, 'https://www.allocine.fr/article/fichearticle_gen_carticle=1.html');
  assert.equal(items[0].id, 'allocine:https://www.allocine.fr/article/1');
  assert.equal(items[1].publishedAt, NOW, 'une date future est ramenée à maintenant');
  assert.equal(safeArticleUrl('http://www.allocine.fr/a', 'allocine.fr'), null);
  assert.equal(safeArticleUrl('https://allocine.fr.evil.example/a', 'allocine.fr'), null);
  assert.equal(plainText('<p>Un <b>scoop</b></p>'), 'Un scoop');
});

test('SEENIT-NEWS-002 backend : cache 20 min par source, panne = liste connue gardée, 7 jours au plus', async () => {
  let clock = NOW; let calls = 0; let fail = false;
  const sources: NewsScoopSource[] = [{ id: 'allocine', name: 'AlloCiné', url: 'https://www.allocine.fr/rss/news.xml', host: 'allocine.fr', lang: 'fr' }];
  const read = createNewsScoopReader({ sources, now: () => clock, fetcher: async () => { calls += 1; if (fail) throw new Error('down'); return new Response(RSS, { status: 200 }); } });
  const first = await read();
  assert.equal(first.length, 2); assert.equal(first[0].sourceName, 'AlloCiné');
  await read(); assert.equal(calls, 1, 'servi depuis le cache');
  clock += NEWS_SCOOP_CACHE_MS + 1; fail = true;
  assert.equal((await read()).length, 2, 'panne : dernière liste valide');
  await read(); assert.equal(calls, 2, 'pas de nouvel essai à chaque requête après une panne');
  clock += 8 * 24 * 60 * 60 * 1000;
  assert.equal((await read()).length, 0, 'au-delà de 7 jours, plus rien');
});

test('SEENIT-NEWS-002 rapprochement éditorial strict par titre (jamais une identité média)', () => {
  const shows = [show('1', 'Silo'), show('2', 'The Pitt'), show('3', 'Dexter'), show('4', 'Dexter: Resurrection'), show('5', 'You'), show('6', 'Mercredi', { originalTitle: 'Wednesday' } as Partial<Show>)];
  assert.equal(matchScoopToShow({ title: 'Silo : la saison 3 a une date' }, shows)?.id, '1');
  assert.equal(matchScoopToShow({ title: 'Noah Wyle reveals everything', categories: ['The Pitt'] }, shows)?.id, '2', 'catégorie TVLine');
  assert.equal(matchScoopToShow({ title: 'Dexter : Resurrection, la saison 2 se dévoile' }, shows)?.id, '4', 'la série dérivée plus précise gagne');
  assert.equal(matchScoopToShow({ title: 'Wednesday Season 3 Casts New Villain' }, shows)?.id, '6', 'titre original');
  assert.equal(matchScoopToShow({ title: 'You can now watch everything on Netflix' }, shows), null, 'titre court : jamais par simple mention');
  assert.equal(matchScoopToShow({ title: 'Le silo à grains le plus haut du monde' }, shows), null);
  assert.equal(matchScoopToShow({ title: 'Ce soir à la télé : The Pitt et bien d’autres' }, shows)?.id, '2', 'mention en mots entiers d’un titre long');
  assert.equal(classifyScoop('The Pitt renewed for season 3'), 'renewal');
  assert.equal(classifyScoop('Silo : la série est annulée'), 'cancel');
  assert.equal(classifyScoop('Wednesday : la bande-annonce de la saison 3'), 'trailer');
  assert.equal(classifyScoop('Lady Gaga rejoint le casting'), 'casting');
  assert.equal(classifyScoop('Ce qu’il faut savoir'), 'scoop');
});

test('SEENIT-NEWS-002 fil sans bruit : séries abandonnées ou archivées muettes, « terminée » tue pour une série vue', () => {
  const shows = [show('1', 'Silo'), show('2', 'Old', { status: 'completed' }), show('3', 'Gone', { status: 'dropped' }), show('4', 'Rangée', { isArchived: true })];
  const news = [
    { id: 'a', type: 'NEW_SEASON', showId: '1', message: 'La Saison 3 arrive le 2027-07-09.', createdAt: NOW },
    { id: 'b', type: 'ENDED', showId: '2', message: 'Terminée', createdAt: NOW },
    { id: 'c', type: 'RENEWED', showId: '2', message: 'Renouvelée', createdAt: NOW },
    { id: 'd', type: 'NEW_SEASON', showId: '3', message: 'La Saison 2 arrive le 2027-01-10.', createdAt: NOW },
    { id: 'e', type: 'ENDED', showId: '4', message: 'Terminée', createdAt: NOW },
    { id: 'f', type: 'AUTO_ARCHIVED', showId: '4', message: 'Archivée', createdAt: NOW },
    { id: 'g', type: 'NEW_SEASON', showId: '99', message: 'Inconnue', createdAt: NOW },
  ];
  assert.deepEqual(structuredEntries(news, shows, NOW).map(entry => entry.newsId), ['a', 'c', 'f']);
  const scoops: ScoopPayload[] = [
    { id: 'allocine:1', source: 'allocine', sourceName: 'AlloCiné', lang: 'fr', title: 'Silo : date', url: 'https://www.allocine.fr/1', publishedAt: NOW },
    { id: 'tvline:1', source: 'tvline', sourceName: 'TVLine', lang: 'en', title: 'Gone : cancelled', url: 'https://www.tvline.com/1', publishedAt: NOW },
  ];
  assert.deepEqual(scoopEntries(scoops, shows).map(entry => entry.id), ['scoop:allocine:1'], 'pas de scoop pour une série abandonnée');
});

test('SEENIT-NEWS-002 retour terrain : une carte de sortie par série, jamais une date passée, date en français', () => {
  const day = 24 * 60 * 60 * 1000;
  const shows = [show('d', 'Dexter: Resurrection'), show('l', 'Loups garous'), show('t', 'Daryl Dixon'), show('x', '12 12 12', { status: 'plan_to_watch' })];
  const news = [
    { id: 'd1', type: 'DATE_ANNOUNCED', showId: 'd', message: 'La Saison 2 arrive le 2026-11-15.', description: "La diffusion se poursuit avec l'épisode 4 de la saison 2 prévu le 2026-11-15.", createdAt: NOW - 37 * day },
    { id: 'l1', type: 'NEW_SEASON', showId: 'l', message: 'La Saison 3 arrive le 2026-12-04.', createdAt: NOW - 37 * day },
    { id: 't1', type: 'DATE_ANNOUNCED', showId: 't', message: 'La Saison 4 arrive le 2027-02-22.', description: "La diffusion se poursuit avec l'épisode 2 de la saison 4 prévu le 2027-02-22.", createdAt: NOW - 30 * day },
    { id: 't2', type: 'NEW_SEASON', showId: 't', message: 'La Saison 4 arrive le 2027-02-15.', createdAt: NOW - 29 * day, seasonNumber: 4, episodeNumber: 1, airDate: '2027-02-15' },
    { id: 'x1', type: 'RENEWED', showId: 'x', message: 'Renouvelée', createdAt: NOW - 90 * day },
  ];
  const entries = structuredEntries(news, shows, NOW);
  assert.deepEqual(entries.map(entry => [entry.newsId, entry.title]), [['t2', 'Saison 4 le 15 février 2027']], 'dates passées, doublon et vieux statut retirés');
  const resume = structuredEntries([news[2]], shows, NOW)[0];
  assert.equal(resume.title, 'Reprise de la saison 4 (épisode 2) le 22 février 2027');
});

test('SEENIT-NEWS-002 retour terrain : la série citée dans le résumé, une franchise suivie, une semaine cumulée', () => {
  const xml = `<rss><channel><item><title>C'est officiel : 21 ans après, cette série culte va faire son grand retour en 2027 !</title>
<link>https://www.allocine.fr/article/fichearticle_gen_carticle=1000238366.html</link><pubDate>Tue, 22 Dec 2026 10:48:52 +0100</pubDate>
<description><![CDATA[<p>Le reboot de la série "Prison Break" sera diffusé sur Disney+ en France !</p>]]></description>
<content:encoded><![CDATA[<p>La série <span class="bo-link isnt-clickable">Prison Break</span>, créée par <span class="bo-link isnt-clickable">Paul Scheuring</span>…</p>]]></content:encoded></item>
<item><title>Le créateur de Yellowstone confirme…</title><link>https://www.allocine.fr/article/2.html</link><pubDate>Mon, 21 Dec 2026 18:07:20 +0100</pubDate>
<description>La nouvelle série Frisco King est inspirée de Tarantino.</description>
<content:encoded><![CDATA[<span class="bo-link">Frisco King</span> <span class="bo-link">Yellowstone</span>]]></content:encoded></item></channel></rss>`;
  const items = parseRssFeed(xml, 'allocine-series', 'allocine.fr', NOW);
  assert.deepEqual(items[0].subjects, ['Prison Break']);
  assert.equal(items[0].summary, 'Le reboot de la série "Prison Break" sera diffusé sur Disney+ en France !\n\nLa série Prison Break, créée par Paul Scheuring…', 'chapô puis accroche du flux, en texte brut');
  assert.deepEqual(items[1].subjects, ['Frisco King'], 'seul le premier lien d’œuvre (le sujet) est gardé');
  const shows = [show('pb', 'Prison Break', { status: 'completed', isArchived: true }), show('bc', 'Prison Break: Black Creek', { status: 'plan_to_watch' }), show('y', 'Yellowstone', { status: 'completed', isArchived: true })];
  assert.equal(matchScoopToShow(items[0], shows)?.id, 'bc', 'le reboot suivi plutôt que la série terminée');
  assert.equal(matchScoopToShow(items[0], [shows[0]])?.id, 'pb', 'une série terminée reçoit encore ses scoops');
  assert.equal(matchScoopToShow(items[1], shows), null, 'Yellowstone seulement citée : pas de rattachement');
  const day = 24 * 60 * 60 * 1000;
  const scoop = (url: string, at: number): ScoopPayload => ({ id: url, source: 'allocine', sourceName: 'AlloCiné', lang: 'fr', title: url, url, publishedAt: at });
  assert.deepEqual(accumulateScoops([scoop('https://www.allocine.fr/old', NOW - 3 * day), scoop('https://www.allocine.fr/gone', NOW - 8 * day)], [scoop('https://www.allocine.fr/new', NOW), scoop('https://www.allocine.fr/old', NOW - 3 * day)], NOW).map(item => item.url),
    ['https://www.allocine.fr/new', 'https://www.allocine.fr/old'], 'cumul sur 7 jours, sans doublon');
});

test('SEENIT-NEWS-002 vidéos TMDB : bandes-annonces et teasers YouTube de moins de 21 jours, VF d’abord', () => {
  const silo = show('1', 'Silo');
  const day = 24 * 60 * 60 * 1000;
  const videos = [
    { site: 'YouTube', key: 'abcdefghijk', name: 'Bande-annonce saison 3', type: 'Trailer', iso_639_1: 'en', published_at: new Date(NOW - day).toISOString() },
    { site: 'YouTube', key: 'bbcdefghijk', name: 'Bande-annonce saison 3', type: 'Trailer', iso_639_1: 'fr', published_at: new Date(NOW - day).toISOString() },
    { site: 'YouTube', key: 'cbcdefghijk', name: 'Vieux teaser', type: 'Teaser', published_at: new Date(NOW - 40 * day).toISOString() },
    { site: 'YouTube', key: 'dbcdefghijk', name: 'Making of', type: 'Featurette', published_at: new Date(NOW - day).toISOString() },
    { site: 'Vimeo', key: 'ebcdefghijk', name: 'Teaser', type: 'Teaser', published_at: new Date(NOW - day).toISOString() },
  ];
  const entries = videoEntries(silo, videos, NOW);
  assert.deepEqual(entries.map(entry => [entry.id, entry.meta]), [['video:bbcdefghijk', 'YouTube · VF']]);
  assert.deepEqual(videoCandidateShows([show('1', 'A', { status: 'plan_to_watch' }), show('2', 'B'), show('3', 'C', { status: 'dropped' })]).map(item => item.id), ['2', '1']);
  assert.deepEqual(mergeNewsEntries(entries, entries).length, 1, 'aucun doublon');
  assert.equal(newsDayGroup(NOW - 10 * day, NOW), 'earlier');
  assert.equal(newsAge(NOW - 2 * 60 * 60 * 1000, NOW), 'il y a 2 h');
  assert.equal(newsAge(NOW - 3 * day, NOW), 'il y a 3 j');
  assert.deepEqual(rememberRead(['a', 'b', 'c'], ['b', 'd'], 3), ['c', 'b', 'd']);
});

test('SEENIT-NEWS-002 câblage : route authentifiée, écran chargé à la demande, lu à part de readNewsIds', () => {
  const server = readFileSync('server.ts', 'utf8');
  assert.match(server, /registerNewsScoopRoutes\(app, \{ authenticate: requireAuth \}\);/);
  const bell = readFileSync('src/components/HomeNotifications.tsx', 'utf8');
  assert.match(bell, /const NewsScreen = lazy\(\(\) => import\('\.\/NewsScreen'\)/);
  assert.match(bell, /void import\('\.\.\/features\/news\/newsFeedBadge'\)/, 'compteur calculé hors du chargement d’À voir');
  assert.doesNotMatch(bell, /id: `news:\$\{item\.id\}`/, 'les actualités ont quitté la cloche');
  const screen = readFileSync('src/components/NewsScreen.tsx', 'utf8');
  assert.match(screen, /\{ readScoopIds: next \}, \{ merge: true \}/, 'jamais dans readNewsIds, que la cloche élague');
  assert.doesNotMatch(screen, /dangerouslySetInnerHTML/);
});

test('SEENIT-NEWS-002 retour terrain 2 : résumé lisible dans l’appli, sujet = premier nom cité, entités décodées', () => {
  const xml = `<rss><channel><item><title>10 ans après l'échec de la première adaptation au cinéma, cette saga de jeux vidéos culte va revenir</title>
<link>https://www.allocine.fr/article/3.html</link><pubDate>Mon, 21 Dec 2026 18:07:20 +0100</pubDate>
<description><![CDATA[<p>Le jeu vidéo culte “Warcraft” va devenir une série et ce sont les producteurs de “Westworld” et “Fallout” qui sont aux commandes.</p>]]></description></item>
<item><title>Daredevil Born Again saison 3 : Charlie Cox promet une fin digne de ce nom</title><link>https://www.ecranlarge.com/series/news/1</link>
<pubDate>Wed, 16 Dec 2026 10:00:00 +0100</pubDate><description>La troisième et ultime saison de Daredevil : Born Again s&amp;rsquo;apprête à refermer le dossier [&amp;hellip;]</description></item></channel></rss>`;
  const [warcraft, daredevil] = parseRssFeed(xml, 'allocine-series', 'allocine.fr', NOW).concat(parseRssFeed(xml, 'ecranlarge', 'ecranlarge.com', NOW));
  assert.deepEqual(warcraft.subjects, ['Warcraft'], 'les producteurs cités ensuite ne sont pas le sujet');
  assert.equal(matchScoopToShow(warcraft, [show('w', 'Westworld', { status: 'completed' })]), null, 'Warcraft n’est plus rattaché à Westworld');
  assert.equal(daredevil.summary, 'La troisième et ultime saison de Daredevil : Born Again s’apprête à refermer le dossier…');
  assert.equal(decodeXmlEntities('s&amp;rsquo;app&eacute;t &laquo; ok &raquo;'), 's’appét « ok »');
  const long = articleSummary(`<p>${'Chapô court. '.repeat(10)}</p>`, `<p>${'Une phrase de l’accroche qui continue. '.repeat(30)}</p><p>Article original publié sur AlloCiné</p>`);
  assert.ok(long.length <= 701 && long.endsWith('…') && long.includes('\n\n'), 'chapô + accroche, 700 caractères au plus, coupés sur un mot');
  assert.doesNotMatch(long, /Article original/);
  const entry = scoopEntries([{ id: 'a', source: 'allocine', sourceName: 'AlloCiné', lang: 'fr', title: 'Silo : saison 3', url: 'https://www.allocine.fr/a', publishedAt: NOW, summary: long }], [show('1', 'Silo')])[0];
  assert.equal(entry.summary, long, 'le résumé complet va jusqu’à l’écran');
  const screen = readFileSync('src/components/NewsScreen.tsx', 'utf8');
  assert.match(screen, /else if \(entry\.category === 'scoop'\) setScoop\(entry\);/, 'toucher un scoop ouvre le résumé, pas le site');
  assert.match(screen, /Lire l’article sur \{sourceName\(entry\)\}/, 'l’article reste à un bouton');
});

test('SEENIT-NEWS-002 retour terrain 2 : sorties et bandes-annonces des films à voir', () => {
  const day = 24 * 60 * 60 * 1000;
  const movie = (id: string, title: string, extra: Partial<Show> = {}) => show(id, title, { mediaType: 'movie', status: 'plan_to_watch', ...extra });
  const details = { release_dates: { results: [
    { iso_3166_1: 'US', release_dates: [{ release_date: '2026-12-25T00:00:00.000Z', type: 3 }] },
    { iso_3166_1: 'FR', release_dates: [
      { release_date: '2026-10-14T00:00:00.000Z', type: 1, note: 'Festival' },
      { release_date: '2026-12-18T00:00:00.000Z', type: 4, note: 'Netflix' },
      { release_date: '2027-03-01T00:00:00.000Z', type: 5 },
    ] },
  ] } };
  const releases = frenchMovieReleases(details);
  assert.deepEqual(releases, [{ date: '2026-12-18', type: 4, note: 'Netflix' }], 'France seulement, ni avant-première ni copie physique');
  const rayGunn = movie('940009', 'Ray Gunn');
  const recent = movieReleaseEntry(rayGunn, releases, NOW)!;
  assert.equal(recent.title, 'Sur Netflix depuis le 18 décembre 2026');
  assert.equal(recent.at, Date.parse('2026-12-18T00:00:00Z'));
  const sonic = movieReleaseEntry(movie('1401586', 'Sonic 4'), [{ date: '2027-03-31', type: 3 }], NOW)!;
  assert.equal(sonic.title, 'Au cinéma le 31 mars 2027');
  assert.ok(sonic.timeless && sonic.at === Date.parse('2027-03-31T00:00:00Z'));
  assert.equal(newsEntryGroup(sonic, NOW), 'upcoming', 'une sortie à venir ne se fait pas passer pour une nouvelle du jour');
  assert.equal(newsEntryGroup(recent, NOW), 'week');
  assert.equal(movieReleaseEntry(movie('1', 'Vieux'), [{ date: '2026-11-01', type: 3 }], NOW), null, 'une sortie de plus de 14 jours n’est plus une nouvelle');
  assert.deepEqual(newsCandidateMovies([rayGunn, movie('2', 'Vu', { status: 'completed' }), show('3', 'Série')]).map(item => item.id), ['940009'], 'films à voir seulement');
  const trailer = { site: 'YouTube', key: 'mvideo12345', name: 'Bande-annonce officielle', type: 'Trailer', iso_639_1: 'fr', published_at: new Date(NOW - day).toISOString() };
  const entries = buildNewsEntries([], [rayGunn, show('940009', 'Série au même identifiant')], { scoops: [], videos: { 'movie:940009': [trailer] }, releases: { 940009: releases } }, NOW);
  assert.deepEqual(entries.map(item => [item.id, item.show.title]), [['video:mvideo12345', 'Ray Gunn'], ['release:movie:940009:2026-12-18:4', 'Ray Gunn']],
    'vidéos des films rangées à part des séries (identifiants TMDB recoupés)');
  const screen = readFileSync('src/components/NewsScreen.tsx', 'utf8');
  assert.match(screen, /\{ id: 'season', label: 'Sorties' \}/);
  assert.match(screen, /entry\.timeless \? entry\.meta/, 'pas d’âge pour une sortie à venir');
});

test('SEENIT-NEWS-002 retour terrain 3 : rien en anglais, glisser à droite retire une actualité pour de bon', () => {
  assert.ok(NEWS_SCOOP_SOURCES.every(source => source.lang === 'fr'), 'TVLine retiré');
  const silo = show('1', 'Silo');
  const en: ScoopPayload = { id: 'tvline:1', source: 'tvline', sourceName: 'TVLine', lang: 'en', title: 'Silo season 3 first look', url: 'https://tvline.com/silo', publishedAt: NOW, categories: ['Silo'] };
  const fr: ScoopPayload = { id: 'allocine:1', source: 'allocine', sourceName: 'AlloCiné', lang: 'fr', title: 'Silo : la saison 3 se dévoile', url: 'https://www.allocine.fr/silo', publishedAt: NOW };
  assert.deepEqual(scoopEntries([en, fr], [silo]).map(entry => entry.id), ['scoop:allocine:1'], 'un scoop anglais encore en copie locale n’est plus montré');
  const vo = { site: 'YouTube', key: 'voteaser123', name: 'Official Teaser', type: 'Teaser', iso_639_1: 'en', published_at: new Date(NOW - 60_000).toISOString() };
  assert.deepEqual(videoEntries(silo, [vo], NOW), [], 'jamais de bande-annonce en VO');
  const entries = scoopEntries([fr], [silo]);
  assert.deepEqual(visibleNewsEntries(entries, ['scoop:allocine:1']), [], 'une carte retirée ne revient pas à l’actualisation');
  const screen = readFileSync('src/components/NewsScreen.tsx', 'utf8');
  assert.match(screen, /<HomeNoticeSwipe key=\{entry\.id\} onDismiss=\{\(\) => dismiss\(entry\)\}>/, 'même geste que les notifications');
  assert.match(screen, /\{ dismissedIds: next \}, \{ merge: true \}/, 'retrait partagé avec les autres appareils');
  assert.match(screen, /snapshot\.data\(\)\?\.dismissedIds/, 'retraits faits ailleurs fusionnés à l’ouverture');
  assert.match(screen, /showToast\('Actualité retirée'/, 'annulable comme une notification');
  assert.match(readFileSync('src/features/news/newsFeedBadge.ts', 'utf8'), /visibleNewsEntries\(/, 'le compteur ignore les cartes retirées');
});

test('SEENIT-NEWS-002 retour terrain 4 : appui long sur le bouton Actualités pour les masquer, remises depuis les Réglages', () => {
  const bell = readFileSync('src/components/HomeNotifications.tsx', 'utf8');
  assert.match(bell, /\{newsVisible && <button type="button" className="home-news-button"/, 'bouton absent une fois masqué');
  assert.match(bell, /setTimeout\(\(\) => \{\s*newsPressFired\.current = true; setNewsVisible\(false\);/, 'appui long = masquer');
  assert.match(bell, /if \(newsPressFired\.current\) \{ newsPressFired\.current = false; return; \}/, 'l’appui long n’ouvre pas l’écran');
  assert.match(bell, /showToast\('Actualités masquées\. Tu peux les remettre dans les Réglages\.', 'info', undefined, \(\) => setNewsVisible\(true\)\)/);
  assert.match(bell, /if \(!uid \|\| newsOpen \|\| !newsVisible\) return;/, 'rien n’est chargé quand elles sont masquées');
  assert.match(readFileSync('src/hooks/useAnimatedBadges.ts', 'utf8'), /useUserScopedFlag\('home_news_visible', true\)/, 'affichées par défaut, par compte');
  assert.match(readFileSync('src/screens/SettingsScreenCore.tsx', 'utf8'), /label="Actualités" sub=\{newsButtonVisible \? /, 'interrupteur dans les Réglages');
});

test('SEENIT-NEWS-002 design « À la une » : image de l’article, articles d’une même série regroupés, rangées vidéos et sorties', () => {
  assert.equal(articleImage('<enclosure url="https://fr.web.img6.acsta.net/img/a/b.jpg" type="image/jpeg" />', 'allocine.fr'), 'https://fr.web.img6.acsta.net/img/a/b.jpg');
  assert.equal(articleImage('<enclosure url="http://fr.web.img6.acsta.net/a.jpg" type="image/jpeg" />', 'allocine.fr'), undefined, 'http refusé');
  assert.equal(articleImage('<enclosure url="https://evil.example/a.jpg" type="image/jpeg" />', 'allocine.fr'), undefined, 'autre domaine refusé');
  assert.equal(articleImage('<enclosure url="https://www.allocine.fr/v.mp4" type="video/mp4" />', 'allocine.fr'), undefined, 'vidéo ignorée');
  assert.equal(articleImage('<media:content url="https://img.ecranlarge.com/x.webp" medium="image" />', 'ecranlarge.com'), 'https://img.ecranlarge.com/x.webp');
  assert.equal(parseRssFeed(RSS.replace('<category>Séries</category>', '<category>Séries</category><enclosure url="https://fr.web.img6.acsta.net/i.jpg" type="image/jpeg"/>'), 'allocine', 'allocine.fr', NOW)[0].image, 'https://fr.web.img6.acsta.net/i.jpg');

  const pb = show('1', 'Prison Break');
  const scoop = (id: string, title: string, at: number, s = pb) => ({ id, category: 'scoop' as const, badge: 'scoop', show: s, title, meta: 'AlloCiné', at, url: `https://www.allocine.fr/${id}` });
  const folded = foldRelatedScoops([scoop('a', 'Prison Break revient', NOW - 1000), scoop('b', 'Le casting de Prison Break', NOW - 5000), scoop('c', 'Silo saison 3', NOW - 6000, show('2', 'Silo'))]);
  assert.equal(folded.length, 2);
  assert.deepEqual(folded[0].related?.map(entry => entry.id), ['b'], 'le plus récent porte les autres');
  assert.equal(foldRelatedScoops([scoop('a', 'A', NOW), { ...scoop('b', 'B', NOW - 1), image: 'https://fr.web.img6.acsta.net/b.jpg' }])[0].image, 'https://fr.web.img6.acsta.net/b.jpg', 'la une reprend la photo d’un article regroupé');

  const video = { id: 'v', category: 'video' as const, badge: 'trailer', show: pb, title: 'Bande-annonce', meta: 'YouTube · VF', at: NOW - 2000, video: { key: 'abc', name: 'BA', site: 'YouTube', type: 'Trailer' } };
  const later = { id: 'r2', category: 'season' as const, badge: 'season_announced', show: show('3', 'Severance'), title: 'Saison 3 le 1 mars 2027', meta: 'Source TMDB', at: NOW - 3000, releaseDate: '2027-03-01' };
  const sooner = { ...later, id: 'r1', show: show('4', 'Andor'), releaseDate: '2027-01-10' };
  const past = { ...later, id: 'r0', releaseDate: '2026-12-01' };
  const old = scoop('o', 'Vieux scoop', NOW - 9 * 24 * 3600 * 1000, show('5', 'Lost'));
  const layout = newsLayout([...folded, video, later, sooner, past, old] as never, NOW);
  assert.equal(layout.hero?.id, 'a', 'à la une = scoop le plus récent');
  assert.deepEqual(layout.videos.map(entry => entry.id), ['v']);
  assert.deepEqual(layout.upcoming.map(entry => entry.id), ['r1', 'r2'], 'sorties à venir, la plus proche d’abord');
  assert.deepEqual(layout.rows.map(entry => entry.id), ['c', 'r0', 'o'], 'le reste en liste');
  assert.equal(newsLayout([old] as never, NOW).hero, null, 'pas de une avec un scoop de plus de 7 jours');
  assert.equal(videoThumbnail('abc'), 'https://i.ytimg.com/vi/abc/hqdefault.jpg');
});
