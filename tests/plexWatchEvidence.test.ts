import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { installAsyncRouteForwarding } from '../src/features/runtime/backendRuntime.ts';
import {
  getExactPlexMediaIdentityKeys,
  sanitizePlexSyncWatchEvidence
} from '../src/features/plex/plexWatchEvidence.ts';

const watchlistOnlyMovie = {
  type: 'movie',
  title: 'Fixture watchlist uniquement',
  guid: 'plex://movie/fixture-watchlist-only',
  sourceIdentity: 'plex:movie:fixture-watchlist-only'
};

const ambiguousCloudActivity = {
  ...watchlistOnlyMovie,
  viewedAt: 1_788_000_000_000,
  sourceKind: 'cloud',
  source: 'Plex Cloud Activity'
};

test('SEENIT-PLEX-005 une activité Cloud identique à la watchlist ne devient jamais un visionnage', () => {
  const payload = sanitizePlexSyncWatchEvidence({
    history: [ambiguousCloudActivity],
    watchlist: [watchlistOnlyMovie],
    stats: { normalizedHistoryItems: 1 },
    totalFound: 2
  });

  assert.deepEqual(payload.history, []);
  assert.deepEqual(payload.watchlist, [watchlistOnlyMovie]);
  assert.equal(payload.stats?.normalizedHistoryItems, 0);
  assert.equal((payload.stats as Record<string, any>)?.suppressedAmbiguousWatchlistHistory, 1);
  assert.equal(payload.totalFound, 1);
});

test('SEENIT-PLEX-005 conserve une vraie preuve de visionnage même si le film reste en watchlist', () => {
  for (const sourceKind of ['account-history', 'pms-history', 'pms-recent-fallback', 'library-watched']) {
    const watched = {
      ...watchlistOnlyMovie,
      sourceKind,
      viewedAt: 1_788_000_000_000
    };
    const payload = sanitizePlexSyncWatchEvidence({
      history: [watched],
      watchlist: [watchlistOnlyMovie]
    });
    assert.equal(payload.history?.length, 1, `source ${sourceKind}`);
  }
});

test('SEENIT-PLEX-005 ne rapproche jamais deux films par leur titre ou leur année', () => {
  const sameLabelDifferentIdentity = {
    ...watchlistOnlyMovie,
    guid: 'plex://movie/another-provider-id',
    sourceIdentity: 'plex:movie:another-provider-id',
    sourceKind: 'cloud'
  };

  assert.notDeepEqual(
    getExactPlexMediaIdentityKeys(watchlistOnlyMovie),
    getExactPlexMediaIdentityKeys(sameLabelDifferentIdentity)
  );

  const payload = sanitizePlexSyncWatchEvidence({
    history: [sameLabelDifferentIdentity],
    watchlist: [watchlistOnlyMovie]
  });
  assert.equal(payload.history?.length, 1);
});

test('SEENIT-PLEX-005 le filtrage du full Plex est idempotent', () => {
  const first = sanitizePlexSyncWatchEvidence({
    history: [ambiguousCloudActivity],
    watchlist: [watchlistOnlyMovie],
    stats: { normalizedHistoryItems: 1 }
  });
  const second = sanitizePlexSyncWatchEvidence(first);
  assert.deepEqual(second, first);
});

test('SEENIT-PLEX-005 protège réellement la réponse POST /api/plex/history', async () => {
  const app = express();
  installAsyncRouteForwarding(app);
  app.post('/api/plex/history', (_req, res) => {
    res.json({
      history: [ambiguousCloudActivity],
      watchlist: [watchlistOnlyMovie],
      stats: { normalizedHistoryItems: 1 },
      totalFound: 2
    });
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/plex/history`, { method: 'POST' });
    assert.equal(response.status, 200);
    const payload = await response.json() as { history: unknown[]; watchlist: unknown[] };
    assert.equal(payload.history.length, 0);
    assert.equal(payload.watchlist.length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test('SEENIT-PLEX-004 #1162 une collecte delta arrêtée par le compte ne relance aucun appel Plex pour enrichir sa réponse 200 partielle', async () => {
  const plexCalls: string[] = [];
  const realFetch = globalThis.fetch;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as express.Request & { user?: { uid: string } }).user = { uid: 'user-1162' }; next(); });
  installAsyncRouteForwarding(app);
  app.post('/api/plex/history', (_req, res) => {
    // La route a vu l'arrêt (/api/plex/history/cancel) mais répond encore 200 avec une collecte partielle.
    const stop = new AbortController();
    stop.abort();
    res.locals.plexCollectSignal = stop.signal;
    res.json({ history: [], watchlist: [], incompleteSources: ['délai de collecte dépassé'], totalFound: 0 });
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
    plexCalls.push(url);
    return Promise.reject(new Error('appel Plex interdit après l’arrêt'));
  }) as typeof fetch;
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await realFetch(`http://127.0.0.1:${address.port}/api/plex/history`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plex-Token': 'plex-token' }, body: JSON.stringify({ delta: true, clientId: 'c' }) });
    assert.equal(response.status, 200);
    await response.json();
    assert.deepEqual(plexCalls, [], 'aucun appel Plex après l’arrêt de la collecte');
  } finally {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); });
  }
});

test('SEENIT-PLEX-004 #1162 un arrêt reçu pendant l’enrichissement delta coupe ses appels Plex en cours', async () => {
  const realFetch = globalThis.fetch;
  const stop = new AbortController();
  const plexSignals: AbortSignal[] = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as express.Request & { user?: { uid: string } }).user = { uid: 'user-1162-late' }; next(); });
  installAsyncRouteForwarding(app);
  app.post('/api/plex/history', (_req, res) => {
    res.locals.plexCollectSignal = stop.signal;
    res.json({ history: [], watchlist: [], totalFound: 0 });
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
    // Plex ne répond pas : l'arrêt du compte arrive pendant cet appel d'enrichissement.
    if (init?.signal) plexSignals.push(init.signal);
    setTimeout(() => stop.abort(), 20);
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    });
  }) as typeof fetch;
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = realFetch(`http://127.0.0.1:${address.port}/api/plex/history`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plex-Token': 'plex-token' }, body: JSON.stringify({ delta: true, clientId: 'c' }) }).then(answer => answer.json());
    const outcome = await Promise.race([response.then(() => 'répondu'), new Promise(resolve => setTimeout(() => resolve('toujours en cours'), 2_000))]);
    assert.equal(outcome, 'répondu', 'la réponse part dès l’arrêt, sans attendre le délai des appels Plex');
    assert.ok(plexSignals.length > 0 && plexSignals.every(signal => signal.aborted), 'chaque appel Plex d’enrichissement est fermé');
  } finally {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); });
  }
});
