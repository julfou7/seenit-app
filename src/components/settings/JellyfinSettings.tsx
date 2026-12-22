import { useEffect, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { disconnectJellyfin, saveJellyfinAccount, watchJellyfinAccount, type JellyfinAccount } from '../../features/jellyfin/jellyfinAccount';
import { findJellyfinServer, JellyfinError, signInToJellyfin } from '../../features/jellyfin/jellyfinApi';
import { performJellyfinSync } from '../../features/jellyfin/jellyfinSyncEngine';
import { appLogger } from '../../store/logStore';
import { useJellyfinSyncStatus } from '../../features/jellyfin/jellyfinSyncStatus';
import { useToastStore } from '../../store/toastStore';
import { SettingsCard, SettingsConfirm, SettingsGroup, SettingsRow, type SettingsTone } from './SettingsUi';

const FRESH_MS = 24 * 60 * 60 * 1000;

/** `account` : `undefined` tant que le compte n'est pas lu, `null` si aucun serveur n'est connecté. */
export interface JellyfinAccountView { account: JellyfinAccount | null | undefined; unavailable: boolean; retry: () => void }

export function useJellyfinAccount(uid: string | undefined): JellyfinAccountView {
  const [state, setState] = useState<{ uid?: string; account?: JellyfinAccount | null; unavailable?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!uid) return;
    setState({ uid });
    return watchJellyfinAccount(uid, account => setState({ uid, account }), () => setState({ uid, unavailable: true }));
  }, [uid, attempt]);
  const own = state.uid === uid ? state : {};
  return { account: own.account, unavailable: Boolean(own.unavailable), retry: () => setAttempt(value => value + 1) };
}

export function useJellyfinState(uid: string | undefined, { account, unavailable }: JellyfinAccountView, formatAgo: (time: number) => string | null): { text: string; tone?: SettingsTone; busy: boolean } {
  const status = useJellyfinSyncStatus(state => state.status);
  const own = status?.uid === uid ? status : null;
  if (!uid) return { text: 'Connecte-toi pour associer Jellyfin', busy: false };
  if (unavailable) return { text: 'Compte non vérifié', tone: 'warn', busy: false };
  if (account === undefined) return { text: 'Vérification…', busy: false };
  if (!account) return { text: 'Non connecté', busy: false };
  if (own?.busy) return { text: own.message, tone: 'busy', busy: true };
  if (own?.error) return { text: own.message, tone: 'warn', busy: false };
  if (!account.lastSyncTimestamp) return { text: 'Connecté · jamais synchronisé', tone: 'warn', busy: false };
  return { text: `Connecté · synchro ${formatAgo(account.lastSyncTimestamp)}`, tone: Date.now() - account.lastSyncTimestamp < FRESH_MS ? 'ok' : 'warn', busy: false };
}

function JellyfinSignIn({ uid }: { uid: string }) {
  const [server, setServer] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const found = await findJellyfinServer(server, uid);
      const session = await signInToJellyfin(found, username.trim(), password, uid);
      await saveJellyfinAccount(uid, found, session);
      setPassword('');
      useToastStore.getState().showToast(`${found.name} connecté !`, 'success');
      void performJellyfinSync({ delta: false });
    } catch (failure) {
      appLogger.warn('sync', '[Jellyfin] Connexion impossible.', { code: failure instanceof JellyfinError ? failure.code : 'unknown' });
      setError(failure instanceof Error ? failure.message : 'Connexion à Jellyfin impossible.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard tile="JF" tone={error ? 'error' : undefined} title="Jellyfin non connecté" spinning={busy}
      sub="Associe ton serveur pour importer ce que tu y regardes. Ton mot de passe n’est jamais enregistré.">
      <form className="reg-form" onSubmit={event => void connect(event)}>
        <label className="reg-field">Adresse du serveur
          <input value={server} onChange={event => setServer(event.target.value)} placeholder="192.168.1.10:8096" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
        </label>
        <label className="reg-field">Identifiant
          <input value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
        </label>
        <label className="reg-field">Mot de passe
          <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" />
        </label>
        {error && <p className="reg-message" role="alert">{error}</p>}
        <button type="submit" className="reg-primary" disabled={busy || !server.trim() || !username.trim()}>{busy ? 'Connexion…' : 'Connecter Jellyfin'}</button>
      </form>
    </SettingsCard>
  );
}

export function JellyfinSettings({ uid, view, state }: {
  uid: string | undefined;
  view: JellyfinAccountView;
  state: ReturnType<typeof useJellyfinState>;
}) {
  const [confirming, setConfirming] = useState(false);
  const { account, unavailable, retry } = view;
  if (!uid) return <SettingsCard tile="JF" title="Jellyfin" sub="Connecte-toi à ton compte SeenIt pour associer Jellyfin." />;
  if (unavailable) {
    return (
      <SettingsCard tile="JF" tone="error" title="Vérification impossible" sub="Ton compte Jellyfin n’a pas pu être lu. Vérifie ta connexion, puis réessaie.">
        <button type="button" className="reg-primary" onClick={retry}>Réessayer</button>
      </SettingsCard>
    );
  }
  if (account === undefined) return <SettingsCard tile="JF" title="Jellyfin" sub="Vérification de ton compte…" spinning />;
  if (!account) return <JellyfinSignIn uid={uid} />;

  const disconnect = async () => {
    setConfirming(false);
    try {
      await disconnectJellyfin(uid, account);
      useJellyfinSyncStatus.setState({ status: null });
      useToastStore.getState().showToast('Jellyfin déconnecté.', 'info');
    } catch {
      useToastStore.getState().showToast('Déconnexion de Jellyfin impossible pour le moment.', 'error');
    }
  };

  return (
    <>
      <SettingsCard tile="JF" tone={state.tone === 'ok' ? 'ok' : undefined} title={account.serverName} spinning={state.busy}
        sub={account.username ? `Compte ${account.username}` : undefined} status={state.text} statusTone={state.tone}>
        {!state.busy && <button type="button" className="reg-primary" onClick={() => void performJellyfinSync({ delta: true })}>Synchroniser maintenant</button>}
      </SettingsCard>
      <SettingsGroup title="Actions" foot="Un serveur accessible seulement chez toi se synchronise quand cet appareil est sur ton réseau.">
        <SettingsRow icon={RefreshCw} label="Synchro complète" sub="Relit toute ta bibliothèque Jellyfin, y compris les titres démarqués" disabled={state.busy}
          onClick={() => void performJellyfinSync({ delta: false })} />
      </SettingsGroup>
      <button type="button" className="reg-danger" onClick={() => setConfirming(true)}>Déconnecter Jellyfin</button>
      {confirming && (
        <SettingsConfirm title="Déconnecter Jellyfin ?" body="Les synchros s’arrêtent. Ton historique SeenIt ne bouge pas."
          confirmLabel="Déconnecter" onCancel={() => setConfirming(false)} onConfirm={() => void disconnect()} />
      )}
    </>
  );
}
