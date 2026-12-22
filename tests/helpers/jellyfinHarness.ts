import { build } from 'esbuild';
import vm from 'node:vm';

/** Vrai moteur Jellyfin (API, collecte, réconciliation, transactions) ; Firestore, TMDB et les stores sont des ports. */
export type JellyfinPorts = {
  user: { uid: string } | null;
  native: boolean;
  fetch: typeof fetch;
  docs: Record<string, Record<string, unknown>>;
  committed: string[];
  libraryReads: number;
  statuses: Array<{ busy: boolean; message: string; percent?: number; error?: boolean; reconnect?: boolean } | null>;
  pausedUid: string | null;
  toasts: Array<{ message: unknown; tone: string }>;
  logs: string[];
  tmdbCalls: string[];
  tmdb: { details: Record<string, Record<string, unknown>>; external: Record<string, Record<string, unknown>>; down?: boolean };
  storage: Map<string, string>;
  /** Écoutes Firestore ouvertes ; `meta` : prévenues aussi quand seule la provenance (cache, serveur) change. */
  listeners: Array<{ meta: boolean; open: boolean; next: (snapshot: unknown) => void; error: () => void }>;
  beforeCommit?: () => void;
};

export type JellyfinModule = {
  performJellyfinSync: (options?: { delta?: boolean; silent?: boolean }) => Promise<{ success: boolean; connected: boolean; changed: number; error?: string }>;
  findJellyfinServer: (input: string, uid: string) => Promise<{ url: string; id: string; name: string }>;
  signInToJellyfin: (server: { url: string; id: string; name: string }, username: string, password: string, uid: string) => Promise<{ accessToken: string; userId: string; username: string }>;
  disconnectJellyfin: (uid: string, account: unknown) => Promise<void>;
  loadJellyfinAccount: (uid: string) => Promise<unknown>;
  watchJellyfinAccount: (uid: string, onChange: (account: unknown) => void, onUnavailable: () => void, timeoutMs?: number) => () => void;
  withLibraryImportLock: <T>(uid: string, task: () => Promise<T>) => Promise<T>;
};

const MOCKED = /^(?:firebase\/firestore|@capacitor\/(?:core|app))$|\/(?:lib\/firebase|shows\/tmdb|store\/(?:showsStore|syncStore|toastStore|logStore|updateStore)|lib\/(?:utils|apiAuth|seenitApi)|services\/plex|plexStorage|plexAvailability|serverConfirmedLibrary|jellyfinSyncStatus)(?:\.ts)?$/;
const PORTS = `
  const p=()=>globalThis.__ports, clone=v=>v===undefined?undefined:JSON.parse(JSON.stringify(v));
  export const App={addListener:async()=>({remove:async()=>{}})};
  export const auth={get currentUser(){return p().user},onAuthStateChanged:()=>()=>{}}; export const db={};
  export const Capacitor={isNativePlatform:()=>p().native,getPlatform:()=>p().native?'android':'web'}; export const registerPlugin=()=>({});
  export const CapacitorHttp={request:async o=>{const r=await p().fetch(o.url,{method:o.method,headers:o.headers,body:o.data===undefined?undefined:JSON.stringify(o.data),redirect:o.disableRedirects?'manual':'follow'});const t=await r.text();let data=t;try{data=JSON.parse(t)}catch{}return{status:r.status,data}},get(){},post(){}};
  export const getAuthenticatedHeaders=async h=>h; export const resolveSeenItApiCandidates=()=>[]; export const resolveSeenItApiUrl=v=>v;
  export const authenticatedFetch=async(url,init)=>{const d=p().docs['users/'+p().user.uid+'/settings/jellyfin'];return d?new Response(JSON.stringify({accessToken:d.plainToken,accessTokenId:d.accessTokenId})):new Response('{}',{status:404})};
  const log=(_s,m)=>p().logs.push(m); export const appLogger={info:log,warn:log,error:log,success:log};
  const tm=(call,value)=>{p().tmdbCalls.push(call);if(p().tmdb.down)return{ok:false,error:new Error('TMDB Error: 503')};return value?{ok:true,value}:{ok:false,error:new Error('TMDB Error: 404')}};
  export const tmdb={getMediaDetails:async(id,type)=>tm(type+':'+id,p().tmdb.details[type+':'+id]),findByExternalId:async(id,source,type)=>tm(source+':'+id,p().tmdb.external[type+':'+source+':'+id])};
  export const CURRENT_APP_VERSION='1.0.0'; let next=0;
  const path=a=>a.filter(x=>typeof x==='string').join('/');
  export const collection=(...a)=>({path:path(a)}); export const doc=(...a)=>{const s=a.length===1&&a[0].path?a[0].path+'/new-'+(++next):path(a);return{path:s,id:s.split('/').pop()}};
  const snap=ref=>{const d=clone(p().docs[ref.path]);return{exists:()=>!!d,data:()=>d,metadata:{fromCache:false}}};
  export const onSnapshot=(ref,...a)=>{const meta=typeof a[0]==='object'&&a.shift().includeMetadataChanges===true;const l={meta,next:a[0],error:a[1],open:true};p().listeners.push(l);return()=>{l.open=false}}; export const getDocFromServer=async r=>snap(r); export const deleteDoc=async r=>{delete p().docs[r.path]};
  export const runTransaction=async(_db,f)=>{p().beforeCommit&&p().beforeCommit();const w=[];const r=await f({get:async ref=>snap(ref),set:(ref,v)=>w.push([ref.path,clone(v)]),update:(ref,v)=>w.push([ref.path,{...p().docs[ref.path],...clone(v)}]),delete:ref=>w.push([ref.path,null])});for(const [k,v] of w){if(v===null)delete p().docs[k];else p().docs[k]=v;p().committed.push(k)}return r};
  export const setDoc=async()=>{}; export const updateDoc=async()=>{}; export const getDocs=async()=>({docs:[]}); export const writeBatch=()=>({}); export const deleteField=()=>undefined;
  export const fetchAuthoritativeShowsForUser=async uid=>{p().libraryReads++;const root='users/'+uid+'/shows/';return Object.entries(p().docs).filter(([k])=>k.startsWith(root)).map(([k,v])=>({...clone(v),id:k.slice(root.length)}))};
  export const useShowsStore={getState:()=>({setShows(){},fetchShows:async()=>{}})}; export const getServerConfirmedLibrary=()=>[];
  export const useSyncStore={getState:()=>({setPlexSyncStatus(){}})};export const useJellyfinSyncStatus={getState:()=>({pausedUid:p().pausedUid}),setState:s=>{if('status' in s)p().statuses.push(s.status);if('pausedUid' in s)p().pausedUid=s.pausedUid}};
  export const useToastStore={getState:()=>({showToast:(message,tone)=>p().toasts.push({message,tone})})}; export const openExternalUrl=()=>{}; export const getPlexClientId=()=>'';
  export const getPlexLastSyncTimestamp=()=>0,setPlexLastSyncTimestamp=()=>{},getPlexResolutionCache=()=>({}),setPlexResolutionCache=()=>{},mergePlexResolutionCaches=a=>a,compactPlexResolutionCache=a=>a,PLEX_CREDENTIALS_CLEARED_EVENT='x',getPlexUserStorageKey=()=>'',reconcilePlexTokenWithCloud=()=>null,getStoredPlexToken=()=>null,getPlexMediaKey=()=>'',usePlexAvailabilityStore={getState:()=>({})};
`;

let compiled: Promise<string> | null = null;
async function compile(): Promise<string> {
  const entry = ['jellyfin/jellyfinSyncEngine', 'jellyfin/jellyfinApi', 'jellyfin/jellyfinAccount', '../lib/libraryImportLock'].map(name => `export * from './src/features/${name}';`).join('\n');
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'error',
    plugins: [{ name: 'ports', setup(builder) {
      builder.onResolve({ filter: MOCKED }, () => ({ path: 'ports', namespace: 'ports' }));
      builder.onLoad({ filter: /.*/, namespace: 'ports' }, () => ({ contents: PORTS }));
    } }],
  });
  return result.outputFiles[0].text;
}

export async function jellyfinHarness(overrides: Partial<JellyfinPorts> = {}): Promise<{ ports: JellyfinPorts; jellyfin: JellyfinModule }> {
  const ports: JellyfinPorts = {
    user: { uid: 'user-a' }, native: true, fetch: globalThis.fetch, docs: {}, committed: [], libraryReads: 0, statuses: [], pausedUid: null, toasts: [], logs: [], tmdbCalls: [], listeners: [],
    tmdb: { details: {}, external: {} }, storage: new Map(), ...overrides,
  };
  const module = { exports: {} as JellyfinModule };
  const localStorage = { getItem: (key: string) => ports.storage.get(key) ?? null, setItem: (key: string, value: string) => { ports.storage.set(key, value); }, removeItem: (key: string) => { ports.storage.delete(key); } };
  const source = await (compiled ??= compile());
  vm.runInContext(source, vm.createContext({
    module, exports: module.exports, __ports: ports, localStorage, console, URL, URLSearchParams, Headers, Response, AbortController, AbortSignal, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, queueMicrotask, performance, fetch: (input: string, init?: RequestInit) => ports.fetch(input, init),
  }));
  return { ports, jellyfin: module.exports };
}
