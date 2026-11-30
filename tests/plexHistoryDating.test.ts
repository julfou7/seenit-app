import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { datePlexWatchedRecord, describePlexDatingSkip, readPlexAccountProgress, summarizePlexDatingSkips, withPlexDate } from '../src/features/plex/plexDating.ts';
import { attachPlexAccountEventIdentity, buildPlexActivityDatingItems, isIdentitylessPlexHistoryRaw, buildPlexLibraryIdentity, collectPlexActivityDates, hydratePlexActivityEntry, isExcludedAccountHistoryEntry, isOwnerPmsHistoryEntry, normalizePlexAccountHistoryNode, pickPlexProvenViewedAt, reconcileAccountHistoryWithLibraries, readPlexAccountHistoryDate, readPlexActivityDates, PLEX_ACCOUNT_HISTORY_DATED_QUERY, PLEX_ACTIVITY_FEED_MAX_PAGES, PLEX_ACTIVITY_FEED_QUERY, type PlexActivityDate } from '../src/features/plex/plexAccountHistory.ts';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
// #977 : la chaîne de la synchro complète vit hors de `startServer`, dans le module appelé par la route.
const backend = () => read('server.ts') + read('src/features/runtime/plexHistoryPipeline.ts');
const VIEWED = Date.UTC(2026, 9, 28, 20, 15);

test('SEENIT-PLEX-005 #954 : le Watch History du compte apporte la date de lecture, même d’un film supprimé du serveur', () => {
  assert.match(PLEX_ACCOUNT_HISTORY_DATED_QUERY, /nodes \{\n\s+id\n\s+date\n/);
  assert.equal(readPlexAccountHistoryDate('2026-10-28T20:15:00.000Z'), VIEWED);
  assert.equal(readPlexAccountHistoryDate(VIEWED / 1000), VIEWED);
  assert.equal(readPlexAccountHistoryDate(null), null);
  const node = normalizePlexAccountHistoryNode({ id: 'h1', date: '2026-10-28T20:15:00.000Z', metadataItem: { type: 'movie', guid: 'plex://movie/abc', title: 'Spider-Man: Brand New Day' } });
  assert.equal(node.viewedAt, VIEWED);
  assert.equal('viewedAt' in normalizePlexAccountHistoryNode({ id: 'h2', metadataItem: { type: 'movie', guid: 'plex://movie/def' } }), false, 'sans date, aucune date inventée');
  const server = backend();
  // Décision du 12/11/2026 : seul un état courant explicitement non vu écarte l'événement (hors datation seule, v1.4.304).
  assert.match(server, /if \(isExcludedAccountHistoryEntry\(entry\)\) return null;/);
  assert.equal(isExcludedAccountHistoryEntry({ sourceKind: 'account-history', accountCurrentWatched: false }), true);
  assert.equal(isExcludedAccountHistoryEntry({ sourceKind: 'account-history', accountCurrentWatched: null }), false);
  assert.doesNotMatch(server, /entry\?\.sourceKind === 'account-history' && entry\?\.accountCurrentWatched !== true\) continue;/);
  assert.match(server, /runQuery\(PLEX_ACCOUNT_HISTORY_DATED_QUERY, 'dated'\)/);
  assert.match(server, /viewedAtKnown: Boolean\(provenViewed\)/);
});

test('SEENIT-PLEX-005 #954 : un Vu déjà connu sans date prouvée reçoit la date Plex, jamais un Vu SeenIt', () => {
  // Film importé de TV Time sans enregistrement « movie » : daté par Plex.
  assert.deepEqual(datePlexWatchedRecord(undefined, VIEWED), { watchedAt: VIEWED, watchedTimeKnown: true, source: 'plex' });
  // Import TV Time daté à l'instant de l'import : la lecture Plex le remplace.
  assert.equal(datePlexWatchedRecord({ watchedAt: 1, source: 'tvtime' }, VIEWED)?.watchedAt, VIEWED);
  assert.equal(datePlexWatchedRecord({ watchedAt: 1, importedFrom: 'tvtime' }, VIEWED)?.watchedAt, VIEWED);
  // Heure inconnue : datée.
  assert.equal(datePlexWatchedRecord({ watchedAt: 5, watchedTimeKnown: false }, VIEWED)?.watchedTimeKnown, true);
  // Jamais : un Vu SeenIt, un Vu déjà Plex, un ancien Vu daté, ou sans date Plex prouvée.
  assert.equal(datePlexWatchedRecord({ watchedAt: 9, source: 'seenit' }, VIEWED), null);
  assert.equal(datePlexWatchedRecord({ watchedAt: 9, plexImported: true, watchedTimeKnown: true }, VIEWED), null, 'Vu Plex déjà daté à l’heure prouvée');
  // Retour v1.4.302 : un ancien Vu sans étiquette ni heure prouvée est daté ; seule une heure prouvée le protège.
  assert.equal(datePlexWatchedRecord({ watchedAt: 9 }, VIEWED)?.watchedAt, VIEWED);
  assert.equal(datePlexWatchedRecord({ watchedAt: 9, watchedTimeKnown: true }, VIEWED), null, 'heure prouvée sans étiquette : inchangé');
  assert.equal(datePlexWatchedRecord(undefined, null), null);
  assert.equal('plexImported' in (datePlexWatchedRecord(undefined, VIEWED) || {}), false, 'la date ne donne pas à Plex la propriété du Vu');
  const show = { episodeRecords: { movie: { watchedAt: 1, source: 'tvtime' } }, lastWatchedAt: 1 };
  const dated = withPlexDate(show, 'movie', VIEWED);
  assert.equal(dated?.lastWatchedAt, VIEWED);
  assert.equal(withPlexDate({ episodeRecords: { movie: { watchedAt: 9, source: 'seenit' } } }, 'movie', VIEWED), null);
  assert.deepEqual(readPlexAccountProgress({ plexAccountHistoryItems: 340, plexAccountCurrentUnwatched: 2 }), { history: 340, unwatched: 2, dated: false, datedCount: 0, mode: 'inconnu' });
  assert.equal(readPlexAccountProgress({ plexAccountHistoryItems: 75, plexAccountHistoryMode: 'dated' })?.dated, true);
  assert.equal(readPlexAccountProgress({}), undefined);
  const engine = read('src/features/plex/plexSyncEngine.ts');
  assert.match(engine, /const provenViewedAt = rawViewed && item\.viewedAtKnown !== false \? viewedTimestamp : null;/);
  assert.equal((engine.match(/skipAlreadyWatchedEpisode\(matchedShow, seasonNum, episodeNum, provenViewedAt\)/g) || []).length, 3);
  assert.equal((engine.match(/skipAlreadyWatchedMovie\(matchedMovie, provenViewedAt\)/g) || []).length, 3);
  assert.match(read('src/components/HomeSyncIndicator.tsx'), /<strong>Historique du compte<\/strong>/);
});

test('SEENIT-PLEX-005 retour v1.4.296 : la complète lit aussi l’historique de ses serveurs, filtré sur le titulaire', () => {
  // 29 lectures en rapide contre 14 médias en complète : l'historique PMS garde les films supprimés après lecture.
  const server = backend();
  assert.match(server, /if \(delta \|\| usePmsHistoryInFull \|\| owned\) \{/);
  assert.match(server, /const ownItems = items\.filter\(item => isOwnerPmsHistoryEntry\(item, owned\)\);/);
  // L'historique d'un serveur dont on est titulaire contient les lectures de ses amis : seul le compte local 1 est le sien.
  assert.equal(isOwnerPmsHistoryEntry({ accountID: 1 }, true), true);
  assert.equal(isOwnerPmsHistoryEntry({ accountID: '1' }, true), true);
  assert.equal(isOwnerPmsHistoryEntry({ accountID: 2 }, true), false);
  assert.equal(isOwnerPmsHistoryEntry({}, true), true, 'sans compte, l’entrée reste (ancien comportement)');
  assert.equal(isOwnerPmsHistoryEntry({ accountID: 7 }, false), true, 'serveur partagé : Plex ne renvoie que l’historique du jeton');
  // Un Vu Plex resté en « heure inconnue » est redaté par la lecture prouvée ; un Vu Plex à l'heure connue ne bouge pas.
  assert.equal(datePlexWatchedRecord({ watchedAt: 5, watchedTimeKnown: false, plexImported: true }, VIEWED)?.watchedAt, VIEWED);
  // Retour v1.4.301 : un Vu Plex d'une ancienne synchro (heure non prouvée, souvent l'instant de l'import) est daté ;
  // un Vu Plex à l'heure prouvée ne bouge plus.
  assert.equal(datePlexWatchedRecord({ watchedAt: 5, plexImported: true }, VIEWED)?.watchedAt, VIEWED);
  assert.equal(datePlexWatchedRecord({ watchedAt: 5, source: 'plex' }, VIEWED)?.watchedTimeKnown, true);
  assert.equal(datePlexWatchedRecord({ watchedAt: 5, plexImported: true, watchedTimeKnown: true }, VIEWED), null);
  assert.equal(datePlexWatchedRecord({ watchedAt: 5 }, VIEWED)?.source, 'plex', 'origine inconnue sans heure prouvée : daté par Plex (journal v1.4.302)');
  assert.equal(datePlexWatchedRecord({ watchedAt: 5, watchedTimeKnown: true, source: 'tvtime' }, VIEWED)?.watchedAt, VIEWED, 'un import TV Time est toujours daté');
});

test('SEENIT-PLEX-012 retour v1.4.297 : % de serveur stable (tailles de section connues d’emblée) et diagnostic de l’historique du compte', () => {
  const server = backend();
  assert.match(server, /X-Plex-Container-Start=0&X-Plex-Container-Size=0/);
  assert.match(server, /if \(totalsKnown\) syncProgress\.serverItems\(serverId, 0, sizes\.flat\(\)\.reduce/);
  assert.match(server, /syncProgress\.serverItems\(serverId, count, ctx\.totalsKnown \? undefined : totalSize\)/);
  assert.match(server, /sourceStats\.plexAccountHistoryMode = accountHistory\.queryMode;/);
  assert.match(read('src/components/HomeSyncIndicator.tsx'), /progress\.account\.dated === false \? 'ok · sans heure' : 'ok'/);
  assert.match(read('src/features/plex/plexSyncEngine.ts'), /appLogger\.info\('plex', `\[Plex Sync\] \$\{history\?\.length \|\| 0\} visionnage\(s\)/);
});

test('SEENIT-PLEX-005 retour v1.4.298 : les dates du fil Activité de Plex datent l’historique du compte par GUID exact', () => {
  // Journal terrain du 12/11 : 27 lignes d'historique serveur sans identité (médias supprimés), historique du compte sans heure.
  assert.match(PLEX_ACTIVITY_FEED_QUERY, /activityFeed\(first: \$first, after: \$after, types: \[WATCH_HISTORY\]\)/);
  assert.match(PLEX_ACTIVITY_FEED_QUERY, /\.\.\. on ActivityWatchHistory \{\n\s+id\n\s+date\n\s+metadataItem \{ id guid type \}/);
  const payload = { data: { activityFeed: { nodes: [
    { __typename: 'ActivityWatchHistory', date: '2026-10-28T20:15:00.000Z', metadataItem: { guid: 'plex://movie/spider' } },
    { __typename: 'ActivityWatchHistory', date: null, metadataItem: { guid: 'plex://movie/sans-date' } },
    { __typename: 'ActivityRating', metadataItem: { guid: 'plex://movie/note' } },
  ] } } };
  assert.deepEqual(readPlexActivityDates(payload), [{ guid: 'plex://movie/spider', viewedAt: VIEWED, type: '' }]);
  assert.deepEqual(readPlexActivityDates(null), []);
  const server = backend();
  assert.match(server, /if \(!item\.viewedAt && dated\) item\.viewedAt = dated\.viewedAt;/);
  // Revue Codex #963 : une page suivante en échec garde les dates déjà lues (retour { dates, error }).
  assert.match(server, /return \{ dates, events, error: activityCaught instanceof Error \? activityCaught\.message : String\(activityCaught\) \};/);
  assert.match(server, /sourceStats\.plexAccountHistoryDateError = \[accountHistory\.datedError, accountHistory\.activityError\]/);
  assert.deepEqual(readPlexAccountProgress({ plexAccountHistoryItems: 75, plexAccountHistoryDated: 60, plexAccountHistoryMode: 'activity' }), { history: 75, unwatched: 0, dated: true, datedCount: 60, mode: 'activity' });
  assert.equal(readPlexAccountProgress({ plexAccountHistoryItems: 75, plexAccountHistoryDateError: 'Cannot query field "date"' })?.dateError, 'Cannot query field "date"');
  // Terrain v1.4.299 : le journal (150 lignes) perdait la ligne écrite au début ; elle suit désormais le bilan, et la raison s'affiche dans le panneau.
  const engine = read('src/features/plex/plexSyncEngine.ts');
  assert.ok(engine.indexOf('[Plex Sync] Historique du compte :') > engine.indexOf('[Plex Sync] Bilan :'));
  assert.match(read('src/components/HomeSyncIndicator.tsx'), /Plex ne donne pas l’heure : \{progress\.account\.dateError\.slice\(0, 140\)\}/);
});

test('SEENIT-PLEX-005 retour v1.4.304 : le fil Activité complet date un Vu connu même absent du Watch History', () => {
  // Relevé du 13/11 : watchHistory = 80 visionnages depuis 01/2023 ; fil Activité = 2025 depuis 05/2018, dont Coco
  // (15/07/2018) et Dunkerque (01/07/2020), présents non vus sur le serveur d'un ami et absents du Watch History.
  const COCO = Date.parse('2018-07-15T00:13:16.000Z');
  const COCO_REVU = Date.parse('2021-03-01T20:00:00.000Z');
  const dates = new Map<string, PlexActivityDate>();
  collectPlexActivityDates(dates, { data: { activityFeed: { nodes: [
    { __typename: 'ActivityWatchHistory', date: '2026-11-12T18:17:00.000Z', metadataItem: { guid: 'plex://movie/mario', type: 'MOVIE' } },
    { __typename: 'ActivityWatchHistory', date: '2021-03-01T20:00:00.000Z', metadataItem: { guid: 'plex://movie/coco', type: 'MOVIE' } },
    { __typename: 'ActivityWatchHistory', date: '2020-01-01T10:00:00.000Z', metadataItem: { guid: 'plex://episode/e1', type: 'EPISODE' } },
    { __typename: 'ActivityWatchHistory', date: '2019-01-01T10:00:00.000Z', metadataItem: { guid: 'plex://season/s1', type: 'SEASON' } },
  ] } } });
  // Page suivante (plus ancienne) : la lecture la plus récente déjà vue reste celle retenue.
  collectPlexActivityDates(dates, { data: { activityFeed: { nodes: [
    { __typename: 'ActivityWatchHistory', date: '2018-07-15T00:13:16.000Z', metadataItem: { guid: 'plex://movie/coco', type: 'MOVIE' } },
    { __typename: 'ActivityWatchHistory', date: '2018-08-01T10:00:00.000Z', metadataItem: { guid: 'plex://movie/supprime', type: 'MOVIE' } },
  ] } } });
  assert.equal(dates.get('plex://movie/coco')?.viewedAt, COCO_REVU);
  assert.notEqual(COCO, COCO_REVU);

  const items = buildPlexActivityDatingItems([{ guid: 'plex://movie/mario' }], dates);
  assert.deepEqual(items.map(item => [item.guid, item.type, item.accountActivityOnly]), [
    ['plex://movie/coco', 'movie', true],
    ['plex://episode/e1', 'episode', true],
    ['plex://movie/supprime', 'movie', true],
  ], 'déjà dans le Watch History ou saison : pas de doublon');
  assert.ok(items.every(item => item.title === ''), 'aucun titre transporté : identité par GUID exact uniquement');

  // Filtre par bibliothèque : présent non vu → datation seule ; vu → la bibliothèque porte sa date ; absent → écarté.
  const entries: Array<{ sourceKind: string; raw: { guid: string; viewedAt?: number }; datingOnly?: boolean; accountActivityOnly?: boolean }> = [
    ...items.map(item => ({ sourceKind: 'account-history', raw: { guid: item.guid, viewedAt: item.viewedAt }, datingOnly: true, accountActivityOnly: true })),
    { sourceKind: 'library-watched', raw: { guid: 'plex://episode/e1' } },
    { sourceKind: 'account-history', raw: { guid: 'plex://movie/hors-bibliotheque', viewedAt: VIEWED } },
  ];
  const reconciled = reconcileAccountHistoryWithLibraries(entries, new Set(['plex://movie/coco', 'plex://episode/e1']));
  assert.deepEqual(reconciled.entries.map(entry => [entry.raw.guid, entry.sourceKind, entry.datingOnly === true]), [
    ['plex://movie/coco', 'account-history', true],
    ['plex://episode/e1', 'library-watched', false],
    ['plex://movie/hors-bibliotheque', 'account-history', false],
  ]);
  assert.equal(reconciled.activityDropped, 1);
  assert.equal(reconciled.removed, 0, 'un doublon du fil Activité ne réduit pas le compte du Watch History');
  // Sans bibliothèque lue, aucune entrée du seul fil Activité ne survit ; le Watch History reste inchangé.
  assert.deepEqual(reconcileAccountHistoryWithLibraries(entries, new Set()).entries.map(entry => entry.raw.guid), ['plex://episode/e1', 'plex://movie/hors-bibliotheque']);

  // Coco est non vu au compte aujourd'hui (viewCount 0) : la datation seule passe quand même, sans jamais créer de Vu.
  assert.equal(isExcludedAccountHistoryEntry({ sourceKind: 'account-history', accountCurrentWatched: false, datingOnly: true }), false);
  assert.equal(isExcludedAccountHistoryEntry({ sourceKind: 'account-history', accountCurrentWatched: false }), true);
  assert.equal(isExcludedAccountHistoryEntry({ sourceKind: 'library-watched', accountCurrentWatched: false }), false);

  const server = backend();
  assert.match(server, /const activityTask = fetchPlexActivityFeedDates\(\);/, 'le fil est lu à chaque full, pas seulement sans date');
  assert.match(server, /for \(let page = 0; page < PLEX_ACTIVITY_FEED_MAX_PAGES; page\+\+\)/);
  assert.match(server, /throw new Error\(`Fil Activité Plex plafonné/);
  assert.equal(PLEX_ACTIVITY_FEED_MAX_PAGES >= 100, true);
  assert.match(server, /if \(entry\?\.accountActivityOnly === true\) continue;/, 'jamais d’état courant depuis le seul fil');
  assert.match(server, /if \(isExcludedAccountHistoryEntry\(entry\)\) return null;/);
  assert.match(server, /if \(!delta\) \{\n\s+const reconciled = reconcilePlexFullSyncSources\(allRawItems, \{ libraryGuids: currentLibraryGuids, libraryIdentityByGuid, activityEvents: accountActivityEvents \}\);/);
  assert.equal(readPlexAccountProgress({ plexAccountHistoryItems: 80, plexAccountActivityItems: 1945, plexAccountHistoryMode: 'dated' })?.activity, 1945);
  assert.match(read('src/features/plex/plexSyncEngine.ts'), /lu\(s\) dans le seul fil Activité/);
});

test('SEENIT-PLEX-005 retour v1.4.307 : une ligne d’historique serveur sans aucune identité n’est jamais une erreur', () => {
  // Synchro du 13/11 : « 3 non résolus » = Coco (11/10/2026), La Petite Sirène, une 2e lecture de Dexter S1E2 sur
  // PC-JULIAN, médias supprimés : type, titre, date, librarySectionID, originallyAvailableAt — rien d'autre.
  const deleted = { type: 'movie', title: 'Coco', viewedAt: 1791707870, accountID: 1, librarySectionID: '1', originallyAvailableAt: '2017-11-22', historyKey: '/status/sessions/history/40' };
  assert.equal(isIdentitylessPlexHistoryRaw(deleted), true);
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, guid: 'plex://movie/coco' }), false, 'identifiée par la lecture du compte');
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, ratingKey: '559', key: '/library/metadata/559' }), false, 'média encore présent');
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, thumb: '/library/metadata/559/thumb/1' }), false, 'clé déductible de la vignette');
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, type: 'episode', grandparentKey: '/library/metadata/12' }), false, 'série retrouvable');
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, Guid: [] }), true);
  // Revue Codex #982 (P2) : toutes les formes d'identité déjà prises en charge par la résolution.
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, metadataItemId: '559' }), false, 'metadataItemId');
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, type: 'episode', grandparentArt: '/library/metadata/12/art/1' }), false, 'grandparentArt');
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, type: 'episode', grandparentGuids: [{ id: 'tmdb://1411' }] }), false, 'grandparentGuids');
  assert.equal(isIdentitylessPlexHistoryRaw({ ...deleted, Guid: [{ id: 'imdb://tt2380307' }] }), false, 'Guid externe');
  const server = backend();
  // Écartée après l'identification par la lecture du compte et avant l'enrichissement, en full comme en delta.
  const drop = server.indexOf("if (entry.sourceKind === 'pms-history' && isIdentitylessPlexHistoryRaw(entry.raw)) {");
  assert.ok(drop > server.indexOf('const reconciled = reconcilePlexFullSyncSources(allRawItems'));
  assert.ok(drop < server.indexOf('const enrichEntry = createPlexHistoryEnricher('));
  assert.match(server, /allRawItems\.splice\(index, 1\);\n\s+sourceStats\.pmsHistoryWithoutIdentity\+\+;/);
});

test('SEENIT-PLEX-005 retour v1.4.306 : une ligne d’historique serveur sans identité reprend le GUID de la même lecture du compte', () => {
  // Relevé du 13/11 : PC-JULIAN garde « Harry Potter et les Reliques de la mort - 2ème partie », film, 03/12/2024 21:32:05,
  // sans guid/ratingKey/key ; le fil Activité du compte a la même lecture à 0 s avec un GUID.
  const HP = Date.parse('2024-12-03T20:32:05.000Z');
  const events = [
    { guid: 'plex://movie/hp7-2', viewedAt: HP, type: 'movie' },
    { guid: 'plex://episode/dexter-1x2', viewedAt: Date.parse('2025-07-23T18:46:21.000Z'), type: 'episode' },
    { guid: 'plex://movie/a', viewedAt: Date.parse('2026-01-01T10:00:00.000Z'), type: 'movie' },
    { guid: 'plex://movie/b', viewedAt: Date.parse('2026-01-01T10:00:00.500Z'), type: 'movie' },
  ];
  const entries: Array<{ sourceKind: string; raw: Record<string, unknown> }> = [
    { sourceKind: 'pms-history', raw: { type: 'movie', title: 'Harry Potter et les Reliques de la mort - 2ème partie', viewedAt: HP / 1000 } },
    { sourceKind: 'pms-history', raw: { type: 'episode', title: 'Camera Shy', viewedAt: Date.parse('2025-07-23T18:48:30.000Z') / 1000 } },
    { sourceKind: 'pms-history', raw: { type: 'movie', title: 'Deux lectures au même instant', viewedAt: Date.parse('2026-01-01T10:00:00.000Z') / 1000 } },
    { sourceKind: 'pms-history', raw: { type: 'episode', title: 'Type différent', viewedAt: HP / 1000 } },
    { sourceKind: 'pms-history', raw: { type: 'movie', ratingKey: '559', viewedAt: HP / 1000 } },
    { sourceKind: 'library-watched', raw: { type: 'movie', viewedAt: HP / 1000 } },
  ];
  const result = attachPlexAccountEventIdentity(entries, events);
  assert.equal(entries[0].raw.guid, 'plex://movie/hp7-2');
  assert.equal(entries[0].raw.identityFromAccountEvent, true);
  assert.equal(entries[0].raw.viewedAt, HP / 1000, 'la date reste celle de l’historique serveur');
  assert.equal(entries[1].raw.guid, undefined, '129 s d’écart : pas la même lecture');
  assert.equal(entries[2].raw.guid, undefined, 'deux GUID possibles : aucun choix');
  assert.equal(entries[3].raw.guid, undefined, 'même instant mais autre type');
  assert.equal(entries[4].raw.guid, undefined, 'ligne déjà identifiée par son ratingKey');
  assert.equal(entries[5].raw.guid, undefined, 'seul l’historique serveur est concerné');
  assert.deepEqual(result, { matched: 1, unmatched: 3 });

  const server = backend();
  assert.match(server, /const correlated = attachPlexAccountEventIdentity\(out, context\.activityEvents\);/);
  assert.match(server, /entry\.sourceKind === 'pms-history' && originalRaw\.identityFromAccountEvent === true/);
  assert.match(server, /lastViewedAt: undefined, viewCount: undefined, viewedAt: originalRaw\.viewedAt/, 'ni date ni état du provider');
  assert.match(server, /collectPlexActivityEvents\(events, payload\);/);
});

test('SEENIT-PLEX-005 retour v1.4.306 : la réparation de l’index vu n’invente jamais de date de visionnage', () => {
  // Revue Codex #978 (P2) : poser updatedAt/createdAt comme watchedAt ferait compter un visionnage fictif dans les
  // chiffres par période. Sans date prouvée, la réparation n'ajoute que la clé ; seul un enregistrement Plex daté suit.
  const engine = read('src/features/plex/plexSyncEngine.ts');
  assert.equal((engine.match(/repaired(Show|Movie)\.seenEpisodes = \[\.\.\.new Set\(/g) || []).length, 2);
  assert.doesNotMatch(engine, /repairPlexSeenIndex|watchedAt: (Number\()?(repaired|current)\w*\.(updatedAt|createdAt)/);
  // Un Vu sans enregistrement reçoit la date prouvée de Plex, et seulement elle.
  assert.equal(datePlexWatchedRecord(undefined, VIEWED)?.watchedAt, VIEWED);
  assert.equal(datePlexWatchedRecord(undefined, null), null);
});

test('SEENIT-PLEX-005 retour v1.4.305 : une entrée du fil Activité reprend l’identité de bibliothèque et ne bloque jamais la synchro', () => {
  // Synchro terrain du 13/11 (v1.4.304) : 757 épisodes du fil « Série inconnue », 730 identités à retenter, synchro
  // incomplète. Un appel provider par entrée échouait en masse ; l'identité vient désormais de la bibliothèque lue.
  const episode = { guid: 'plex://episode/poi-1x1', Guid: [{ id: 'tvdb://1' }], title: 'Pilote', parentIndex: 1, index: 1, grandparentTitle: 'Person of Interest', grandparentGuid: 'plex://show/poi', lastViewedAt: 1, viewCount: 0 };
  const identity = buildPlexLibraryIdentity(episode, 'episode', 1411);
  assert.deepEqual(identity, { type: 'episode', guid: 'plex://episode/poi-1x1', Guid: [{ id: 'tvdb://1' }], title: 'Pilote', parentIndex: 1, index: 1, grandparentTitle: 'Person of Interest', grandparentGuid: 'plex://show/poi', grandparentGuids: ['tmdb://1411'] });
  assert.equal('lastViewedAt' in identity || 'viewCount' in identity, false, 'aucune date ni état de lecture de bibliothèque');
  const movie = buildPlexLibraryIdentity({ guid: 'plex://movie/coco', Guid: [{ id: 'tmdb://354912' }], title: 'Coco', year: 2017, lastViewedAt: 9 }, 'movie');
  assert.deepEqual(movie, { type: 'movie', guid: 'plex://movie/coco', Guid: [{ id: 'tmdb://354912' }], title: 'Coco', year: 2017 });

  const COCO = Date.parse('2018-07-15T00:13:16.000Z');
  const entry = { sourceKind: 'account-history', datingOnly: true, accountActivityOnly: true, raw: { guid: 'plex://movie/coco', viewedAt: COCO, type: 'movie', title: '' } };
  const hydrated = hydratePlexActivityEntry(entry, movie);
  assert.equal(hydrated?.raw.viewedAt, COCO);
  assert.equal(hydrated?.accountViewedAt, COCO);
  assert.equal(hydrated?.raw.title, 'Coco');
  assert.equal(hydrated?.datingOnly, true);
  assert.equal(pickPlexProvenViewedAt(hydrated, hydrated!.raw, hydrated!.raw), COCO);
  assert.equal(hydratePlexActivityEntry(entry, undefined), null, 'sans identité de bibliothèque, écartée');

  const server = backend();
  assert.match(server, /if \(entry\.sourceKind === 'account-history' && entry\.accountActivityOnly !== true && typeof meta\?\.guid === 'string'\)/, 'aucun appel provider pour le fil seul');
  assert.match(server, /hydratePlexActivityEntry\(entry, context\.libraryIdentityByGuid\.get\(guid\)\)/);
  assert.equal((server.match(/libraryIdentityByGuid\.set\(/g) || []).length, 2, 'films et épisodes de bibliothèque');
  // Client : une datation seule non résolue n'est jamais une identité à retenter, et sans Vu local pas de TMDB.
  const engine = read('src/features/plex/plexSyncEngine.ts');
  assert.equal((engine.match(/if \(item\.datingOnly === true\) \{ datingOnlySkipped\+\+; continue; \}/g) || []).length, 3);
  assert.equal((engine.match(/if \(item\.datingOnly === true && guidTmdbId && !(matchedShow|matchedMovie)\) \{ datingOnlySkipped\+\+; continue; \}/g) || []).length, 2);
  const coordinates = engine.indexOf('if (!Number.isFinite(seasonNum) || !Number.isFinite(episodeNum)) {');
  assert.ok(engine.indexOf('datingOnlySkipped++', coordinates) < engine.indexOf('retryableUnresolvedCount++', coordinates), 'avant tout compte à retenter');
});

test('SEENIT-PLEX-005 retour v1.4.304 : la date de l’historique du compte prime sur le lastViewedAt du provider', () => {
  // Coco au provider Plex : lastViewedAt 04/09/2026 (marquage), viewCount 0 ; lecture réelle du fil : 15/07/2018.
  const COCO = Date.parse('2018-07-15T00:13:16.000Z');
  const PROVIDER = 1788511364;
  const enriched = { guid: 'plex://movie/coco', lastViewedAt: PROVIDER, viewedAt: COCO };
  assert.equal(pickPlexProvenViewedAt({ sourceKind: 'account-history', accountViewedAt: COCO }, enriched, enriched), COCO);
  // Sans date d'événement, le provider reste le repli ; les autres sources gardent leur ordre de preuve.
  assert.equal(pickPlexProvenViewedAt({ sourceKind: 'account-history' }, enriched, enriched), PROVIDER);
  assert.equal(pickPlexProvenViewedAt({ sourceKind: 'library-watched', accountViewedAt: COCO }, { lastViewedAt: 1 }, {}), 1);
  assert.equal(pickPlexProvenViewedAt({ sourceKind: 'pms-history' }, {}, { viewedAt: 2 }), 2);
  assert.equal(pickPlexProvenViewedAt({ sourceKind: 'pms-history' }, {}, { createdAt: 3 }), undefined, 'createdAt ne prouve jamais une lecture');
  const server = backend();
  assert.match(server, /entry = \{ \.\.\.entry, raw, accountCurrentWatched, accountViewedAt: originalRaw\.viewedAt \};/);
  assert.match(server, /const provenViewed = pickPlexProvenViewedAt\(entry, meta, raw\);/);
});

test('SEENIT-PLEX-005 retour v1.4.300 : un film présent mais non vu chez un ami garde la date de sa lecture faite ailleurs', () => {
  // Terrain du 12/11 : « 75 daté(s) » dans l'historique du compte, mais « 0 Vu daté(s) » : Coco, vu sur PC-JULIAN puis
  // supprimé, existe encore (non vu) dans la bibliothèque d'Émile ; son événement daté était retiré comme doublon.
  const entries: Array<{ sourceKind: string; raw: { guid: string; viewedAt?: number; lastViewedAt?: number }; datingOnly?: boolean }> = [
    { sourceKind: 'account-history', raw: { guid: 'plex://movie/coco', viewedAt: VIEWED } },
    { sourceKind: 'account-history', raw: { guid: 'plex://movie/vu-ailleurs', viewedAt: VIEWED } },
    { sourceKind: 'account-history', raw: { guid: 'plex://movie/supprime', viewedAt: VIEWED } },
    { sourceKind: 'library-watched', raw: { guid: 'plex://movie/vu-ailleurs', lastViewedAt: VIEWED / 1000 } },
    { sourceKind: 'pms-history', raw: { guid: 'plex://movie/coco' } },
  ];
  const libraries = new Set(['plex://movie/coco', 'plex://movie/vu-ailleurs']);
  const result = reconcileAccountHistoryWithLibraries(entries, libraries);
  assert.equal(result.removed, 1, 'vu dans une bibliothèque : la bibliothèque porte déjà la date');
  assert.equal(result.datingOnly, 1);
  assert.deepEqual(result.entries.map(entry => [entry.raw.guid, entry.sourceKind, entry.datingOnly === true]), [
    ['plex://movie/coco', 'account-history', true],
    ['plex://movie/supprime', 'account-history', false],
    ['plex://movie/vu-ailleurs', 'library-watched', false],
    ['plex://movie/coco', 'pms-history', false],
  ]);
  assert.equal(reconcileAccountHistoryWithLibraries(entries, new Set()).entries.length, entries.length);
  // Côté client, datingOnly date un Vu connu et n'en crée jamais (sinon l'état non vu de la bibliothèque le retirerait).
  const engine = read('src/features/plex/plexSyncEngine.ts');
  // Revue Codex #969 : l'entrée passe d'abord par le cache de résolution et TMDB (GUID Plex/IMDb seul), puis s'arrête
  // juste avant toute création de Vu, une fois pour les épisodes et une fois pour les films.
  const guard = /\n\s+if \(item\.datingOnly === true\) continue;[^\n]*\n\s+if \((matchedShow|matchedMovie)\) \{/g;
  assert.deepEqual([...engine.matchAll(guard)].map(match => match[1]), ['matchedShow', 'matchedMovie']);
  assert.ok(engine.indexOf('if (item.datingOnly === true) continue;') > engine.indexOf('tmdbData = await resolveAndCachePlexItem(cacheKey, item);'));
  assert.doesNotMatch(engine, /provenViewedAt\) \|\| item\.datingOnly/);
  const server = backend();
  assert.match(server, /reconcileAccountHistoryWithLibraries\(entries, context\.libraryGuids\)/);
  assert.match(server, /\.\.\.\(entry\.datingOnly === true \? \{ datingOnly: true \} : \{\}\)/);
  assert.doesNotMatch(server, /if \(guid && currentLibraryGuids\.has\(guid\)\) \{\n\s+allRawItems\.splice/);
  assert.equal(readPlexAccountProgress({ plexAccountHistoryItems: 75, plexAccountHistoryDatingOnly: 40, plexAccountHistoryMode: 'dated' })?.datingOnly, 40);
  // Un Vu daté par Plex ne devient pas un Vu Plex : l'état non vu de la bibliothèque ne peut donc pas le retirer.
  assert.equal('plexImported' in (datePlexWatchedRecord({ watchedAt: 1, watchedTimeKnown: false }, VIEWED) || {}), false);
});

test('SEENIT-PLEX-005 retour v1.4.301 : un Vu Plex créé note si son heure est prouvée, et le bilan dit pourquoi un Vu reste sans date', () => {
  const engine = read('src/features/plex/plexSyncEngine.ts');
  assert.equal((engine.match(/plexImported: true, watchedTimeKnown: provenViewedAt !== null,/g) || []).length, 4, 'les quatre créations de Vu Plex');
  assert.match(engine, /\$\{datedCount\} Vu daté\(s\) par Plex\.\$\{datingOnlySkipped \? [^\n]*\}\$\{summarizePlexDatingSkips\(notDated\)\}/);
  assert.equal(describePlexDatingSkip('Coco', { watchedAt: 9, watchedTimeKnown: true, plexImported: true }, VIEWED), 'Coco : heure déjà prouvée (plex)');
  assert.equal(describePlexDatingSkip('Le Robot sauvage', { watchedAt: 9, source: 'seenit' }, VIEWED), 'Le Robot sauvage : Vu SeenIt');
  assert.equal(describePlexDatingSkip('Mario', undefined, null), 'Mario : sans date Plex prouvée');
  assert.equal(summarizePlexDatingSkips([]), '');
  assert.equal(summarizePlexDatingSkips(['A : Vu SeenIt', 'B : Vu SeenIt', 'C : sans date Plex prouvée'], 2), ' Non datés : 2 Vu SeenIt, 1 sans date Plex prouvée — A : Vu SeenIt ; B : Vu SeenIt ; …');
});
