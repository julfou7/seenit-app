/**
 * SEENIT-SECURITY-005 : le secret des webhooks Sonarr/Radarr n'est jamais stocké dans l'arbre
 * `users/{uid}` lisible par le client. Il vit dans le document serveur
 * `downloadWebhookEndpoints/{endpointId}` (refus par défaut des règles), à côté de son hash ;
 * l'API authentifiée le renvoie à son seul propriétaire pour l'écran de configuration.
 */
export interface WebhookSecretState {
  settings: { endpointId?: unknown; secret?: unknown };
  endpoint: { uid?: unknown; secret?: unknown } | null;
}

export type WebhookSecretPlan =
  | { kind: 'reuse'; endpointId: string; secret: string; migrateLegacySecret: boolean }
  | { kind: 'create' };

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export function planPersonalWebhookConfig(uid: string, state: WebhookSecretState, rotate: boolean): WebhookSecretPlan {
  if (rotate) return { kind: 'create' };
  const endpointId = state.settings.endpointId;
  if (!nonEmpty(endpointId) || !state.endpoint || state.endpoint.uid !== uid) return { kind: 'create' };

  const legacySecret = nonEmpty(state.settings.secret) ? state.settings.secret : null;
  if (nonEmpty(state.endpoint.secret)) {
    return { kind: 'reuse', endpointId, secret: state.endpoint.secret, migrateLegacySecret: legacySecret !== null };
  }
  if (legacySecret) return { kind: 'reuse', endpointId, secret: legacySecret, migrateLegacySecret: true };
  return { kind: 'create' };
}
