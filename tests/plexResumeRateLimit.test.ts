import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const now = Date.UTC(2026, 9, 23, 16);
const storage = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); }, values };
};
const compileTransport = (realWebAuth = false) => build({ entryPoints: ['src/features/plex/plexHistoryTransport.ts'], bundle: true, write: false, format: 'cjs', platform: 'node',
  plugins: [{ name: 'transport-ports', setup(builder) {
    builder.onResolve({ filter: /^@capacitor\/(?:core|app)$|\/(?:firebase|apiAuth|seenitApi|logStore|updateStore|clientOperationalDiagnostics\.ts)$/ }, args => realWebAuth && args.path.endsWith('/apiAuth') ? undefined : ({ path: 'ports', namespace: 'ports' }));
    builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ contents: `
      const p=()=>globalThis.__ports;
      export const App={addListener:async()=>({remove:async()=>{}})};
      export const auth={get currentUser(){return p().user}};
      export const Capacitor={isNativePlatform:()=>p().native};
      export const CapacitorHttp={post:async request=>{p().nativeCalls.push(request);if(p().switchDuringReply)p().user={uid:'user-b'};if(p().allNativeDnsFailure||p().dnsFailure&&p().nativeCalls.length===1)throw new Error('Unable to resolve host');return p().reply}};
      export const getAuthenticatedHeaders=async headers=>{if(p().switchDuringHeaders)p().user={uid:'user-b'};return {...headers,Authorization:'opaque-auth'}};
      export const authenticatedFetch=async (url,request)=>{p().webCalls.push({url,request});return p().webReply};
      export const resolveSeenItApiCandidates=()=>['https://primary.invalid/api/plex/history','https://secondary.invalid/api/plex/history'];
      export const appLogger={info:()=>{},warn:()=>{},success:()=>{}};
      export const CURRENT_APP_VERSION='1.4.219';export const flushClientOperationalSignals=()=>Promise.resolve();
      export const resolveSeenItApiUrl=value=>value;export const isSeenItApiRequest=()=>true;export const isUnexpectedHtmlApiResponse=()=>false;
    ` }));
  } }],
});
const bundle = compileTransport();
const webBundle = compileTransport(true);
async function harness(memory = storage(), realWebAuth = false) {
  const clock = { now };
  class Clock extends Date { static now() { return clock.now; } }
  const ports = { user: { uid: 'user-a' } as {uid: string;getIdToken?:()=>Promise<string>}, native: true, nativeCalls: [] as unknown[], webCalls: [] as unknown[], dnsFailure: false, allNativeDnsFailure: false, headerLookups: 0, switchDuringWebToken: false, switchDuringReply: false, switchDuringHeaders: false,
    reply: { status: 200, headers: {} as Record<string, string>, data: '{"history":[],"watchlist":[]}' },
    webReply: new Response('{"history":[],"watchlist":[]}', { status: 200 }),
  };
  ports.user.getIdToken = async () => { ports.headerLookups++; if (ports.switchDuringWebToken && (!ports.native || ports.headerLookups > 2)) ports.user = {uid:'user-b'}; return 'opaque-id'; };
  const module = { exports: {} as { fetchPlexHistoryData: (uid: string, token: string, clientId: string, delta: boolean, since?: number, syncId?: string, cancel?: AbortSignal) => Promise<{ history: unknown[] }> } };
  const context = vm.createContext({ module, __ports: ports, Date: Clock, localStorage: memory, setTimeout, clearTimeout, AbortController, Headers, fetch: async (url: string, request: unknown) => { ports.webCalls.push({url,request});return ports.webReply; } });
  vm.runInContext((await (realWebAuth ? webBundle : bundle)).outputFiles[0].text, context);
  return { ports, clock, memory, run: () => module.exports.fetchPlexHistoryData(ports.user.uid, 'opaque-plex', 'client', true),
    collect: (token: string, cancel: AbortSignal) => module.exports.fetchPlexHistoryData(ports.user.uid, token, 'client', false, undefined, undefined, cancel) };
}

test('SEENIT-PLEX-002 le transport réel conserve le refus HTTP natif et son délai sans parsing ni rafale', async () => {
  const h = await harness();
  h.memory.setItem('cursor', '123'); h.memory.setItem('progress', '["1x2"]');
  h.ports.reply = { status: 429, headers: { 'ReTrY-AfTeR': '120' }, data: 'Rate exceeded.' };
  await assert.rejects(h.run, error => {
    assert.equal((error as { status: number }).status, 429);
    assert.equal((error as { retryAt: number }).retryAt, now + 120_000);
    assert.doesNotMatch(String(error), /Unexpected token|Rate exceeded|opaque/);
    return true;
  });
  assert.equal(h.ports.nativeCalls.length, 1); assert.equal(h.ports.webCalls.length, 0);
  assert.equal(h.memory.getItem('cursor'), '123'); assert.equal(h.memory.getItem('progress'), '["1x2"]');
  const reopened = await harness(h.memory);
  await assert.rejects(reopened.run, { name: 'PlexSyncHttpError', status: 429 });
  assert.equal(reopened.ports.nativeCalls.length, 0, 'un redémarrage ne contourne pas Retry-After');
  reopened.ports.user = { uid: 'user-b' };
  assert.deepEqual((await reopened.run()).history.length, 0, 'aucun délai emprunté à un autre UID');
  reopened.ports.user = { uid: 'user-a' }; reopened.clock.now += 120_001;
  assert.equal((await reopened.run()).history.length, 0, 'une vraie reprise est possible après le délai');
});

test('SEENIT-PLEX-002 respecte Retry-After HTTP et défaut60s sur la voie Web réelle', async () => {
  for (const [header, expected] of [[new Date(now + 300_000).toUTCString(), 300_000], ['invalide', 60_000], ['', 60_000]] as const) {
    const h = await harness(); h.ports.native = false;
    h.ports.webReply = new Response('Rate exceeded.', { status: 429, headers: { 'Retry-After': header } });
    await assert.rejects(h.run, error => { assert.equal((error as { retryAt: number }).retryAt, now + expected); return true; });
    assert.equal(h.ports.webCalls.length, 1); assert.equal(h.ports.nativeCalls.length, 0);
  }
});

test('SEENIT-PLEX-002 distingue les refus fonctionnels du secours DNS et des réponses illisibles', async () => {
  for (const status of [401, 403, 500, 503]) {
    const h = await harness(); h.ports.reply = { status, headers: {}, data: '<html>indisponible</html>' };
    await assert.rejects(h.run, { name: 'PlexSyncHttpError', status });
    assert.equal(h.ports.nativeCalls.length, 1); assert.equal(h.ports.webCalls.length, 0);
  }
  const malformed = await harness(); malformed.ports.reply.data = 'not JSON';
  await assert.rejects(malformed.run, /Réponse du service Plex illisible/);
  assert.equal(malformed.ports.nativeCalls.length, 1);
  const dns = await harness(); dns.ports.dnsFailure = true;
  assert.equal((await dns.run()).history.length, 0);
  assert.equal(dns.ports.nativeCalls.length, 2, 'le secours réseau approuvé reste disponible');
});

async function engineHarness() {
  const compiled = await build({ entryPoints: ['src/features/plex/plexSyncEngine.ts'], bundle: true, write: false, platform: 'node', format: 'cjs',
    plugins: [{ name: 'engine-ports', setup(builder) {
      builder.onResolve({ filter: /^(?:firebase\/firestore|@capacitor\/(?:core|app))$|\/(?:firebase|tmdb|showsStore|syncStore|toastStore|utils|logStore|plex|apiAuth|seenitApi|plexStorage|plexAvailability|plexResolution|updateStore)$/ }, () => ({ path: 'ports', namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ resolveDir: process.cwd(), contents: `
        export {fetchPlexHistoryData} from './src/features/plex/plexHistoryTransport.ts';
        const p=()=>globalThis.__ports;
      export const App={addListener:async()=>({remove:async()=>{}})};
        export const auth={get currentUser(){return p().user}}; export const db={};
        export const Capacitor={isNativePlatform:()=>true};export const CapacitorHttp={post:async request=>{if(String(request?.url||'').endsWith('/cancel')){p().cancelRequests++;return {status:200,data:'{}',headers:{}}}p().requests++;if(p().cloudSnapshotDuringRequest){for(const listener of p().snapshots.filter(item=>item.ref.at(-1)==='plex'))listener.next(p().cloudSnapshotDuringRequest);return {status:200,data:'{"history":[],"watchlist":[]}',headers:{}}}return {status:429,data:'Rate exceeded.',headers:{'Retry-After':'120'}}}};
        export const getAuthenticatedHeaders=async()=>({});export const authenticatedFetch=()=>{throw new Error('fallback interdit')};
        export const resolveSeenItApiCandidates=()=>['https://example.invalid/api/plex/history'];export const resolveSeenItApiUrl=value=>value;
        export const appLogger={info:()=>{},warn:()=>{},error:()=>{},success:()=>{}};export const tmdb={};export const CURRENT_APP_VERSION='1.4.219';
        export const collection=(...args)=>args;export const doc=(...args)=>args;export const onSnapshot=(ref,next)=>{p().snapshots.push({ref,next});return ()=>{p().unsubscribed++}};export const PLEX_CREDENTIALS_CLEARED_EVENT='cleared';
        export const getDocFromServer=async()=>{p().reads++;return {exists:()=>true,data:()=>({authToken:p().cloudAuthToken,lastSyncTimestamp:42})}};
        export const runTransaction=async()=>{p().writes++};export const setDoc=async()=>{p().writes++;if(p().migrationGate)await p().migrationGate};export const updateDoc=setDoc;export const getDocs=async()=>({docs:[]});export const writeBatch=()=>{};export const deleteField=()=>{};
        export const fetchAuthoritativeShowsForUser=async()=>{throw new Error('lecture progression interdite après refus')};export const useShowsStore={getState:()=>({})};
        export const useSyncStore={getState:()=>({plexSyncStatus:null,setPlexSyncStatus:()=>{}})};
        export const useToastStore={getState:()=>({showToast:(message,tone)=>p().toasts.push({message,tone})})};export const openExternalUrl=()=>{};
        export const getPlexClientId=()=> 'client';export const getStoredPlexToken=()=> 'opaque';export const getStoredPlexUsername=()=>'';
        export const getPlexLastSyncTimestamp=()=>42;export const setPlexLastSyncTimestamp=()=>{p().cursorWrites++};
        export const getPlexResolutionCache=()=>p().cache;export const setPlexResolutionCache=(_uid,value)=>{p().cache=value};
        export const mergePlexResolutionCaches=(a,b)=>({...a,...b});export const compactPlexResolutionCache=value=>value;
        export const getPlexUserStorageKey=()=>'';export const reconcilePlexTokenWithCloud=(_uid,state)=>{if(state.authToken)return state.authToken;p().cleared++;return null};
        export const getPlexMediaKey=()=>'';export const usePlexAvailabilityStore={getState:()=>({clearCache:()=>{p().availabilityCleared++}})};
        export const buildPlexResolutionCacheKey=()=>'';export const cleanShowForFirestore=value=>value;export const extractTmdbIdFromPlex=()=>null;
        export const findShowInLocalLibrary=()=>null;export const getPlexGuid=()=>null;export const resolvePlexItem=()=>null;export const runPlexTasksWithConcurrency=()=>{};
      ` }));
    } }],
  });
  const cache = { 'movie:42': { available: true } };
  const ports = { user: { uid: 'a' }, cloudAuthToken: 'opaque' as string | null, migrationGate: null as Promise<void> | null, requests: 0, cancelRequests: 0, reads: 0, writes: 0, cursorWrites: 0, cleared: 0, availabilityCleared: 0, cache,
    snapshots: [] as Array<{ ref: unknown[]; next: (snapshot: unknown) => void }>, unsubscribed: 0, cloudSnapshotDuringRequest: null as unknown,
    toasts: [] as Array<{ message: string; tone: string }> };
  const module = { exports: {} as { performPlexSync: (options: { ignoreCooldown: boolean }) => Promise<{ success: boolean }> } };
  const memory = storage();
  vm.runInContext(compiled.outputFiles[0].text, vm.createContext({ module, __ports: ports, localStorage: memory, AbortController,
    setTimeout: (callback: () => void) => { callback(); return 1; }, clearTimeout() {},
  }));
  return { ports, cache, module, memory };
}

test('SEENIT-PLEX-003 la synchronisation réelle ne touche pas au curseur ni à la progression sur429', async () => {
  const { ports, cache, module } = await engineHarness();
  assert.equal((await module.exports.performPlexSync({ ignoreCooldown: true })).success, false);
  assert.equal(ports.requests, 1); assert.equal(ports.reads, 1); assert.equal(ports.writes, 0); assert.equal(ports.cursorWrites, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(ports.cache)), cache); assert.equal(ports.toasts[0].tone, 'info'); assert.doesNotMatch(ports.toasts[0].message, /Unexpected token/);
  assert.equal((await module.exports.performPlexSync({ ignoreCooldown: true })).success, false);
  assert.equal(ports.requests, 1); assert.equal(ports.reads, 1, 'même le forçage manuel ne relit pas Firestore pendant Retry-After');
});


test('SEENIT-PLEX-004 sans jeton cloud la synchro réelle s’arrête sans recopier le jeton local ni appeler Plex', async () => {
  const h = await engineHarness(); h.ports.cloudAuthToken = null;
  const result = await h.module.exports.performPlexSync({ ignoreCooldown: true });
  assert.equal(result.success, false);
  assert.equal(h.ports.cleared, 1, 'le jeton local resté après une déconnexion ailleurs est effacé');
  assert.equal(h.ports.availabilityCleared, 1, 'le cache de disponibilité Plex est vidé comme à la déconnexion locale');
  assert.equal(h.ports.writes, 0, 'le jeton local n’est jamais recopié dans settings/plex');
  assert.equal(h.ports.requests, 0, 'aucune requête Plex après la déconnexion');
  assert.equal(h.ports.cursorWrites, 0);
});


test('SEENIT-PLEX-004 #1145 une déconnexion Plex pendant la collecte arrête la synchro réelle déjà lancée', async () => {
  const h = await engineHarness();
  h.ports.cloudSnapshotDuringRequest = { exists: () => false, data: () => ({}), metadata: { fromCache: false } };
  const result = await h.module.exports.performPlexSync({ ignoreCooldown: true }) as { success: boolean; error?: string };
  assert.equal(result.success, false);
  assert.match(result.error || '', /Plex déconnecté pendant la synchronisation/);
  assert.equal(h.ports.requests, 1, 'la collecte avait bien démarré avec le jeton');
  assert.equal(h.ports.cancelRequests, 1, '#1158 : le serveur est prié d’arrêter la collecte native en vol');
  assert.equal(h.ports.cleared, 1, 'le jeton local restant est effacé');
  assert.equal(h.ports.availabilityCleared, 1, 'plus de disponibilité Plex affichée');
  assert.equal(h.ports.writes, 0, 'rien n’est écrit après la déconnexion');
  assert.equal(h.ports.cursorWrites, 0);
  assert.ok(h.ports.unsubscribed >= 1, 'l’écoute de settings/plex est arrêtée');
  assert.deepEqual(h.ports.toasts.map(toast => toast.tone), ['info']);
  // Un instantané du seul cache local (vide) ne vaut pas déconnexion : la synchro continue.
  const cached = await engineHarness();
  cached.ports.cloudSnapshotDuringRequest = { exists: () => false, data: () => ({}), metadata: { fromCache: true } };
  const continued = await cached.module.exports.performPlexSync({ ignoreCooldown: true }) as { success: boolean; error?: string };
  assert.doesNotMatch(continued.error || '', /Plex déconnecté/);
  assert.equal(cached.ports.cleared, 0);
  // Revue Codex PR #1157 : une déconnexion pendant la résolution n'écrit plus rien ensuite (cache, lots, curseur).
  const engine = readFileSync('src/features/plex/plexSyncEngine.ts', 'utf8');
  assert.equal((engine.match(/transaction\.get\(ref\)\)\)?;?\n\s+(?:\);\n\s+)?tokenWatch\.assertActive\(\); await assertPlexTokenInTransaction\(transaction, user\.uid, plexToken\);/g) || []).length, 2, 'chaque lot relit settings/plex dans sa transaction, après ses lectures et avant ses écritures');
  assert.match(engine, /tokenWatch\.whenRevoked\]\)\.finally\(stopLiveProgress\)/, 'l’écoute de progression s’arrête aussi quand la déconnexion gagne la course');
  assert.match(engine, /async \(\{ cacheKey, item \}\) => \{ tokenWatch\.assertActive\(\); await resolveAndCachePlexItem/, 'aucune recherche d’identité TMDB/Plex après la déconnexion');
  assert.equal((engine.match(/tokenWatch\.assertActive\(\); set(?:PlexLastSyncTimestamp|PlexResolutionCache)\(/g) || []).length, 2, 'curseur rapide et cache de résolution');
  assert.match(engine, /tokenWatch\.assertActive\(\);\n\s+if \(canCommitCursor\)/);
  assert.equal((engine.match(/expectedAuthToken: plexToken/g) || []).length, 3, 'chaque écriture de settings/plex exige le jeton de la synchro');
  // La transaction de settings/plex relit le document : sans le jeton de départ, elle n'écrit rien et arrête la synchro.
  const cloud = await build({ entryPoints: ['src/features/plex/plexCloudState.ts'], bundle: true, write: false, platform: 'node', format: 'cjs',
    plugins: [{ name: 'cloud-ports', setup(builder) {
      builder.onResolve({ filter: /^firebase\/firestore$|\/firebase$|\/plexStorage$/ }, () => ({ path: 'ports', namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ contents: `
        const p=()=>globalThis.__cloud; export const db={}; export const doc=(...args)=>args; export const onSnapshot=()=>()=>{};
        export const getDocFromServer=async()=>({exists:()=>false}); export const mergePlexResolutionCaches=(a,b)=>({...a,...b});
        export const PLEX_CREDENTIALS_CLEARED_EVENT='cleared';
        export const runTransaction=async(_db,run)=>run({get:async()=>({exists:()=>p().doc!==null,data:()=>p().doc}),set:(_ref,value,options)=>{p().sets.push(value);p().options.push(options);}});
      ` }));
    } }] });
  const cloudModule = { exports: {} as { persistPlexCloudState: (uid: string, values: Record<string, unknown>) => Promise<void> } };
  const cloudPorts = { doc: null as Record<string, unknown> | null, sets: [] as unknown[], options: [] as unknown[] };
  vm.runInContext(cloud.outputFiles[0].text, vm.createContext({ module: cloudModule, __cloud: cloudPorts }));
  await assert.rejects(cloudModule.exports.persistPlexCloudState('a', { lastSyncTimestamp: 9, expectedAuthToken: 'opaque' }), { name: 'PlexTokenRevokedError' });
  cloudPorts.doc = { authToken: 'autre' };
  await assert.rejects(cloudModule.exports.persistPlexCloudState('a', { lastSyncTimestamp: 9, expectedAuthToken: 'opaque' }), { name: 'PlexTokenRevokedError' });
  assert.equal(cloudPorts.sets.length, 0, 'settings/plex n’est ni recréé ni modifié après la déconnexion');
  cloudPorts.doc = { authToken: 'opaque' };
  await cloudModule.exports.persistPlexCloudState('a', { lastSyncTimestamp: 9, expectedAuthToken: 'opaque' });
  assert.deepEqual(JSON.parse(JSON.stringify(cloudPorts.sets)), [{ lastSyncTimestamp: 9 }], 'jeton inchangé : écrit, sans recopier le jeton');
  // #1171 : le cache de résolution remplace le précédent (mergeFields) au lieu d'y être fusionné clé par clé.
  cloudPorts.doc = { authToken: 'opaque', resolutionCache: { 'tv:old': { id: 1 } } };
  await cloudModule.exports.persistPlexCloudState('a', { resolutionCache: { 'tv:new': { id: 2 } }, expectedAuthToken: 'opaque' });
  assert.deepEqual(JSON.parse(JSON.stringify(cloudPorts.options.at(-1))), { mergeFields: ['resolutionCache'] });
});

test('SEENIT-PLEX-004 conserve l’UID d’origine après une réponse en vol et arrête les en-têtes d’un autre compte', async () => {
  const inFlight = await harness(); inFlight.ports.switchDuringReply = true;
  inFlight.ports.reply = {status:429,headers:{'Retry-After':'120'},data:'Rate exceeded.'};
  await assert.rejects(inFlight.run, {name:'PlexSyncHttpError',status:429});
  assert.equal(inFlight.ports.user.uid, 'user-b');
  assert.equal(Number(inFlight.memory.getItem('seenit_user:user-a:plex_sync_retry_at')), now+120_000);
  assert.equal(inFlight.memory.getItem('seenit_user:user-b:plex_sync_retry_at'), null);
  const headers = await harness(); headers.ports.switchDuringHeaders = true;
  await assert.rejects(headers.run, /Compte SeenIt modifié/);
  assert.equal(headers.ports.nativeCalls.length, 0);
  assert.equal(headers.ports.webCalls.length, 0);
});


test('SEENIT-PLEX-004 le vrai authenticatedFetch annule aussi après les en-têtes Web et WebView', async () => {
  for (const native of [false,true]) {
    const h = await harness(storage(), true);
    h.ports.native = native; h.ports.allNativeDnsFailure = native; h.ports.switchDuringWebToken = true;
    await assert.rejects(h.run, /Compte SeenIt modifié/);
    assert.equal(h.ports.webCalls.length, 0, 'aucun fetch après le changement pendant getIdToken');
    assert.equal(h.ports.nativeCalls.length, native ? 2 : 0, 'le secours WebView utilise aussi la façade authentifiée réelle');
    assert.equal(h.memory.getItem('seenit_user:user-b:plex_sync_retry_at'), null);
  }
});

test('SEENIT-PLEX-004 revue Codex #1157 : la révocation du jeton ferme la requête de collecte en cours (la collecte serveur s’arrête)', async () => {
  const h = await harness(); h.ports.native = false;
  let rejectReply: (error: unknown) => void = () => undefined;
  h.ports.webReply = new Promise<Response>((_resolve, reject) => { rejectReply = reject; }) as unknown as Response;
  const cancel = new AbortController();
  const pending = h.collect('opaque-plex', cancel.signal);
  await new Promise(resolve => setImmediate(resolve));
  const request = (h.ports.webCalls[0] as { request: { signal: AbortSignal } }).request;
  request.signal.addEventListener('abort', () => rejectReply(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
  assert.equal(request.signal.aborted, false);
  cancel.abort();
  await assert.rejects(pending, /Synchronisation Plex annulée/);
  assert.equal(request.signal.aborted, true, 'la requête HTTP vers /api/plex/history est fermée');
  assert.equal(h.ports.webCalls.length, 1, 'aucune nouvelle tentative après annulation');

  const native = await harness();
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(native.collect('opaque-plex', cancelled.signal), /Synchronisation Plex annulée/);
  assert.equal(native.ports.nativeCalls.length, 0, 'aucune requête native après révocation');

  const engine = readFileSync('src/features/plex/plexSyncEngine.ts', 'utf8');
  assert.match(engine, /tokenWatch\.whenRevoked\.catch\(\(\) => collectCancel\.abort\(\)\)/);
  assert.match(engine, /fetchPlexHistoryData\([^)]*syncId, collectCancel\.signal\)/);
});

test('SEENIT-PLEX-004 #1159 après la déconnexion, la résolution d’identité n’envoie plus aucun appel Plex et coupe celui en cours', async () => {
  const mocked =
    /^(?:firebase\/firestore|@capacitor\/(?:core|app))$|\/(?:lib\/firebase|shows\/tmdb|store\/(?:showsStore|syncStore|toastStore|logStore|updateStore)|lib\/(?:utils|apiAuth|seenitApi)|services\/plex|plexStorage|plexAvailability)(?:\.ts)?$/;
  const compiled = await build({
    entryPoints: ['src/features/plex/plexResolution.ts'],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    logLevel: 'error',
    plugins: [
      {
        name: 'resolution-ports',
        setup(builder) {
          builder.onResolve({ filter: mocked }, () => ({
            path: 'ports',
            namespace: 'ports',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({
            resolveDir: process.cwd(),
            contents: `
        const p=()=>globalThis.__ports;
        export const App={addListener:async()=>({remove:async()=>{}})}; export const Capacitor={isNativePlatform:()=>false}; export const CapacitorHttp={}; export const registerPlugin=()=>({});
        export const auth={currentUser:null}; export const db={};
        export const tmdb=new Proxy({},{get:(_t,k)=>async()=>{p().tmdb.push(String(k));return null}});
        export const appLogger={info(){},warn(){},error(){},success(){}};
        export const collection=()=>({}),doc=()=>({}),writeBatch=()=>({}),getDocs=async()=>({docs:[]}),getDocFromServer=async()=>({exists:()=>false}),runTransaction=async()=>{},setDoc=async()=>{},updateDoc=async()=>{},deleteField=()=>undefined,onSnapshot=()=>()=>{};
        export const fetchAuthoritativeShowsForUser=async()=>[]; export const useShowsStore={getState:()=>({})}; export const useSyncStore={getState:()=>({})}; export const useToastStore={getState:()=>({showToast(){}})};
        export const openExternalUrl=()=>{}; export const getPlexClientId=()=>'c'; export const CURRENT_APP_VERSION='t';
        export const authenticatedFetch=async()=>{throw new Error('x')}; export const getAuthenticatedHeaders=async h=>h; export const resolveSeenItApiCandidates=()=>[]; export const resolveSeenItApiUrl=v=>v;
        export const getPlexMediaKey=()=>''; export const usePlexAvailabilityStore={getState:()=>({})};
        export const getPlexLastSyncTimestamp=()=>0,setPlexLastSyncTimestamp=()=>{},getPlexResolutionCache=()=>({}),setPlexResolutionCache=()=>{},mergePlexResolutionCaches=(a,b)=>({...a,...b}),compactPlexResolutionCache=v=>v,getPlexUserStorageKey=()=>'',reconcilePlexTokenWithCloud=()=>null,getStoredPlexToken=()=>'',PLEX_CREDENTIALS_CLEARED_EVENT='e';
      `,
          }));
        },
      },
    ],
  });
  const ports = {
    tmdb: [] as string[],
    fetches: [] as Array<{ url: string; signal?: AbortSignal }>,
    onFetch: null as null | (() => void),
  };
  const module = {
    exports: {} as {
      resolvePlexItem: (
        item: unknown,
        token?: string,
        signal?: AbortSignal
      ) => Promise<unknown>;
    },
  };
  vm.runInContext(
    compiled.outputFiles[0].text,
    vm.createContext({
      module,
      __ports: ports,
      console,
      URL,
      AbortController,
      setTimeout,
      clearTimeout,
      localStorage: storage(),
      fetch: (url: string, init: { signal?: AbortSignal }) => {
        ports.fetches.push({ url: String(url), signal: init?.signal });
        ports.onFetch?.();
        const aborted = () =>
          Object.assign(new Error('aborted'), { name: 'AbortError' });
        return new Promise((_resolve, reject) => {
          if (init?.signal?.aborted) reject(aborted());
          init?.signal?.addEventListener('abort', () => reject(aborted()));
        });
      },
    })
  );
  const episode = {
    type: 'episode',
    guid: 'plex://episode/abc',
    grandparentGuid: 'plex://show/5d9c086c46115600200aa2fe',
    grandparentTitle: 'Série',
    parentIndex: 1,
    index: 2,
  };

  const revoked = new AbortController();
  revoked.abort();
  assert.equal(
    await module.exports.resolvePlexItem(
      episode,
      'opaque-plex',
      revoked.signal
    ),
    null
  );
  assert.deepEqual(
    ports.fetches,
    [],
    'aucun appel Plex Discover après la déconnexion'
  );
  assert.deepEqual(ports.tmdb, [], 'aucune recherche TMDB non plus');

  const live = new AbortController();
  ports.onFetch = () => live.abort();
  assert.equal(
    await module.exports.resolvePlexItem(episode, 'opaque-plex', live.signal),
    null
  );
  assert.equal(
    ports.fetches.length,
    1,
    'la déconnexion pendant l’appel Plex en cours n’en lance pas d’autre'
  );
  assert.equal(
    ports.fetches[0].signal?.aborted,
    true,
    'l’appel Plex en cours est coupé'
  );
  assert.match(
    readFileSync('src/features/plex/plexSyncEngine.ts', 'utf8'),
    /resolvePlexItem\(item, plexToken, collectCancel\.signal\)/
  );
});
