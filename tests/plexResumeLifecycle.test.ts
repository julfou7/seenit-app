import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import vm from 'node:vm';

const bundle = build({
  entryPoints: ['src/features/plex/plexHistoryTransport.ts'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  plugins: [{
    name: 'plex-resume-lifecycle-ports',
    setup(builder) {
      builder.onResolve({ filter: /^@capacitor\/app$|^@capacitor\/core$|\/(?:firebase|apiAuth|seenitApi|logStore)$/ }, () => ({ path: 'ports', namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ contents: `
        const p=()=>globalThis.__ports;
        export const auth={get currentUser(){return p().user}};
        export const App={addListener:async (_event,callback)=>{p().appStateListener=callback;return{remove:async()=>{if(p().appStateListener===callback)p().appStateListener=null}}}};
        export const Capacitor={isNativePlatform:()=>p().native};
        export const CapacitorHttp={post:async request=>{p().nativeCalls.push(request);if(p().nativeResponder)return p().nativeResponder(request);if(p().nativeError)throw p().nativeError;return p().nativeReply}};
        export const getAuthenticatedHeaders=async headers=>{p().onAuthHeaders?.();return {...headers,Authorization:'opaque-auth'}};
        export const authenticatedFetch=async (url,request)=>{p().webCalls.push({url,request});return p().webResponder(url,request)};
        export const resolveSeenItApiCandidates=()=>['https://primary.invalid/api/plex/history'];
        export const appLogger={info:(...args)=>p().logs.push(['info',...args]),warn:(...args)=>p().logs.push(['warn',...args]),success:(...args)=>p().logs.push(['success',...args])};
      ` }));
    }
  }]
});

type NativeRequest = { url: string; headers: Record<string, string>; data: unknown };

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

function response(body = '{"history":[],"watchlist":[]}') {
  return {
    status: 200,
    headers: { get: (_key: string) => null },
    text: async () => body,
  } as unknown as Response;
}

function abortError() {
  return Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' });
}

async function waitFor(predicate: () => boolean, message: string) {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

async function harness() {
  const pageDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' as 'visible' | 'hidden' });
  const ports = {
    user: { uid: 'user-a' },
    native: true,
    nativeCalls: [] as unknown[],
    webCalls: [] as Array<{ url: string; request: RequestInit }>,
    nativeError: null as Error | null,
    nativeReply: { status: 200, headers: {}, data: '{"history":[],"watchlist":[]}' },
    nativeResponder: null as null | ((request: NativeRequest) => Promise<unknown>),
    onAuthHeaders: null as null | (() => void),
    webResponder: async (_url: string, _request: RequestInit) => response(),
    logs: [] as unknown[][],
    appStateListener: null as null | ((state: { isActive: boolean }) => void),
  };
  const module = { exports: {} as { fetchPlexHistoryData: (uid: string, token: string, clientId: string, delta: boolean, since?: number, syncId?: string, cancel?: AbortSignal) => Promise<{ history?: unknown[] }> } };
  const context = vm.createContext({
    module,
    __ports: ports,
    localStorage: storage(),
    document: pageDocument,
    Event,
    EventTarget,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext((await bundle).outputFiles[0].text, context);
  return {
    ports,
    pageDocument,
    run: () => module.exports.fetchPlexHistoryData(ports.user.uid, 'opaque-plex', 'client', true),
    runCancellable: (syncId: string, cancel: AbortSignal) => module.exports.fetchPlexHistoryData(ports.user.uid, 'opaque-plex', 'client', true, undefined, syncId, cancel),
    background: () => {
      pageDocument.visibilityState = 'hidden';
      pageDocument.dispatchEvent(new Event('visibilitychange'));
      ports.appStateListener?.({ isActive: false });
    },
    foreground: () => {
      pageDocument.visibilityState = 'visible';
      pageDocument.dispatchEvent(new Event('visibilitychange'));
      ports.appStateListener?.({ isActive: true });
    },
  };
}

test('SEENIT-PLEX-002 une requête Plex WebView déjà en vol attend le retour foreground sans toast AbortSignal', async () => {
  const h = await harness();
  h.ports.nativeError = new Error('Unable to resolve host');
  let webAttempt = 0;
  h.ports.webResponder = async (_url, request) => {
    webAttempt += 1;
    if (webAttempt > 1) return response();
    return new Promise<Response>((_resolve, reject) => {
      const signal = request.signal as AbortSignal;
      const rejectAbort = () => reject(abortError());
      if (signal.aborted) rejectAbort();
      else signal.addEventListener('abort', rejectAbort, { once: true });
    });
  };

  const sync = h.run();
  await waitFor(() => h.ports.webCalls.length === 1, 'le fallback WebView n’a pas démarré');
  assert.equal(typeof h.ports.appStateListener, 'function', 'le transport natif doit écouter appStateChange');
  h.background();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(h.ports.webCalls.length, 1, 'aucune nouvelle requête ne part tant que l’app reste en arrière-plan');

  h.foreground();
  const result = await sync;
  assert.equal(result.history?.length, 0);
  assert.equal(h.ports.nativeCalls.length, 1, 'le serveur natif en échec n’est pas martelé au retour');
  assert.equal(h.ports.webCalls.length, 2, 'la même collecte WebView reprend une seule fois au foreground');
  assert.equal(webAttempt, 2);
  assert.equal(h.ports.appStateListener, null, 'le listener natif est retiré après la collecte');
});

test('SEENIT-PLEX-002 un AbortError transport hors cycle de vie ne fuit jamais comme message technique brut', async () => {
  const h = await harness();
  h.ports.native = false;
  h.ports.webResponder = async () => { throw abortError(); };

  await assert.rejects(h.run(), error => {
    const message = error instanceof Error ? error.message : String(error);
    assert.match(message, /Network request failed/i);
    assert.doesNotMatch(message, /signal is aborted without reason/i);
    return true;
  });
  assert.equal(h.ports.nativeCalls.length, 0);
  assert.equal(h.ports.webCalls.length, 1);
});

test('SEENIT-PLEX-004 #1158 la révocation pendant la requête native demande au serveur d’arrêter cette collecte', async () => {
  const h = await harness();
  let releaseCollect: (() => void) | null = null;
  h.ports.nativeResponder = async request => {
    if (request.url.endsWith('/cancel')) return { status: 200, headers: {}, data: '{"cancelled":true}' };
    // CapacitorHttp ne peut pas être fermé : la collecte reste en vol jusqu'à ce que le serveur s'arrête.
    return new Promise(resolve => { releaseCollect = () => resolve({ status: 499, headers: {}, data: '{}' }); });
  };
  const revoked = new AbortController();
  const sync = h.runCancellable('sync-1158-abc', revoked.signal).catch(error => error);
  await waitFor(() => h.ports.nativeCalls.length === 1, 'la collecte native n’est pas partie');

  revoked.abort();
  await waitFor(() => h.ports.nativeCalls.length === 2, 'aucune demande d’arrêt envoyée au serveur');
  const cancelCall = h.ports.nativeCalls[1] as NativeRequest;
  assert.equal(cancelCall.url, 'https://primary.invalid/api/plex/history/cancel');
  assert.equal(JSON.stringify(cancelCall.data), '{"syncId":"sync-1158-abc"}');
  assert.equal(cancelCall.headers.Authorization, 'opaque-auth', 'demande authentifiée par le compte SeenIt');
  assert.ok(!Object.keys(cancelCall.headers).some(key => key.toLowerCase() === 'x-plex-token'), 'le jeton Plex révoqué ne repart pas');

  releaseCollect?.();
  await sync;
  assert.equal(h.ports.nativeCalls.length, 2, 'aucune nouvelle tentative de collecte après la révocation');

  const finished = await harness();
  const quiet = new AbortController();
  await finished.runCancellable('sync-1158-def', quiet.signal);
  quiet.abort();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(finished.ports.nativeCalls.length, 1, 'une collecte terminée ne déclenche pas de demande d’arrêt');

  // Revue Codex #1160 : déconnexion pendant la lecture du jeton SeenIt, avant le départ de la requête native.
  const duringAuth = await harness();
  const early = new AbortController();
  duringAuth.ports.onAuthHeaders = () => early.abort();
  const outcome = await duringAuth.runCancellable('sync-1158-ghi', early.signal).then(() => 'résolu', error => String(error?.message || error));
  assert.match(outcome, /annulée/);
  assert.equal(duringAuth.ports.nativeCalls.length, 0, 'aucune collecte native ne part après la révocation');
});
