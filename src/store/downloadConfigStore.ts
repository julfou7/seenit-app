import { create } from 'zustand';
import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db } from '../lib/firebase';
import { invalidateQbitCache } from '../services/sonarrRadarr';
import { appLogger } from './logStore';
import {
  normalizeDownloadConfigPatch,
  parseDownloadConfigDocument,
  type DownloadClientConfig
} from '../features/downloads/downloadConfigBoundary';
import { revealedSecretsForStore, splitStoredDownloadSecrets, type RevealedDownloadSecrets } from '../features/downloads/downloadConfigSecrets';

export type { DownloadClientConfig } from '../features/downloads/downloadConfigBoundary';

interface DownloadConfigState extends DownloadClientConfig {
  scopeUid: string | null;
  isHydrated: boolean;
  isSaving: boolean;
  saveError: string | null;
  setConfig: (config: Partial<DownloadClientConfig>, saveToCloud?: boolean) => void;
  saveConfig: (config: Partial<DownloadClientConfig>) => Promise<boolean>;
  resetConfig: () => void;
  syncFromCloud: () => Promise<void>;
  saveToCloud: () => Promise<boolean>;
}

const DEFAULT_CONFIG: DownloadClientConfig = {
  downloadsEnabled: false,
  c411ApiKey: '',
  sonarrUrl: '',
  sonarrApiKey: '',
  sonarr1080pProfileId: null,
  sonarr4kProfileId: null,
  radarrUrl: '',
  radarrApiKey: '',
  radarr1080pProfileId: null,
  radarr4kProfileId: null,
  qbittorrentUrl: '',
  qbittorrentUsername: '',
  qbittorrentPassword: '',
  autoSendToDownloader: true
};

let downloadConfigEpoch = 0;
let lastWebhookProvisionFingerprint = '';
let activeWebhookProvisionFingerprint = '';
let activeWebhookProvisionPromise: Promise<boolean> | null = null;

function getWebhookProvisionFingerprint(config: DownloadClientConfig, uid: string): string {
  return JSON.stringify([
    uid,
    config.downloadsEnabled === true,
    config.sonarrUrl || '',
    config.sonarrApiKey || '',
    config.radarrUrl || '',
    config.radarrApiKey || ''
  ]);
}

function provisionDownloadWebhooks(
  config: DownloadClientConfig,
  uid: string,
  force = false
): Promise<boolean> {
  const hasArrConfig = Boolean(
    (config.sonarrUrl && config.sonarrApiKey) || (config.radarrUrl && config.radarrApiKey)
  );
  if (config.downloadsEnabled !== true || !hasArrConfig) return Promise.resolve(true);

  const fingerprint = getWebhookProvisionFingerprint(config, uid);
  if (!force && fingerprint === lastWebhookProvisionFingerprint) return Promise.resolve(true);
  if (fingerprint === activeWebhookProvisionFingerprint && activeWebhookProvisionPromise) {
    return activeWebhookProvisionPromise;
  }

  activeWebhookProvisionFingerprint = fingerprint;
  // Chargé à la demande (hors bundle d'entrée).
  const promise = import('../features/downloads/downloadWebhookProvisioning')
    .then(module => module.ensureDownloadNotificationWebhooks(config))
    .then(results => {
      const failedServices = results
        .filter(result => result.action === 'failed')
        .map(result => result.service);
      if (failedServices.length === 0) {
        lastWebhookProvisionFingerprint = fingerprint;
        return true;
      }
      appLogger.warn(
        'sync',
        `[DownloadConfig] Notifications Arr à réparer lorsque le service sera joignable : ${failedServices.join(', ')}.`
      );
      return false;
    })
    .catch(() => {
      appLogger.warn('sync', '[DownloadConfig] Provisioning automatique des notifications Arr indisponible.');
      return false;
    })
    .finally(() => {
      if (activeWebhookProvisionFingerprint === fingerprint) {
        activeWebhookProvisionFingerprint = '';
        activeWebhookProvisionPromise = null;
      }
    });
  activeWebhookProvisionPromise = promise;
  return promise;
}

// Chargé à la demande : garde le bundle d'entrée sous son budget.
const loadSecretsApi = () => import('../features/downloads/downloadConfigSecretsApi');

// SEENIT-SECURITY-006 : dernière empreinte des secrets stockés et leurs valeurs en clair obtenues du backend.
let revealedSecrets: ({ uid: string; fingerprint: string } & RevealedDownloadSecrets) | null = null;
let activeReveal: { uid: string; fingerprint: string } | null = null;
let latestStoredFingerprint: { uid: string; fingerprint: string } | null = null;

function applyCloudDownloadConfig(uid: string, epoch: number, parsed: Partial<DownloadClientConfig>): void {
  const { visible, storedFingerprint } = splitStoredDownloadSecrets(parsed);
  latestStoredFingerprint = { uid, fingerprint: storedFingerprint };
  if (!storedFingerprint) {
    revealedSecrets = { uid, fingerprint: '', values: {}, unreadable: [] };
    const config = { ...visible, c411ApiKey: '', sonarrApiKey: '', radarrApiKey: '', qbittorrentPassword: '' };
    useDownloadConfigStore.setState({ ...config, isHydrated: true, saveError: null });
    void provisionDownloadWebhooks({ ...DEFAULT_CONFIG, ...config }, uid);
    return;
  }
  if (revealedSecrets?.uid === uid && revealedSecrets.fingerprint === storedFingerprint) {
    const config = { ...visible, ...revealedSecretsForStore(revealedSecrets) };
    useDownloadConfigStore.setState({ ...config, isHydrated: true, saveError: null });
    void provisionDownloadWebhooks({ ...DEFAULT_CONFIG, ...config }, uid);
    return;
  }

  // Les secrets scellés (ou hérités en clair, que le backend scelle à cette lecture) passent par l'API.
  useDownloadConfigStore.setState({ ...visible, saveError: null });
  if (activeReveal?.uid === uid && activeReveal.fingerprint === storedFingerprint) return;
  activeReveal = { uid, fingerprint: storedFingerprint };
  void loadSecretsApi()
    .then(api => api.revealDownloadConfigSecrets(uid))
    .then(({ values, unreadable }) => {
      if (epoch !== downloadConfigEpoch || auth.currentUser?.uid !== uid) return;
      // Une réponse arrivée après un changement plus récent des secrets stockés est ignorée.
      if (latestStoredFingerprint?.uid !== uid || latestStoredFingerprint.fingerprint !== storedFingerprint) return;
      revealedSecrets = { uid, fingerprint: storedFingerprint, values, unreadable };
      // Retour Codex PR #1185 : un champ devenu illisible est vidé, jamais conservé puis renvoyé.
      const secrets = revealedSecretsForStore(revealedSecrets);
      useDownloadConfigStore.setState({
        ...secrets,
        isHydrated: true,
        saveError: unreadable.length > 0 ? 'Certaines clés enregistrées sont illisibles : saisissez-les à nouveau.' : null
      });
      void provisionDownloadWebhooks({ ...DEFAULT_CONFIG, ...useDownloadConfigStore.getState(), ...secrets }, uid);
    })
    .catch((error: unknown) => {
      if (epoch !== downloadConfigEpoch || auth.currentUser?.uid !== uid) return;
      appLogger.warn('sync', '[DownloadConfig] Clés chiffrées indisponibles', error);
      useDownloadConfigStore.setState({
        isHydrated: true,
        saveError: error instanceof Error && error.message ? error.message : 'Réglages chiffrés indisponibles.'
      });
    })
    .finally(() => {
      if (activeReveal?.uid === uid && activeReveal.fingerprint === storedFingerprint) activeReveal = null;
    });
}

export const useDownloadConfigStore = create<DownloadConfigState>()((set, get) => ({
  ...DEFAULT_CONFIG,
  scopeUid: null,
  isHydrated: false,
  isSaving: false,
  saveError: null,

  setConfig: (newConfig, shouldSave = true) => {
    set({ ...normalizeDownloadConfigPatch(newConfig), saveError: null });
    if (shouldSave) void get().saveToCloud();
  },

  saveConfig: async newConfig => {
    const previous = get();
    const normalized = normalizeDownloadConfigPatch(newConfig);
    const qbitScopeChanged =
      (normalized.qbittorrentUrl !== undefined && normalized.qbittorrentUrl !== previous.qbittorrentUrl)
      || (normalized.qbittorrentUsername !== undefined && normalized.qbittorrentUsername !== previous.qbittorrentUsername)
      || (normalized.qbittorrentPassword !== undefined && normalized.qbittorrentPassword !== previous.qbittorrentPassword);
    set({ ...normalized, saveError: null });
    if (qbitScopeChanged) invalidateQbitCache();
    return get().saveToCloud();
  },

  resetConfig: () => {
    set({ ...DEFAULT_CONFIG, saveError: null });
    void get().saveToCloud();
  },

  syncFromCloud: async () => {
    const user = auth.currentUser;
    const requestEpoch = downloadConfigEpoch;
    if (!user) {
      set({ isHydrated: true });
      return;
    }

    try {
      const docRef = doc(db, 'users', user.uid, 'settings', 'downloadConfig');
      const snap = await getDoc(docRef);
      if (requestEpoch !== downloadConfigEpoch || auth.currentUser?.uid !== user.uid) return;
      if (snap.exists()) {
        applyCloudDownloadConfig(user.uid, requestEpoch, parseDownloadConfigDocument(snap.data()));
      } else {
        set({ isHydrated: true, saveError: null });
      }
    } catch (error) {
      if (requestEpoch !== downloadConfigEpoch || auth.currentUser?.uid !== user.uid) return;
      appLogger.warn('sync', '[DownloadConfig] Erreur syncFromCloud', error);
      set({
        isHydrated: true,
        saveError: error instanceof Error && error.message ? error.message : 'Impossible de charger la configuration.'
      });
    }
  },

  saveToCloud: async () => {
    const user = auth.currentUser;
    const requestEpoch = downloadConfigEpoch;
    if (!user) {
      set({ isSaving: false, saveError: 'Utilisateur non connecté.' });
      return false;
    }

    set({ isSaving: true, saveError: null });

    try {
      const current = get();
      const dataToSave: DownloadClientConfig = {
        downloadsEnabled: current.downloadsEnabled === true,
        c411ApiKey: current.c411ApiKey || '',
        sonarrUrl: current.sonarrUrl || '',
        sonarrApiKey: current.sonarrApiKey || '',
        sonarr1080pProfileId: current.sonarr1080pProfileId ?? null,
        sonarr4kProfileId: current.sonarr4kProfileId ?? null,
        radarrUrl: current.radarrUrl || '',
        radarrApiKey: current.radarrApiKey || '',
        radarr1080pProfileId: current.radarr1080pProfileId ?? null,
        radarr4kProfileId: current.radarr4kProfileId ?? null,
        qbittorrentUrl: current.qbittorrentUrl || '',
        qbittorrentUsername: current.qbittorrentUsername || '',
        qbittorrentPassword: current.qbittorrentPassword || '',
        autoSendToDownloader: current.autoSendToDownloader ?? true
      };

      // Les secrets ne sont jamais écrits par le client : le backend les scelle (SEENIT-SECURITY-006).
      const api = await loadSecretsApi();
      const known = revealedSecrets?.uid === user.uid ? revealedSecrets : null;
      // Retour Codex PR #1185 : seuls les champs modifiés ici partent, jamais une copie en cache.
      const secrets = api.selectDownloadSecretsToSeal(api.pickDownloadConfigSecrets(dataToSave), known);
      const docRef = doc(db, 'users', user.uid, 'settings', 'downloadConfig');
      await setDoc(docRef, api.withoutDownloadConfigSecrets(dataToSave), { merge: true });
      await api.sealDownloadConfigSecrets(user.uid, secrets);
      // Retour Codex PR #1185 : le cache n'adopte les nouvelles valeurs qu'une fois acceptées par le backend.
      // Le store reprend aussi ces valeurs : un instantané arrivé avant la fin du PUT y a remis l'ancien cache.
      if (known && revealedSecrets === known && requestEpoch === downloadConfigEpoch && auth.currentUser?.uid === user.uid) {
        revealedSecrets = { ...known, values: { ...known.values, ...secrets } };
        set({ ...secrets });
      }
      await provisionDownloadWebhooks(dataToSave, user.uid, true);
      if (requestEpoch !== downloadConfigEpoch || auth.currentUser?.uid !== user.uid) return true;
      set({ isSaving: false, saveError: null, isHydrated: true });
      return true;
    } catch (error) {
      if (requestEpoch !== downloadConfigEpoch || auth.currentUser?.uid !== user.uid) return false;
      appLogger.warn('sync', '[DownloadConfig] Erreur saveToCloud', error);
      set({
        isSaving: false,
        saveError: error instanceof Error && error.message ? error.message : 'Impossible de sauvegarder la configuration.'
      });
      return false;
    }
  }
}));

if (typeof window !== 'undefined') {
  try {
    localStorage.removeItem('seenit_download_config');
  } catch {}

  let unsubscribeSnapshot: (() => void) | null = null;

  onAuthStateChanged(auth, user => {
    downloadConfigEpoch += 1;
    lastWebhookProvisionFingerprint = '';
    revealedSecrets = null;
    activeReveal = null;
    latestStoredFingerprint = null;
    const listenerEpoch = downloadConfigEpoch;
    const listenerUid = user?.uid;
    invalidateQbitCache();
    if (unsubscribeSnapshot) {
      unsubscribeSnapshot();
      unsubscribeSnapshot = null;
    }

    useDownloadConfigStore.setState({
      ...DEFAULT_CONFIG,
      scopeUid: user?.uid || null,
      isHydrated: false,
      isSaving: false,
      saveError: null
    });

    if (!user) {
      useDownloadConfigStore.setState({ isHydrated: true });
      return;
    }

    try {
      const docRef = doc(db, 'users', user.uid, 'settings', 'downloadConfig');
      unsubscribeSnapshot = onSnapshot(
        docRef,
        snapshot => {
          if (listenerEpoch !== downloadConfigEpoch || auth.currentUser?.uid !== listenerUid) return;
          if (snapshot.exists()) {
            if (listenerUid) applyCloudDownloadConfig(listenerUid, listenerEpoch, parseDownloadConfigDocument(snapshot.data()));
          } else {
            useDownloadConfigStore.setState({ isHydrated: true });
          }
        },
        error => {
          if (listenerEpoch !== downloadConfigEpoch || auth.currentUser?.uid !== listenerUid) return;
          appLogger.warn('sync', '[DownloadConfig] Firestore snapshot warning', error);
          useDownloadConfigStore.setState({
            isHydrated: true,
            saveError: error?.message || 'Synchronisation des réglages indisponible.'
          });
        }
      );
    } catch (error) {
      appLogger.warn('sync', '[DownloadConfig] Impossible d’établir le snapshot Firestore', error);
      useDownloadConfigStore.setState({ isHydrated: true });
    }
  });
}
