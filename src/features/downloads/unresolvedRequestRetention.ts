/**
 * Durée de vie d'une demande SeenIt restée sans transfert (#1170, AUD-FS-08).
 * Décision du propriétaire du 20/12/2026 : une demande en erreur est gardée
 * 30 jours, une demande en attente 90 jours, comptés depuis son dernier
 * changement d'état. Aucune demande n'est plus conservée indéfiniment.
 */
export const ERROR_REQUEST_RETENTION_MS = 30 * 86_400_000;
export const WAITING_REQUEST_RETENTION_MS = 90 * 86_400_000;

export interface UnresolvedRequestClock {
  status?: string;
  statusChangedAt?: unknown;
  addedAt?: unknown;
}

function positiveMillis(value: unknown): number | undefined {
  const millis = Number(value);
  return Number.isFinite(millis) && millis > 0 && millis < Number.MAX_SAFE_INTEGER ? millis : undefined;
}

export function unresolvedRequestRetentionMs(status: string | undefined): number | undefined {
  if (status === 'error') return ERROR_REQUEST_RETENTION_MS;
  if (status === 'waiting') return WAITING_REQUEST_RETENTION_MS;
  return undefined;
}

/** Échéance d'une demande en attente ou en erreur ; undefined pour les autres états. */
export function unresolvedRequestExpiresAt(item: UnresolvedRequestClock, now: number): number | undefined {
  const retention = unresolvedRequestRetentionMs(item.status);
  if (retention === undefined) return undefined;
  const since = positiveMillis(item.statusChangedAt) ?? positiveMillis(item.addedAt) ?? now;
  return since + retention;
}

export function isUnresolvedRequestExpired(item: UnresolvedRequestClock, now: number): boolean {
  const expiresAt = unresolvedRequestExpiresAt(item, now);
  return expiresAt !== undefined && expiresAt <= now;
}
