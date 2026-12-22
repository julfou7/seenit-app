import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPlexHistoryEntryBefore } from '../src/features/plex/plexAccountHistory.ts';
import { createRequestLimiter, probePlexConnections, readRemainingPlexPages, withoutUnusedPlexFields } from '../src/features/runtime/plexCollect.ts';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('SEENIT-PLEX-012 #1220 les pages d’une bibliothèque sont lues en parallèle et rendues dans l’ordre', async () => {
  const all = Array.from({ length: 1_000 }, (_, index) => index);
  let active = 0, peak = 0;
  const readPage = async (page: number) => {
    active++; peak = Math.max(peak, active);
    await wait(page === 1 ? 25 : 5);
    active--;
    return { items: all.slice(page * 300, (page + 1) * 300) };
  };
  const first = { items: all.slice(0, 300), totalSize: all.length };
  const rest = await readRemainingPlexPages({ first, pageSize: 300, concurrency: 2, readPage });
  assert.deepEqual([...first.items, ...rest!.flat()], all);
  assert.equal(peak, 2);
  // Total absent ou page plus courte que demandée : l'appelant lit page par page.
  assert.equal(await readRemainingPlexPages({ first: { items: first.items }, pageSize: 300, concurrency: 2, readPage }), null);
  assert.equal(await readRemainingPlexPages({ first: { items: [1, 2], totalSize: 900 }, pageSize: 300, concurrency: 2, readPage }), null);
  // Une page en échec fait échouer la bibliothèque : jamais un inventaire tronqué présenté comme complet.
  await assert.rejects(readRemainingPlexPages({ first, pageSize: 300, concurrency: 2, readPage: async () => { throw new Error('HTTP 500'); } }), /HTTP 500/);
});

test('SEENIT-PLEX-012 #1220 le plafond d’appels par serveur tient, même après un échec', async () => {
  const limit = createRequestLimiter(3);
  let active = 0, peak = 0;
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => limit(async () => {
    active++; peak = Math.max(peak, active);
    await wait(2);
    active--;
    if (index % 4 === 0) throw new Error('échec');
    return index;
  })));
  assert.equal(peak, 3);
  assert.equal(results.filter(result => result.status === 'rejected').length, 3);
  assert.equal(await limit(async () => 'libre'), 'libre');
});

test('SEENIT-PLEX-012 #1220 les connexions sont sondées ensemble et toute réponse HTTP prouve un serveur joignable', async () => {
  // Aucune mesure de durée : les délais expirent à la main, une fois toutes les sondes parties.
  const started: string[] = [];
  const expire: Array<() => void> = [];
  const probes = probePlexConnections(['https://a', 'https://b', 'https://c'], (url, timeoutMs) => {
    started.push(`${url} ${timeoutMs}`);
    if (url === 'https://c/identity') return Promise.resolve(new Response('refusé', { status: 401 }));
    return new Promise<Response>((_resolve, reject) => expire.push(() => reject(new Error('timeout'))));
  }, 60);
  assert.deepEqual(started, ['https://a/identity 60', 'https://b/identity 60', 'https://c/identity 60'], 'les délais ne s’additionnent pas : tout part avant la première expiration');
  expire.forEach(timeout => timeout());
  assert.deepEqual(await Promise.all(probes.values()), [false, false, true]);
});

test('SEENIT-PLEX-012 #1220 les listes allégées gardent identifiants, état vu et dates', () => {
  const url = new URL(withoutUnusedPlexFields('https://pms/library/sections/1/all?includeGuids=1'));
  assert.equal(url.searchParams.get('includeGuids'), '1');
  const excluded = `${url.searchParams.get('excludeElements')},${url.searchParams.get('excludeFields')}`.split(',');
  for (const kept of ['Guid', 'guid', 'viewCount', 'lastViewedAt', 'ratingKey', 'index', 'parentIndex', 'title', 'year', 'thumb', 'art']) assert.ok(!excluded.includes(kept), kept);
});

test('SEENIT-PLEX-012 #1220 seule une lecture datée au plus tard au curseur est écartée avant enrichissement', () => {
  const since = 1_700_000_000_000;
  assert.equal(isPlexHistoryEntryBefore({ viewedAt: 1_700_000_000 }, since), true);
  assert.equal(isPlexHistoryEntryBefore({ viewedAt: 1_700_000_001 }, since), false);
  assert.equal(isPlexHistoryEntryBefore({ viewedAt: since + 1 }, since), false);
  assert.equal(isPlexHistoryEntryBefore({}, since), false, 'sans date, la ligne suit le chemin normal');
  assert.equal(isPlexHistoryEntryBefore(null, since), false);
});
