import type { JellyfinSyncStatus } from './jellyfinSyncStatus.ts';

const FRESH_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function lastSyncLabel(lastSync: number | null, now: number): string {
  if (!lastSync) return 'Aucune synchro Jellyfin pour l’instant';
  const hours = Math.floor((now - lastSync) / HOUR_MS);
  const format = new Intl.RelativeTimeFormat('fr-FR', { numeric: 'auto' });
  return hours < 1 ? 'Dernière synchro il y a moins d’une heure' : `Dernière synchro ${hours < 48 ? format.format(-hours, 'hour') : format.format(-Math.floor(hours / 24), 'day')}`;
}

/** SEENIT-JELLYFIN-003 : ce que disent l'anneau, le point et la fenêtre du raccourci Jellyfin de l'accueil. */
export function describeJellyfinShortcut(status: JellyfinSyncStatus | null, lastSync: number | null, paused: boolean, now: number): {
  busy: boolean; percent: number | undefined; dot: 'ok' | 'warn' | 'error' | undefined; message: string;
} {
  if (status?.busy) return { busy: true, percent: status.percent, dot: undefined, message: paused ? 'En pause' : status.message };
  // Serveur de la maison hors de portée : normal en déplacement, donc pas un état d'alerte tant que la synchro est récente.
  const dot = status?.reconnect ? 'error' : lastSync && now - lastSync < FRESH_MS ? 'ok' : 'warn';
  return { busy: false, percent: undefined, dot, message: status?.message ?? lastSyncLabel(lastSync, now) };
}
