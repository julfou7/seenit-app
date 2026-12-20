import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FRIEND_CARD_ITEM_LIMIT,
  FriendError,
  applyFriendAccept,
  applyFriendRecommendation,
  applyFriendRemoval,
  applyFriendRequest,
  buildFriendsOverview,
  emptyFriendGraph,
  formatFriendCode,
  friendDisplayName,
  friendPhotoUrl,
  generateFriendCode,
  normalizeFriendCard,
  normalizeFriendGraph,
  normalizeFriendCardItems,
  normalizeFriendCode,
  normalizeFriendHistory,
  type FriendCard,
} from '../src/features/friends/friendsCore.ts';
import { createMediaNotificationColdStartBuffer } from '../src/features/notifications/mediaNotificationActionColdStart.ts';
import { buildFriendCardHistory, buildFriendCardItems, friendCardSignature, friendPosterPath } from '../src/features/friends/friendCardBuilder.ts';
import { describeFriendOnMedia, formatFriendAgo, friendsOnMedia } from '../src/features/friends/friendPresentation.ts';
import { afterHistorySettles, bothWaiting, friendHistoryRows, friendSameEpisode, friendTogether, recommendableTitles } from '../src/features/friends/friendPage.ts';
import type { Show } from '../src/types.ts';

const NOW = Date.UTC(2026, 11, 2, 18, 0);

function show(patch: Partial<Show>): Show {
  return {
    id: 'doc', userId: 'me', tmdbId: 100, title: 'Les Veilleurs', mediaType: 'tv', posterPath: '/poster.jpg', backdropPath: null,
    status: 'watching', isArchived: false, updatedAt: NOW - 10_000, createdAt: 1, seenEpisodes: [], episodeRecords: {}, ...patch,
  } as Show;
}

test('SEENIT-SOCIAL-001 une demande acceptée crée une amitié réciproque', () => {
  const julian = emptyFriendGraph('Julian', 'AAAAAAAA');
  const ludo = emptyFriendGraph('Ludo', 'BBBBBBBB');
  assert.equal(applyFriendRequest('j', julian, 'l', ludo, NOW), false);
  assert.deepEqual(Object.keys(julian.outgoing), ['l']);
  assert.deepEqual(Object.keys(ludo.incoming), ['j']);
  assert.equal(julian.friends.l, undefined, 'une demande seule ne donne accès à rien');
  assert.throws(() => applyFriendRequest('j', julian, 'l', ludo, NOW), (error: unknown) => error instanceof FriendError && error.code === 'already_requested');

  applyFriendAccept('l', ludo, 'j', julian, NOW + 1);
  assert.deepEqual(Object.keys(julian.friends), ['l']);
  assert.deepEqual(Object.keys(ludo.friends), ['j']);
  assert.deepEqual([julian.outgoing, julian.incoming, ludo.outgoing, ludo.incoming], [{}, {}, {}, {}]);
  assert.equal(julian.friends.l.name, 'Ludo');
  assert.throws(() => applyFriendRequest('j', julian, 'l', ludo, NOW), (error: unknown) => error instanceof FriendError && error.code === 'already_friends');
  assert.throws(() => applyFriendRequest('j', julian, 'j', julian, NOW), (error: unknown) => error instanceof FriendError && error.code === 'self');
});

test('SEENIT-SOCIAL-001 deux demandes croisées deviennent une amitié, et retirer un ami le retire des deux côtés', () => {
  const julian = emptyFriendGraph('Julian', 'AAAAAAAA');
  const marie = emptyFriendGraph('Marie', 'CCCCCCCC');
  applyFriendRequest('m', marie, 'j', julian, NOW);
  assert.equal(applyFriendRequest('j', julian, 'm', marie, NOW), true);
  assert.ok(julian.friends.m && marie.friends.j);

  applyFriendRemoval('j', julian, 'm', marie);
  assert.deepEqual([julian.friends, marie.friends], [{}, {}]);

  // Refuser une demande reçue ou annuler une demande envoyée passe par le même retrait.
  applyFriendRequest('m', marie, 'j', julian, NOW);
  applyFriendRemoval('j', julian, 'm', marie);
  assert.deepEqual([julian.incoming, marie.outgoing], [{}, {}]);
  assert.throws(() => applyFriendAccept('j', julian, 'm', marie, NOW), (error: unknown) => error instanceof FriendError && error.code === 'not_found');
});

test('SEENIT-SOCIAL-001 le code ami est court, sans caractère ambigu, et la saisie est tolérante', () => {
  let seed = 7;
  const code = generateFriendCode(max => (seed = (seed * 16807) % 2147483647) % max);
  assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.equal(normalizeFriendCode(` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `), code);
  assert.equal(formatFriendCode('ABCD2345'), 'ABCD-2345');
  for (const invalid of ['ABCD-234', 'ABCD-23450', 'ABCD-O0I1', 42, null]) assert.equal(normalizeFriendCode(invalid), null);
  assert.equal(friendDisplayName('Ludovic Martin'), 'Ludovic');
  assert.equal(friendDisplayName('ludo@example.com'), 'Ami SeenIt', 'jamais l’adresse e-mail');
});

test('SEENIT-SOCIAL-001 la carte partagée est bornée et ne transporte que les champs prévus', () => {
  const many = Array.from({ length: FRIEND_CARD_ITEM_LIMIT + 20 }, (_, index) => ({ k: `tv:${index + 1}`, t: `Série ${index}`, st: 'watching', at: index, s: 1, e: 2, n: 2, tot: 10, plex: 'secret', downloadPath: '/data' }));
  const items = normalizeFriendCardItems([...many, { k: 'tv:1', t: 'doublon', st: 'watching', at: 9e12 }, { k: '../x', t: 'x', st: 'watching', at: 1 }, { k: 'movie:5', t: 'Film', st: 'pirate', at: 1 }]);
  assert.equal(items.length, FRIEND_CARD_ITEM_LIMIT);
  assert.equal(items[0].k, `tv:${FRIEND_CARD_ITEM_LIMIT + 20}`, 'les plus récents d’abord');
  for (const item of items) assert.deepEqual(Object.keys(item).sort(), ['at', 'e', 'k', 'n', 's', 'st', 't', 'tot']);
  assert.throws(() => normalizeFriendCardItems('nope'), FriendError);
  const movie = normalizeFriendCardItems([{ k: 'movie:9', t: 'Le Dernier Phare', st: 'completed', at: 1, s: 1, e: 1, r: 8, p: '/abc.jpg' }])[0];
  assert.deepEqual(movie, { k: 'movie:9', t: 'Le Dernier Phare', st: 'completed', at: 1, p: '/abc.jpg', r: 8 });
});

test('SEENIT-SOCIAL-001 un ami qui ne partage plus garde sa place sans carte, et rien ne vient des demandes', () => {
  const graph = emptyFriendGraph('Julian', 'AAAAAAAA');
  graph.friends = { l: { name: 'Ludo', at: 1 }, m: { name: 'Marie', at: 2 }, n: { name: 'Nina', at: 4 } };
  graph.outgoing = { s: { name: 'Sophie', at: 3 } };
  const cards = new Map<string, FriendCard | null>([
    ['l', { name: 'Ludo', sharing: true, updatedAt: 50, items: [{ k: 'tv:100', t: 'Les Veilleurs', st: 'watching', at: 40, s: 2, e: 8, n: 18 }] }],
    ['m', { name: 'Marie', sharing: false, updatedAt: 60, items: [] }],
  ]);
  const overview = buildFriendsOverview(graph, cards);
  // Retour v1.4.362 : un ami sans carte publiée (Nina) n'est pas présenté comme ayant coupé le partage (Marie).
  assert.deepEqual(overview.friends.map(friend => [friend.uid, Boolean(friend.card), friend.sharingOff ?? false]), [['l', true, false], ['m', false, true], ['n', false, false]]);
  const panels = readFileSync('src/components/friends/FriendsPanels.tsx', 'utf8');
  assert.match(panels, /friend\.sharingOff\n\s+\? \{ short: 'Ne partage pas son activité'/);
  assert.match(panels, /: \{ short: 'Activité pas encore reçue', long: `L’activité de \$\{friend\.name\} arrivera dès sa prochaine ouverture de SeenIt\.` \}/);
  assert.deepEqual(overview.outgoing.map(request => request.name), ['Sophie']);
});

test('SEENIT-SOCIAL-001 la carte d’activité vient de la bibliothèque sans détail privé', () => {
  const items = buildFriendCardItems([
    show({ seenEpisodes: ['1x1', '1x2', '2x1', '0x1', 'bad'], totalAiredEpisodes: 20, userRating: 9, episodeRecords: { '2x1': { watchedAt: NOW - 3_600_000 } } }),
    show({ id: 'm', tmdbId: 9, mediaType: 'movie', title: 'Le Dernier Phare', status: 'completed', posterPath: 'https://evil/x.jpg', updatedAt: NOW - 50_000 }),
    show({ id: 'x', tmdbId: 0, title: 'Sans identité' }),
  ]);
  assert.deepEqual(items, [
    { k: 'tv:100', t: 'Les Veilleurs', st: 'watching', at: NOW - 3_600_000, p: '/poster.jpg', s: 2, e: 1, n: 3, tot: 20, r: 9 },
    { k: 'movie:9', t: 'Le Dernier Phare', st: 'completed', at: NOW - 50_000 },
  ].sort((a, b) => b.at - a.at));
  assert.equal(friendCardSignature(items, true), friendCardSignature(buildFriendCardItems([show({ seenEpisodes: ['1x1', '1x2', '2x1', '0x1', 'bad'], totalAiredEpisodes: 20, userRating: 9, episodeRecords: { '2x1': { watchedAt: NOW - 3_600_000 } } }), show({ id: 'm', tmdbId: 9, mediaType: 'movie', title: 'Le Dernier Phare', status: 'completed', posterPath: 'https://evil/x.jpg', updatedAt: NOW - 50_000 })]), true));
  assert.notEqual(friendCardSignature(items, true), friendCardSignature(items, false));
  // Retour du 03/12 : l'affiche enregistrée en URL TMDB complète était jetée, l'ami voyait des cases vides.
  assert.equal(friendPosterPath('https://image.tmdb.org/t/p/w500/abc.jpg'), '/abc.jpg');
  assert.equal(buildFriendCardItems([show({ posterPath: 'https://image.tmdb.org/t/p/original/xyz_1.jpg' })])[0].p, '/xyz_1.jpg');
  assert.equal(friendPosterPath('https://evil/t/p/w500/abc.jpg'), undefined);
});

test('SEENIT-SOCIAL-001 la fiche dit où en est l’ami par rapport à moi, sans titre d’épisode', () => {
  const friend = { uid: 'l', name: 'Ludo', since: 1, card: { updatedAt: NOW, items: [
    { k: 'tv:100', t: 'Les Veilleurs', st: 'watching' as const, at: NOW - 2 * 3_600_000, s: 2, e: 8, n: 18, tot: 20, r: 9 },
    { k: 'movie:9', t: 'Le Dernier Phare', st: 'completed' as const, at: NOW - 26 * 3_600_000, r: 8 },
  ] } };
  const [series] = friendsOnMedia([friend], 'tv', 100);
  const mine = show({ seenEpisodes: Array.from({ length: 15 }, (_, index) => index < 10 ? `1x${index + 1}` : `2x${index - 9}`) });
  // Retour du 04/12 : ni note ni « En parler », et une date qui dit ce qu'elle date.
  assert.deepEqual(describeFriendOnMedia(series, mine, NOW), { title: 'Ludo est 3 épisodes devant toi', detail: 'Dernier visionnage il y a 2 h' });
  assert.equal(describeFriendOnMedia(series, show({ seenEpisodes: Array.from({ length: 18 }, (_, index) => `1x${index + 1}`) }), NOW).title, 'Ludo en est au même épisode');
  assert.equal(describeFriendOnMedia(series, null, NOW).title, 'Ludo en est à S02 | E08');
  const [movie] = friendsOnMedia([friend], 'movie', '9');
  assert.deepEqual(describeFriendOnMedia(movie, null, NOW), { title: 'Ludo l’a vu', detail: 'Vu hier' });
  const bits = readFileSync('src/components/friends/FriendBits.tsx', 'utf8');
  assert.doesNotMatch(bits, /talkToFriend|MessageCircle|En parler/, 'plus de bouton « En parler »');
  assert.match(bits, />Dernier épisode vu<\/span>/, 'les codes de la barre comparée sont légendés');
  assert.deepEqual(friendsOnMedia([friend], 'movie', 100), [], 'une série et un film de même identifiant TMDB ne se confondent pas');
  assert.equal(formatFriendAgo(NOW - 9 * 24 * 3_600_000, NOW), 'le 23 nov.');
  // Retour du 03/12 : pas de point vert « en ligne » tant que SeenIt ne sait pas qu'un ami a l'appli ouverte.
  assert.doesNotMatch(readFileSync('src/components/friends/FriendBits.tsx', 'utf8'), /bg-emerald-400|isFriendRecentlyActive/);
});

test('SEENIT-SOCIAL-001 les amis passent par le backend : aucune règle Firestore client ouverte', () => {
  const rules = readFileSync('firestore.rules', 'utf8');
  assert.doesNotMatch(rules, /friend/i, 'les collections amis restent interdites au client');
  const server = readFileSync('server.ts', 'utf8');
  for (const route of ["app.get('/api/friends', requireAuth", "app.post('/api/friends/request', requireAuth", "app.post('/api/friends/accept', requireAuth", "app.post('/api/friends/remove', requireAuth", "app.put('/api/friends/card', requireAuth"]) {
    assert.ok(server.includes(route), route);
  }
});

test('SEENIT-SOCIAL-001 photo Google des amis à la place de l’initiale, accès aux amis par Moi', () => {
  const photo = 'https://lh3.googleusercontent.com/a/ACg8ocL-photo=s96-c';
  assert.equal(friendPhotoUrl(photo), photo);
  for (const bad of ['http://lh3.googleusercontent.com/a/x', 'https://evil.example/a.jpg', 'https://googleusercontent.com.evil.io/a', 'javascript:alert(1)', 42, '']) assert.equal(friendPhotoUrl(bad), undefined, String(bad));
  // La photo voyage avec les liens créés et la carte ; la carte, republiée, prime sur le lien.
  const julian = emptyFriendGraph('Julian', 'AAAAAAAA', photo), ludo = emptyFriendGraph('Ludo', 'BBBBBBBB');
  applyFriendRequest('j', julian, 'l', ludo, 1);
  assert.equal(ludo.incoming.j.photo, photo);
  assert.equal(normalizeFriendGraph({ ...julian, friends: { l: { name: 'Ludo', at: 1, photo: 'https://evil.example/x' } } })?.friends.l.photo, undefined);
  applyFriendAccept('l', ludo, 'j', julian, 2);
  const card = normalizeFriendCard({ name: 'Julian', photo: 'https://lh5.googleusercontent.com/new', sharing: true, updatedAt: 3, items: [] });
  const overview = buildFriendsOverview(ludo, new Map([['j', card]]));
  assert.equal(overview.friends[0].photo, 'https://lh5.googleusercontent.com/new');
  assert.equal(buildFriendsOverview(ludo, new Map()).friends[0].photo, photo);
  assert.equal('photo' in (overview.friends[0].card ?? {}), false);
  const server = readFileSync('server.ts', 'utf8');
  assert.match(server, /getFriendsOverview\(uid, name, req\.user\?\.picture\)/);
  assert.match(server, /publishFriendCard\(uid, name, req\.body, req\.user\?\.picture\)/);
  const backend = readFileSync('src/features/friends/friendsBackend.ts', 'utf8');
  assert.match(backend, /if \(photo && existing\.photo !== photo && await spreadPhoto\(uid, existing, photo\)\) update\.photo = photo;/, 'compte existant : photo mémorisée seulement après recopie, sinon retentée');
  assert.match(backend, /return results\.every\(result => result\.status === 'fulfilled'\);/);
  // Revue #1137 : une demande en attente n'a pas de carte, la photo est recopiée dans le lien chez l'autre.
  assert.match(backend, /const mirror = \{ friends: 'friends', incoming: 'outgoing', outgoing: 'incoming' \} as const;/);
  assert.match(backend, /if \(other\?\.\[theirs\]\[uid\]\) transaction\.update\(graphRef\(otherUid\), new FieldPath\(theirs, uid, 'photo'\), photo\)/);
  assert.match(readFileSync('src/features/friends/useFriendsSync.ts', 'utf8'), /syncGoogleProfilePhoto\(auth\.currentUser\)/);
  const bits = readFileSync('src/components/friends/FriendBits.tsx', 'utf8');
  assert.match(bits, /referrerPolicy="no-referrer"[\s\S]{0,160}onError=\{\(\) => setFailedPhoto/);
  // Retour du 07/12 : plus de bouton Amis dans l'en-tête d'À voir ; une demande reçue se voit sur l'onglet Moi.
  assert.doesNotMatch(readFileSync('src/screens/WatchListView.tsx', 'utf8'), /FriendsHeaderButton/);
  assert.match(readFileSync('src/components/BottomNav.tsx', 'utf8'), /tab\.id === 'profile' && <FriendsNavBadge \/>/);
  // Retour du 07/12 sur la v1.4.369 : ma propre photo (Moi, Compte) restait « JF » ; la photo Google est servie sans Referer.
  assert.match(readFileSync('src/screens/ProfileScreen.tsx', 'utf8'), /src=\{avatarUrl\}[\s\S]{0,200}referrerPolicy="no-referrer"/);
  assert.match(readFileSync('src/screens/SettingsScreenCore.tsx', 'utf8'), /<img src=\{avatarUrl\} alt="" referrerPolicy="no-referrer"/);
});

test('SEENIT-SOCIAL-001 retirer un ami remplace les maps en base, et une réponse d’un autre compte est ignorée', () => {
  const backend = readFileSync('src/features/friends/friendsBackend.ts', 'utf8');
  // Un set fusionné garderait l'entrée retirée dans Firestore (fusion récursive des maps).
  assert.match(backend, /transaction\.update\(graphRef\(meUid\), linkFields\(me\)\)/);
  assert.match(backend, /transaction\.update\(graphRef\(otherUid\), linkFields\(other\)\)/);
  assert.doesNotMatch(backend, /incoming: \w+\.incoming, outgoing: \w+\.outgoing \}, \{ merge: true \}/);
  const store = readFileSync('src/features/friends/friendsStore.ts', 'utf8');
  assert.match(store, /if \(!uid \|\| get\(\)\.uid !== uid\) return;/, 'accept vérifie le compte de la requête');
  assert.match(store, /if \(get\(\)\.uid !== uid\) return \{ ok: false, message: '' \};/, 'mutate ignore la réponse si le compte a changé');
  assert.match(store, /if \(published && current && get\(\)\.uid === uid\) accept\(\{ \.\.\.current, sharing \}, uid\);/, 'le partage ne change qu’après confirmation serveur');
  const panels = readFileSync('src/components/friends/FriendPage.tsx', 'utf8');
  // Un retrait raté garde la page ouverte et le signale.
  assert.match(panels, /void remove\(friend\.uid\)\.then\(ok => \{[\s\S]{0,260}if \(ok\) \{ if \(useFriendsStore\.getState\(\)\.openFriendUid === friend\.uid\) onClose\(\); \}\n\s+else showToast\(/);
  assert.doesNotMatch(panels, /remove\(friend\.uid\)\.then\(\(\) => closeTopDialog\(\)\)/);
});

test('SEENIT-SOCIAL-001 une publication automatique ne réactive jamais un partage coupé', () => {
  const backend = readFileSync('src/features/friends/friendsBackend.ts', 'utf8');
  assert.match(backend, /const explicit = typeof value\.sharing === 'boolean';/);
  assert.match(backend, /const graph = normalizeFriendGraph\(graphSnapshot\.data\(\)\);\n\s+const sharing = explicit \? value\.sharing === true : graph\?\.sharing \?\? true/);
  assert.match(backend, /if \(explicit\) transaction\.set\(graphRef\(uid\), \{ sharing \}, \{ merge: true \}\);/);
  const store = readFileSync('src/features/friends/friendsStore.ts', 'utf8');
  assert.match(store, /const payload = explicit \? \{ sharing, items, history \} : \{ items, history \};/);
  assert.match(store, /if \(!explicit && !sharing\) return true;/);
  // Une publication ratée est réessayée (délais bornés et retour au premier plan).
  const sync = readFileSync('src/features/friends/useFriendsSync.ts', 'utf8');
  assert.match(sync, /PUBLISH_RETRY_DELAYS_MS = \[120_000, 300_000, 900_000, 1_800_000\]/);
  assert.match(sync, /if \(pending && attempt < PUBLISH_RETRY_DELAYS_MS\.length\) timer = setTimeout/);
  assert.match(sync, /if \(document\.visibilityState !== 'visible' \|\| !pending \|\| cancelled\) return;/);
  // Consentement lu et carte écrite dans une même transaction.
  const publish = backend.slice(backend.indexOf('export async function publishFriendCard'));
  assert.match(publish, /return adminDb\.runTransaction\(async transaction => \{\n\s+const graphSnapshot = await transaction\.get\(graphRef\(uid\)\);/);
  assert.match(publish, /transaction\.set\(cardRef\(uid\), \{ name, \.\.\.\(photo \? \{ photo \} : \{\}\), sharing, updatedAt: Date\.now\(\), items, history \}\);/);
  assert.doesNotMatch(publish, /await cardRef\(uid\)\.set|await graphRef\(uid\)\.(get|set)/, 'aucune lecture ni écriture hors transaction');
});

test('SEENIT-SOCIAL-001 la feuille d’un ami ouverte depuis les Réglages devient le dialogue actif', () => {
  const layer = readFileSync('src/components/ui/DialogLayer.tsx', 'utf8');
  assert.match(layer, /Math\.max\(parentDepth, \.\.\.dialogStack\.entries\(\)\.map\(entry => entry\.depth\)\)/);
  const panels = readFileSync('src/components/friends/FriendsPanels.tsx', 'utf8');
  assert.match(panels, /<DialogLayer label=\{label\} onDismiss=\{onClose\} aboveOpenDialogs/);
  // Retour v1.4.362 : la liste « Amis » n'est plus visible derrière la fiche d'un ami, et ouvrir l'une ou l'autre relit
  // une vue de plus de 30 s ; la première carte part après 3 s pour qu'un nouvel ami la voie tout de suite.
  assert.match(panels, /\{listOpen && <Sheet label="Mes amis" onClose=\{\(\) => setListOpen\(false\)\} covered=\{Boolean\(openFriendUid && friend\)\}>/);
  assert.match(panels, /bg-black\/60\$\{covered \? ' invisible' : ''\}/);
  const store = readFileSync('src/features/friends/friendsStore.ts', 'utf8');
  assert.match(store, /FRIENDS_OPEN_MAX_AGE_MS = 30_000/);
  assert.match(store, /if \(uid\) void get\(\)\.refresh\(\{ maxAgeMs: FRIENDS_OPEN_MAX_AGE_MS \}\);/);
  assert.match(store, /if \(open\) void get\(\)\.refresh\(\{ maxAgeMs: FRIENDS_OPEN_MAX_AGE_MS \}\);/);
  const sync = readFileSync('src/features/friends/useFriendsSync.ts', 'utf8');
  assert.match(sync, /const delay = audience > 0 && useFriendsStore\.getState\(\)\.needsFirstPublish\(\) \? FIRST_PUBLISH_DELAY_MS : PUBLISH_DEBOUNCE_MS;/);
});

test('SEENIT-SOCIAL-001 le rafraîchissement en cours d’un compte ne bloque pas celui du compte suivant', () => {
  const store = readFileSync('src/features/friends/friendsStore.ts', 'utf8');
  assert.match(store, /let inflight: \{ uid: string; promise: Promise<void> \} \| null = null;/);
  assert.match(store, /if \(inflight\?\.uid === uid\) return inflight\.promise;/);
  assert.match(store, /if \(inflight\?\.promise === promise\) inflight = null;/);
});

test('SEENIT-SOCIAL-001 un titre ouvert depuis Réglages > Amis ferme d’abord les Réglages', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const open = app.slice(app.indexOf('const openFriendMedia'));
  assert.match(open, /^const openFriendMedia = useCallback\(\(tmdbId: number, mediaType: 'tv' \| 'movie'\) => \{\n\s+window\.dispatchEvent\(new CustomEvent\('app-close-modals'\)\);/);
  const profile = readFileSync('src/screens/ProfileScreen.tsx', 'utf8');
  assert.match(profile, /const handleCloseModals = \(\) => setShowSettings\(false\);/, 'les Réglages se ferment sur app-close-modals');
});

test('SEENIT-SOCIAL-001 page d’un ami : en même temps, même épisode, historique sans spoiler, à recommander', () => {
  const H = 3_600_000;
  const mineList = [
    show({ seenEpisodes: ['1x1', '1x2', '1x3'], episodeRecords: { '1x2': { watchedAt: NOW - 30 * H, episodeTitle: 'La relève' } } }),
    show({ id: 'b', tmdbId: 200, title: 'Silo', status: 'completed', seenEpisodes: ['1x1', '1x2', '1x3', '1x4'], lastWatchedAt: NOW - 50 * H, nextEpisodeToAir: { season_number: 2, episode_number: 1, air_date: '2026-12-12' } as Show['nextEpisodeToAir'] }),
    show({ id: 'm', tmdbId: 9, mediaType: 'movie', title: 'Le Dernier Phare', status: 'completed', isFavorite: true, seenEpisodes: ['movie'], episodeRecords: { movie: { watchedAt: NOW - 2 * H } } }),
  ];
  const mine = new Map(mineList.map(entry => [`${entry.mediaType}:${entry.tmdbId}`, entry]));
  const items = [
    { k: 'tv:100', t: 'Les Veilleurs', st: 'watching' as const, at: NOW - H, s: 1, e: 7, n: 7, b: '/back.jpg', p: '/poster.jpg' },
    { k: 'tv:200', t: 'Silo', st: 'completed' as const, at: NOW - 90 * H, s: 1, e: 4, n: 4 },
  ];
  const history = normalizeFriendHistory([
    { k: 'tv:100', s: 1, e: 7, at: NOW - H }, { k: 'tv:100', s: 1, e: 2, at: NOW - 26 * H }, { k: 'tv:100', s: 1, e: 2, at: NOW - 27 * H }, { k: 'evil', at: 1 },
  ]);
  assert.equal(history.length, 2, 'un visionnage en double ou invalide est écarté');
  assert.deepEqual(friendTogether(items, mine, 'Ludo').map(entry => entry.detail), ['Ludo +4 ép.']);
  assert.deepEqual(friendSameEpisode(history, mine, NOW)?.code, 'S01 | E02');
  const rows = friendHistoryRows(history, items, mine);
  assert.deepEqual(rows.map(row => [row.code, row.note]), [['S01 | E07', 'Toi : S01 | E03'], ['S01 | E02', 'La relève']]);
  assert.deepEqual(rows[0].images, ['/poster.jpg', '/back.jpg'], 'l’affiche de l’œuvre d’abord, comme Mon historique');
  assert.deepEqual(recommendableTitles(mineList, items).map(entry => entry.title), ['Le Dernier Phare'], 'seuls mes coups de cœur sont proposés');
  // Retour du 04/12 : mes titres likés qu'il n'a pas commencés, même dans sa liste à voir ; jamais ce qu'il a entamé.
  const liked = [
    show({ id: 'l1', tmdbId: 300, title: 'Pas commencée', isFavorite: true, lastWatchedAt: NOW - 3 * H }),
    show({ id: 'l2', tmdbId: 301, title: 'Dans sa liste', isFavorite: true, lastWatchedAt: NOW - 2 * H }),
    show({ id: 'l3', tmdbId: 302, title: 'Entamée par lui', isFavorite: true }),
    show({ id: 'l4', tmdbId: 303, title: 'Abandonnée par lui', isFavorite: true }),
    show({ id: 'l5', tmdbId: 304, title: 'Pas likée' }),
    show({ id: 'l6', tmdbId: 50, mediaType: 'movie', title: 'Film à voir chez lui', isFavorite: true, lastWatchedAt: NOW - H }),
  ];
  const hisItems = [
    { k: 'tv:301', t: 'Dans sa liste', st: 'plan_to_watch' as const, at: NOW, n: 0 },
    { k: 'tv:302', t: 'Entamée par lui', st: 'watching' as const, at: NOW, s: 1, e: 1, n: 1 },
    { k: 'tv:303', t: 'Abandonnée par lui', st: 'dropped' as const, at: NOW, n: 0 },
    { k: 'movie:50', t: 'Film à voir chez lui', st: 'watching' as const, at: NOW },
  ];
  assert.deepEqual(recommendableTitles(liked, hisItems).map(entry => entry.title), ['Film à voir chez lui', 'Dans sa liste', 'Pas commencée']);
  assert.deepEqual(bothWaiting(mineList, items, '2026-12-02').map(entry => entry.title), ['Silo']);
  // Son historique vient de mes heures réelles, jamais d'un horaire deviné.
  assert.deepEqual(buildFriendCardHistory(mineList), [{ k: 'movie:9', at: NOW - 2 * H }, { k: 'tv:100', s: 1, e: 2, at: NOW - 30 * H }]);
  const guessed = [
    show({ seenEpisodes: ['1x1', '1x2'], episodeRecords: { '1x1': { watchedAt: NOW - 3 * H, watchedTimeKnown: false }, '1x2': { watchedAt: '2026-12-01' as unknown as number } } }),
    show({ id: 'm2', tmdbId: 10, mediaType: 'movie', seenEpisodes: ['movie'], episodeRecords: { movie: { watchedAt: NOW - H, watchedTimeKnown: false } } }),
  ];
  assert.deepEqual(buildFriendCardHistory(guessed), [], 'import Plex ou date sans heure : pas d’heure réelle, pas d’entrée');
  // Retour du 04/12 sur la v1.4.365 : barre Retour opaque, rail de l'accueil, affiches reprises de TMDB si absentes.
  const page = readFileSync('src/components/friends/FriendPage.tsx', 'utf8');
  assert.match(page, /\{together\.map\(entry => <div key=\{entry\.show\.id\}><ContinueWatchingCard/, 'chaque carte dans sa case : plus de chevauchement');
  assert.match(page, /item\.p \?\? friendPosterPath\(value\.poster_path\)/);
  const panels = readFileSync('src/components/friends/FriendsPanels.tsx', 'utf8');
  assert.doesNotMatch(panels, /aria-label="Retour" className="absolute/, 'le Retour ne flotte plus sur les cartes');
  // Retour du 04/12 sur la v1.4.367 : en-tête et marges des Réglages, barre du bas gardée, fermée par un changement d'onglet.
  assert.match(panels, /<div className="reg-head" data-friend-page-header="">/);
  assert.match(panels, /aboveOpenDialogs blocking=\{blocking\} data-settings-layer="" data-friend-page=""/);
  assert.match(panels, /useState\(\(\) => typeof document !== 'undefined' && Boolean\(document\.querySelector\('\[data-dialog-layer\]\[data-dialog-blocking="true"\]:not\(\[data-sheet-layer\]\)'\)\)\)/, 'au-dessus des Réglages rapides');
  assert.match(panels, /className="flex-1 overflow-y-auto pb-nav custom-scrollbar">\n\s+<div className="reg-page">/);
  assert.match(panels, /window\.addEventListener\('app-close-modals', close\);/);
  assert.match(panels, /data-settings-layer=\{covered \? '' : undefined\}/, 'la liste cachée sous la page ne masque pas la barre');
  assert.match(page, /data-friend-explore-grid="" className="-mx-1 grid grid-cols-3 gap-x-1\.5 gap-y-4 px-1"/, 'il regarde, pas toi : la grille d’Explorer, trois colonnes même sur grand écran');
  assert.match(page, /<GridMediaCard media=\{details\[item\.k\] \?\? tmdbMedia\(item\.k, item\.t, item\.p, item\.b\)\} show=\{mine\.get\(item\.k\)\} onShowClick=\{\(\) => open\(item\.k\)\} onAddClick=/);
  assert.match(readFileSync('src/screens/ProfileScreen.tsx', 'utf8'), /<FriendsMoiRow \/>/, 'les amis dans Moi');
  // « Recommander à » écarte tous les amis qui ont déjà le titre, même au-delà des 4 affichés.
  const bits = readFileSync('src/components/friends/FriendBits.tsx', 'utf8');
  assert.match(bits, /const entries = onMedia\.slice\(0, 4\);/);
  assert.match(bits, /filter\(friend => !onMedia\.some\(entry => entry\.friend\.uid === friend\.uid\)\)/);
});

test('SEENIT-SOCIAL-001 recommander un titre : réservé aux amis, sans doublon, annoncé par un push', () => {
  const julian = emptyFriendGraph('Julian', 'AAAAAAAA');
  const ludo = emptyFriendGraph('Ludo', 'BBBBBBBB');
  assert.throws(() => applyFriendRecommendation('j', 'Julian', ludo, { k: 'tv:1', t: 'Severance' }, NOW), (error: unknown) => error instanceof FriendError && error.code === 'not_found');
  applyFriendRequest('j', julian, 'l', ludo, NOW);
  applyFriendAccept('l', ludo, 'j', julian, NOW);
  applyFriendRecommendation('j', 'Julian', ludo, { k: 'tv:1', t: 'Severance', p: '/s.jpg' }, NOW);
  applyFriendRecommendation('j', 'Julian', ludo, { k: 'tv:1', t: 'Severance' }, NOW + 1);
  assert.throws(() => applyFriendRecommendation('j', 'Julian', ludo, { k: 'evil', t: 'x' }, NOW), (error: unknown) => error instanceof FriendError && error.code === 'invalid');
  assert.deepEqual(ludo.recos, [{ from: 'j', name: 'Julian', k: 'tv:1', t: 'Severance', at: NOW + 1 }]);
  assert.equal(buildFriendsOverview(ludo, new Map()).recommendations.length, 1);
  applyFriendRemoval('l', ludo, 'j', julian);
  assert.equal(buildFriendsOverview(ludo, new Map()).recommendations.length, 0, 'un ancien ami ne recommande plus rien');
  assert.deepEqual(ludo.recos, [], 'retirer l’ami efface ses recommandations : elles ne reviennent pas si vous redevenez amis');
  assert.match(readFileSync('src/features/friends/friendsBackend.ts', 'utf8'), /return \{ friends: graph\.friends, incoming: graph\.incoming, outgoing: graph\.outgoing, recos: graph\.recos \};/);
  const coldStart = createMediaNotificationColdStartBuffer(() => undefined);
  assert.equal(['FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'FRIEND_RECOMMENDATION'].every(type => coldStart.capture({ type })), true, 'un push d’ami ouvert à froid sur Android est rejoué');
  const backend = readFileSync('src/features/friends/friendsBackend.ts', 'utf8');
  assert.match(backend, /title: `\$\{name\} te recommande \$\{reco\.t\}`/);
  assert.equal(backend.match(/\n  notifySafely\(/g), null, 'le push est attendu avant la réponse (Cloud Run gèle le travail détaché)');
  assert.equal(backend.match(/await notifySafely\(/g)?.length, 3);
  assert.match(backend, /title: `\$\{name\} veut être ton ami`/);
  assert.match(backend, /type: 'FRIEND_RECOMMENDATION', tmdbId, mediaType/);
  const server = readFileSync('server.ts', 'utf8');
  assert.match(server, /app\.post\('\/api\/friends\/recommend', requireAuth, rateLimit\('friends-recommend', 20, 60_000\)/);
  assert.match(server, /requestFriend\(uid, name, req\.body\?\.code, notifyFriend, req\.user\?\.picture\)/);
  assert.match(server, /sendPushToUserDevices\(uid, notification, data, \{ platform: 'android' \}\),\n\s+sendPushToUserDevices\(uid, null, \{ \.\.\.data, title: notification\.title, body: notification\.body \}, \{ platform: 'web' \}\),/, 'push d’ami : un seul affichage sur le Web');
  const notifications = readFileSync('src/components/HomeNotifications.tsx', 'utf8');
  assert.match(notifications, /detail: `\$\{reco\.name\} te le recommande`/);
  assert.match(notifications, /detail: 'Veut être ton ami'/);
  assert.match(readFileSync('src/features/downloads/downloadFailureNotificationClient.ts', 'utf8'), /if \(\/\^FRIEND_\/\.test\(data\?\.type \?\? ''\)\) \{ window\.dispatchEvent\(new CustomEvent\(FRIEND_PUSH_EVENT\)\); return; \}/, 'PWA au premier plan : un push d’ami relit les amis');
  assert.match(readFileSync('src/features/friends/useFriendsSync.ts', 'utf8'), /window\.addEventListener\(FRIEND_PUSH_EVENT, onFriendPush\);/);
  assert.match(notifications, /const mediaReceived = received\.filter\(item => !isFriendPush\(item\)\);\n\s+const receivedFor = \(show: Show\) => mediaReceived\.filter\(/, 'un push d’ami ne masque pas un rappel de sortie');
  assert.match(notifications, /for \(const item of mediaReceived\) \{/);
  assert.match(notifications, /if \(friendsEnabled && lastFriendPushAt > friendsLoadedAt\) void useFriendsStore\.getState\(\)\.refresh\(\{ force: true \}\);/, 'un push d’ami reçu relit les amis');
  // PWA : le clic sur un push d'ami garde son type, appli ouverte comme fermée.
  const sw = readFileSync('public/firebase-messaging-sw.js', 'utf8');
  assert.match(sw, /const messageType = data\.type \|\| 'NAVIGATE_SHOW';/);
  assert.equal(sw.match(/type: messageType,/g)?.length, 2);
  assert.match(sw, /\/\?friendNotif=\$\{friendType\}/);
  assert.match(readFileSync('src/App.tsx', 'utf8'), /const friendNotif = urlParams\.get\('friendNotif'\);/);
});

test('SEENIT-SOCIAL-001 un titre touché sur la page d’un ami s’ouvre une fois les Retours des feuilles passés', async () => {
  // Retour du 04/12 (navigateur intégré) : la fiche ouverte pendant le Retour des deux feuilles était aussitôt refermée.
  const target = new EventTarget();
  const calls: number[] = [];
  const start = Date.now();
  afterHistorySettles(() => calls.push(Date.now() - start), target as unknown as Window);
  await new Promise(resolve => setTimeout(resolve, 100));
  target.dispatchEvent(new Event('popstate'));
  await new Promise(resolve => setTimeout(resolve, 60));
  target.dispatchEvent(new Event('popstate'));
  assert.equal(calls.length, 0, 'rien tant que des Retours arrivent');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(calls.length, 1);
  assert.ok(calls[0] >= 200, 'ouverte après le dernier Retour');
  const page = readFileSync('src/components/friends/FriendPage.tsx', 'utf8');
  assert.match(page, /afterHistorySettles\(\(\) => onOpenMedia\(Number\(id\), type === 'movie' \? 'movie' : 'tv'\)\);/);
});
