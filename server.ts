import { androidPushPresentation } from './src/features/notifications/androidPushPresentation';
import express, { Request, type Response, NextFunction } from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import cron from "node-cron";
import { getMessaging } from "firebase-admin/messaging";
import { adminAuth, adminDb } from "./src/lib/firebase-admin.ts";
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { planPersonalWebhookConfig } from './src/features/downloads/downloadWebhookSecretStore.ts';
import { loadSettingsEncryptionKey, readStoredSettingsSecret, sealSettingsSecret, settingsSecretAad } from './src/features/security/settingsSecretCipher.ts';
import { DOWNLOAD_CONFIG_SECRET_FIELDS, isSealedSettingsSecret, type DownloadConfigSecretField } from './src/features/security/settingsSecretFormat.ts';
import { plexTokenFingerprint } from './src/features/plex/plexTokenFingerprint.ts';
import { parseJellyfinAccountInput } from './src/features/runtime/jellyfinAccountInput.ts';
import { createPlexSyncProgressReporter } from "./src/features/runtime/plexSyncProgressReporter.ts";
import { mapOrderedWithConcurrency } from "./src/features/runtime/orderedConcurrency.ts";
import { createRequestLimiter, PLEX_ABSENT_SERVER_PROBE_MS, PLEX_SERVER_MAX_REQUESTS, probePlexConnections, readRemainingPlexPages, withoutUnusedPlexFields } from "./src/features/runtime/plexCollect.ts";

// SEENIT-PLEX-012 : délais de collecte sous le timeout Cloud Run (900 s) et sous ceux de l'app (12 min / 45 s).
const PLEX_FULL_COLLECT_DEADLINE_MS = 10 * 60_000;
/** Pages de 100 lues au plus dans l'historique PMS d'un serveur (delta et repli de la complète). */
const PMS_HISTORY_MAX_PAGES = 50;
/** Élément Plex brut : forme ouverte, lue champ par champ. */
type PlexRawItem = Record<string, unknown>;
interface PlexConnectionResource { uri?: string; local?: boolean; relay?: boolean }
interface PlexServerResource { name?: string; clientIdentifier?: string; accessToken?: string; owned?: unknown; presence?: unknown; connections?: PlexConnectionResource[] }
interface PlexSectionResource { key?: string; type?: string; title?: string }
interface PlexSyncEntry { raw: PlexRawItem; source: string; sourceKind: string; availableOnServer?: boolean; datingOnly?: boolean; accountActivityOnly?: boolean; serverName?: string; serverId?: string; serverUri?: string; serverToken?: string }
const plexGuidValues = (value: unknown): string[] => Array.isArray(value) ? value.map((entry: unknown) => typeof entry === 'string' ? entry : String((entry as { id?: unknown } | null)?.id || '')).filter(Boolean) : [];
const isPlexOwned = (owned: unknown) => owned === true || owned === 1 || owned === '1';
const PLEX_DELTA_COLLECT_DEADLINE_MS = 40_000;
import { processReleaseUpdateNotificationRequest } from "./src/features/release/releaseUpdatePushBackend.ts";
import { isReleaseUpdatePushFailure } from "./src/features/release/releaseUpdatePushCore.ts";
import { GithubReleaseAssetError, resolveLatestApkDownloadLocation, toPublicReleaseList } from "./src/features/release/githubReleaseAssetDownload.ts";
import { DecodedIdToken } from "firebase-admin/auth";
import dns from "node:dns/promises";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  downloadSecretMatches,
  hashDownloadSecret,
  isAllowedServiceProxyPath,
  isInvalidFcmTokenError,
  selectUserNotificationDevices
} from "./src/features/downloads/downloadBackendSecurity.ts";
import { buildC411SearchParams } from "./src/features/downloads/c411Query.ts";
import { C411TopError, fetchC411TopPage, fetchC411Torrents } from "./src/features/downloads/c411Backend.ts";
import { isC411TopScope, type C411TmdbIdentity } from "./src/features/downloads/c411Top.ts";
import { buildDownloadWebhookPresentation } from "./src/features/downloads/downloadWebhookNotification.ts";
import { downloadServiceTimeoutMs } from "./src/features/downloads/downloadServiceTimeout.ts";
import { deliverDownloadWebhookPresentation } from "./src/features/downloads/downloadWebhookDelivery.ts";
import { createDownloadNotificationMediaResolver } from './src/features/downloads/downloadNotificationPoster.ts';
// Affiche et titre français de la fiche TMDB (SEENIT-NOTIFICATION-003, SEENIT-DOWNLOAD-022).
const resolveDownloadNotificationMedia = createDownloadNotificationMediaResolver();
import { processDownloadFailureNotification } from "./src/features/downloads/downloadFailureNotificationBackend.ts";
import { FriendError, acceptFriend, getFriendsOverview, publishFriendCard, recommendToFriend, removeFriend, requestFriend, type FriendNotifier } from "./src/features/friends/friendsBackend.ts";
import { friendDisplayName } from "./src/features/friends/friendsCore.ts";
import { supportsPlexAvailabilityBackgroundV1 } from "./src/features/notifications/notificationCapabilities.ts";
import { normalizePlexAvailabilityTraceBatch } from "./src/features/notifications/plexAvailabilityDiagnostics.ts";
import { executeIdempotentMutation, type TimedMutationResult } from "./src/features/downloads/downloadIdempotency.ts";
import { apiErrorMiddleware, apiNotFoundHandler, backendHealthHandler, installAsyncRouteForwarding, seenItCorsMiddleware } from "./src/features/runtime/backendRuntime.ts";
import { applySeenItServiceWorkerHeaders, createSeenItSecurityHeadersMiddleware } from "./src/features/runtime/pwaSecurityHeaders.ts";
import { createSeenItFrontendRouter } from "./src/features/runtime/staticFrontend.ts";
import { createJsonGzipMiddleware } from "./src/features/runtime/responseCompression.ts";
import { emitOperationalEvent } from "./src/features/runtime/operationalEvent.ts";
import {
  CLIENT_OPERATIONAL_SIGNAL_METADATA,
  normalizeClientOperationalSignalBatch
} from "./src/features/logging/clientOperationalSignals.ts";
import { assertMediaProviderSecrets, registerMediaProviderRoutes } from './src/features/providers/mediaProviderBackend.ts';
import { registerNewsScoopRoutes } from './src/features/news/newsScoopsBackend.ts';
import {
  buildPlexParentShowIdentityItem,
  extractPlexExternalIds,
  getPlexMetadataLookupKey,
  getPlexParentShowMetadataLookupKey,
  getStrongPlexSourceIdentity,
  unwrapPlexMediaItem
} from "./src/features/plex/plexIdentity.ts";
import {
  isPlexLibraryItemWatched,
  normalizePlexAccountHistoryNode,
  PLEX_ACCOUNT_HISTORY_DATED_QUERY,
  PLEX_ACTIVITY_FEED_MAX_PAGES,
  PLEX_ACTIVITY_FEED_QUERY,
  buildPlexActivityDatingItems,
  buildPlexLibraryIdentity,
  attachPlexAccountEventIdentity,
  collectPlexActivityDates,
  collectPlexActivityEvents,
  hydratePlexActivityEntry,
  isIdentitylessPlexHistoryRaw,
  isPlexHistoryEntryBefore,
  type PlexActivityEvent,
  isExcludedAccountHistoryEntry,
  pickPlexProvenViewedAt,
  type PlexActivityDate,
  reconcileAccountHistoryWithLibraries,
  isOwnerPmsHistoryEntry,
  PLEX_ACCOUNT_HISTORY_MINIMAL_QUERY,
  PLEX_ACCOUNT_HISTORY_QUERY
} from "./src/features/plex/plexAccountHistory.ts";
import { evaluatePlexSourceCompletion } from "./src/features/plex/plexSyncIntegrity.ts";
import { buildPlexLibraryWatchState, mergePlexLibraryWatchStates, type PlexLibraryWatchState } from "./src/features/plex/plexLibraryWatchState.ts";
import {
  isAuthoritativePlexWatchlistEndpoint,
  isRecognizedPlexWatchlistPayload
} from "./src/features/plex/plexWatchlistTracking.ts";
import { readExplicitPlexCurrentWatchState } from "./src/features/runtime/plexAccountCurrentState.ts";

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

function operationalErrorCode(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') return fallback;
  const details = error as { code?: unknown; name?: unknown };
  return String(details.code ?? details.name ?? fallback).slice(0, 80);
}

export function supportsPlexOwnedUnwatch(rawVersion: unknown): boolean {
  const match = String(rawVersion || '').trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return major > 1
    || (major === 1 && minor > 4)
    || (major === 1 && minor === 4 && patch >= 111);
}


export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized: Missing token" });
  }

  const token = authHeader.split("Bearer ")[1];
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = decodedToken;
    next();
  } catch (error) {
    console.error("Error verifying Firebase ID token:", error);
    return res.status(401).json({ error: "Unauthorized: Invalid token" });
  }
};

const WEBHOOK_SECRET_HEADER = 'x-seenit-webhook-secret';

interface RateLimitBucket { count: number; resetAt: number }
const rateLimitBuckets = new Map<string, RateLimitBucket>();
const proxyMutationCache = new Map<string, TimedMutationResult<Record<string, unknown>>>();
const proxyMutationsInFlight = new Map<string, Promise<Record<string, unknown>>>();

const PARENTAL_EVIDENCE_COLLECTION = 'publicParentalRatingEvidence';
// #1167 : v2 = détails compacts actuels (`compactParentalDetails`) avec `expireAt` ; une preuve v1 (formes
// mélangées) est ignorée puis recalculée.
const PARENTAL_EVIDENCE_SCHEMA_VERSION = 2;
const PARENTAL_EVIDENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

async function readPersistedParentalEvidence(keys: string[]): Promise<Map<string, unknown>> {
  const safeKeys = [...new Set(keys)].filter(key => /^(movie|tv):[1-9]\d{0,12}$/.test(key)).slice(0, 40);
  if (safeKeys.length === 0) return new Map();
  const refs = safeKeys.map(key => adminDb.collection(PARENTAL_EVIDENCE_COLLECTION).doc(key));
  const snapshots = await adminDb.getAll(...refs);
  const now = Date.now();
  const resolved = new Map<string, unknown>();
  snapshots.forEach((snapshot, index) => {
    if (!snapshot.exists) return;
    const data = snapshot.data();
    const updatedAt = Number(data?.updatedAt || 0);
    if (data?.schemaVersion !== PARENTAL_EVIDENCE_SCHEMA_VERSION
      || !Number.isFinite(updatedAt)
      || now - updatedAt >= PARENTAL_EVIDENCE_TTL_MS
      || !data?.details
      || typeof data.details !== 'object') return;
    resolved.set(safeKeys[index], data.details);
  });
  return resolved;
}

async function writePersistedParentalEvidence(
  entries: Array<{ key: string; details: unknown }>,
): Promise<void> {
  const safeEntries = entries
    .filter(entry => /^(movie|tv):[1-9]\d{0,12}$/.test(entry.key)
      && entry.details
      && typeof entry.details === 'object')
    .slice(0, 40);
  if (safeEntries.length === 0) return;
  const batch = adminDb.batch();
  const updatedAt = Date.now();
  for (const entry of safeEntries) {
    batch.set(adminDb.collection(PARENTAL_EVIDENCE_COLLECTION).doc(entry.key), {
      schemaVersion: PARENTAL_EVIDENCE_SCHEMA_VERSION,
      updatedAt,
      // #1166 : la politique TTL Firestore supprime la preuve une fois périmée (elle exige un Timestamp).
      expireAt: Timestamp.fromMillis(updatedAt + PARENTAL_EVIDENCE_TTL_MS),
      details: entry.details,
    });
  }
  await batch.commit();
}

function rateLimit(
  namespace: string,
  maxRequests: number,
  windowMs: number,
  subjectResolver?: (req: AuthRequest) => string
) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (rateLimitBuckets.size > 5_000) {
      for (const [bucketKey, bucket] of rateLimitBuckets) {
        if (bucket.resetAt <= now) rateLimitBuckets.delete(bucketKey);
      }
    }
    const subject = subjectResolver?.(req) || req.user?.uid || req.ip || 'unknown';
    const key = `${namespace}:${subject}`;
    const current = rateLimitBuckets.get(key);
    const bucket = !current || current.resetAt <= now
      ? { count: 0, resetAt: now + windowMs }
      : current;
    bucket.count += 1;
    rateLimitBuckets.set(key, bucket);
    if (bucket.count > maxRequests) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return res.status(429).json({ error: 'Trop de requetes, reessaie plus tard.' });
    }
    next();
  };
}

interface UserPushOptions {
  platform?: 'android' | 'web';
  androidHighPriority?: boolean;
  plexAvailabilityBackground?: 'required' | 'legacy';
}

async function sendPushToUserDevices(
  uid: string,
  notification: { title: string; body: string } | null,
  data: Record<string, string> = {},
  options: UserPushOptions = {}
): Promise<{ attempted: number; delivered: number; invalid: number }> {
  const devicesSnapshot = await adminDb.collection(`users/${uid}/devices`).get();
  const selected = selectUserNotificationDevices(uid, devicesSnapshot.docs.map(device => ({
    ownerUid: String(device.get('ownerUid') || uid),
    token: String(device.get('fcmToken') || ''),
    platform: device.get('platform') === 'android' ? 'android' : 'web',
    plexAvailabilityBackgroundV1: device.get('plexAvailabilityBackgroundV1') === true
  }))).filter(candidate => {
    if (options.platform && candidate.platform !== options.platform) return false;
    if (options.plexAvailabilityBackground === 'required') {
      return candidate.platform === 'android' && candidate.plexAvailabilityBackgroundV1 === true;
    }
    if (options.plexAvailabilityBackground === 'legacy') {
      return candidate.platform === 'android' && candidate.plexAvailabilityBackgroundV1 !== true;
    }
    return true;
  });
  const devices = selected.map(candidate => ({
    refs: devicesSnapshot.docs
      .filter(device => String(device.get('fcmToken') || '').trim() === candidate.token.trim())
      .map(device => device.ref),
    token: candidate.token.trim()
  }));
  if (!devices.length) return { attempted: 0, delivered: 0, invalid: 0 };

  const attempted = devices.length;
  let delivered = 0;
  let invalid = 0;
  const messaging = getMessaging();
  for (let index = 0; index < devices.length; index += 500) {
    const chunk = devices.slice(index, index + 500);
    const result = await messaging.sendEachForMulticast({
      tokens: chunk.map(device => device.token),
      ...(notification ? { notification } : {}),
      data: { ...data, ownerUidHash: createHash('sha256').update(uid).digest('hex').slice(0, 16) },
      ...(notification || options.androidHighPriority ? {
        android: {
          ...(options.androidHighPriority ? { priority: 'high' as const } : {}),
          ...(notification ? {
            notification: {
              ...androidPushPresentation(uid, data)
            }
          } : {})
        }
      } : {})
    });
    delivered += result.successCount;
    const invalidRefs = result.responses
      .map((response, responseIndex) => ({ response, refs: chunk[responseIndex].refs }))
      .filter(entry => !entry.response.success && isInvalidFcmTokenError(entry.response.error?.code))
      .flatMap(entry => entry.refs);
    invalid += invalidRefs.length;
    await Promise.all(invalidRefs.flatMap(ref => [
      ref.delete().catch(() => undefined),
      adminDb.doc(`notificationInstallations/${ref.id}`).delete().catch(() => undefined)
    ]));
  }
  return { attempted, delivered, invalid };
}

function isPrivateOrReservedAddress(address: string): boolean {
  const cleanAddress = address.toLowerCase().split('%')[0];

  if (net.isIPv4(cleanAddress)) {
    const [a, b, c] = cleanAddress.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }

  if (net.isIPv6(cleanAddress)) {
    if (cleanAddress.startsWith('::ffff:')) {
      return isPrivateOrReservedAddress(cleanAddress.slice('::ffff:'.length));
    }
    return (
      cleanAddress === '::' ||
      cleanAddress === '::1' ||
      cleanAddress.startsWith('fc') ||
      cleanAddress.startsWith('fd') ||
      /^fe[89ab]/.test(cleanAddress) ||
      cleanAddress.startsWith('ff') ||
      cleanAddress.startsWith('2001:db8:')
    );
  }

  return true;
}

interface ValidatedOutboundTarget {
  url: URL;
  address: string;
}

async function validateOutboundUrl(rawUrl: unknown): Promise<ValidatedOutboundTarget> {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) {
    throw new Error('URL cible invalide');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error('URL cible invalide');
  }

  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error('Seuls les protocoles HTTP et HTTPS sont autorises');
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('Les identifiants dans l URL sont interdits');
  }

  const hostname = parsedUrl.hostname.toLowerCase().replace(/\.$/, '');
  const forbiddenHostname =
    hostname === 'localhost' ||
    hostname === 'metadata.google.internal' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.lan');

  if (forbiddenHostname) {
    throw new Error('Hote local ou interne interdit depuis le serveur');
  }

  const addresses = net.isIP(hostname)
    ? [{ address: hostname }]
    : await dns.lookup(hostname, { all: true, verbatim: true });

  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateOrReservedAddress(address))) {
    throw new Error('Adresse IP privee ou reservee interdite depuis le serveur');
  }

  return { url: parsedUrl, address: addresses[0].address };
}

const BLOCKED_PROXY_HEADERS = new Set([
  'connection',
  'content-length',
  'forwarded',
  'host',
  'metadata-flavor',
  'proxy-authorization',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip'
]);

function sanitizeProxyHeaders(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};

  const safeHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const normalizedKey = key.toLowerCase();
    if (
      BLOCKED_PROXY_HEADERS.has(normalizedKey) ||
      normalizedKey.startsWith('x-goog-') ||
      typeof value !== 'string' ||
      value.length > 8192
    ) {
      continue;
    }
    safeHeaders[key] = value;
  }
  return safeHeaders;
}

async function secureServerFetch(rawUrl: string, init: RequestInit = {}): Promise<globalThis.Response> {
  const target = await validateOutboundUrl(rawUrl);
  const url = target.url;
  const requestHeaders = Object.fromEntries(new Headers(init.headers).entries());
  requestHeaders.host = url.host;
  const method = String(init.method || 'GET').toUpperCase();
  const transport = url.protocol === 'https:' ? https : http;

  return new Promise<globalThis.Response>((resolve, reject) => {
    const request = transport.request({
      protocol: url.protocol,
      hostname: target.address,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method,
      headers: requestHeaders,
      ...(url.protocol === 'https:' ? { servername: url.hostname } : {})
    }, upstream => {
      const chunks: Buffer[] = [];
      let receivedBytes = 0;
      upstream.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > 10 * 1024 * 1024) {
          request.destroy(new Error('Reponse du service trop volumineuse'));
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      upstream.on('end', () => {
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(upstream.headers)) {
          if (Array.isArray(value)) value.forEach(entry => responseHeaders.append(key, entry));
          else if (value != null) responseHeaders.set(key, String(value));
        }
        const responseBody = chunks.length ? Buffer.concat(chunks) : null;
        resolve(new Response(responseBody, {
          status: upstream.statusCode || 502,
          statusText: upstream.statusMessage,
          headers: responseHeaders
        }));
      });
    });

    request.on('error', reject);
    const signal = init.signal;
    const abort = () => request.destroy(new DOMException('The operation was aborted', 'AbortError'));
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });

    if (init.body != null) {
      if (typeof init.body === 'string' || init.body instanceof Uint8Array) request.write(init.body);
      else {
        request.destroy(new Error('Corps de requete proxy non pris en charge'));
        return;
      }
    }
    request.end();
  });
}

function startCronJobs() {
  // CRON disabled in preview environment due to missing Service Account credentials
  return;
  // Exécution tous les jours à 9h05 (Heure du serveur)
  cron.schedule("5 9 * * *", async () => {
    const db = adminDb;
    const messaging = getMessaging();

    // Obtenir la date du jour au format YYYY-MM-DD
    const todayStr = new Date().toISOString().split("T")[0];

    try {
      // Utilisation d'un collectionGroup pour chercher dans toutes les sous-collections 'reminders' de tous les utilisateurs
      const remindersSnap = await db.collectionGroup("reminders")
        .where("air_date", "==", todayStr)
        .get();

      if (remindersSnap.empty) return;

      const batch = db.batch();

      for (const doc of remindersSnap.docs) {
        const data = doc.data();
        const uid = doc.ref.parent.parent?.id;
        if (!uid) continue;

        try {
          const delivery = await sendPushToUserDevices(uid, {
            title: `Nouvel épisode disponible ! 🍿`,
            body: `L'épisode ${data.episodeString || ""} de ${data.showTitle || "votre série"} est sorti aujourd'hui.`,
          }, { type: 'EPISODE_REMINDER' });
          console.log(`[CRON] Notification envoyée pour ${data.showTitle} (${delivery.delivered} appareil(s))`);
          // On supprime le rappel une fois envoyé pour éviter les doublons
          batch.delete(doc.ref);
        } catch (err: unknown) {
          emitOperationalEvent({ code: 'NOTIFICATION_CLIENT_FAILED', domain: 'notifications', level: 'warn', context: { errorCode: operationalErrorCode(err, 'REMINDER_SEND_FAILED') } });
        }
      }

      await batch.commit();
    } catch (error) {
      emitOperationalEvent({ code: 'NOTIFICATION_CLIENT_FAILED', domain: 'notifications', level: 'error', context: { errorCode: operationalErrorCode(error, 'REMINDER_CRON_FAILED') } });
    }
  });
}

const PLEX_SERVERS_CACHE_TTL_MS = 5 * 60 * 1000;
const PLEX_SERVERS_CACHE_MAX_ENTRIES = 100;

// Le jeton Plex brut ne doit jamais devenir une clé persistante en mémoire.
// L'UID SeenIt cloisonne deux comptes qui utiliseraient volontairement le même Plex.
const plexServersCache = new Map<string, { servers: Record<string, unknown>[]; timestamp: number }>();

function getPlexServersCacheKey(token: string, userScope: string): string {
  const tokenDigest = createHash('sha256').update(token).digest('hex');
  return `${userScope}:${tokenDigest}`;
}

function prunePlexServersCache(now = Date.now()): void {
  for (const [key, entry] of plexServersCache) {
    if (now - entry.timestamp >= PLEX_SERVERS_CACHE_TTL_MS) {
      plexServersCache.delete(key);
    }
  }

  if (plexServersCache.size <= PLEX_SERVERS_CACHE_MAX_ENTRIES) return;
  const oldestKeys = [...plexServersCache.entries()]
    .sort(([, left], [, right]) => left.timestamp - right.timestamp)
    .slice(0, plexServersCache.size - PLEX_SERVERS_CACHE_MAX_ENTRIES)
    .map(([key]) => key);
  for (const key of oldestKeys) plexServersCache.delete(key);
}

async function getPlexServers(
  token: string,
  clientId: string,
  timeoutMs: number = 7000,
  userScope = 'anonymous',
  cancel?: AbortSignal
): Promise<PlexRawItem[]> {
  const now = Date.now();
  prunePlexServersCache(now);
  const cacheKey = getPlexServersCacheKey(token, userScope);
  const cached = plexServersCache.get(cacheKey);
  if (cached && (now - cached.timestamp) < PLEX_SERVERS_CACHE_TTL_MS) {
    return cached.servers;
  }

  let servers: PlexRawItem[] = [];
  try {
    const resourcesRes = await fetch('https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1', {
      headers: {
        'X-Plex-Token': token,
        'Accept': 'application/json',
        'X-Plex-Client-Identifier': clientId
      },
      // Revue Codex #1160 : la liste des serveurs s'arrête aussi avec la collecte (déconnexion de l'app ou arrêt demandé).
      signal: cancel ? AbortSignal.any([AbortSignal.timeout(timeoutMs), cancel]) : AbortSignal.timeout(timeoutMs)
    });

    if (resourcesRes.ok) {
      const resources = await resourcesRes.json();
      if (Array.isArray(resources)) {
        servers = resources.filter((r: { provides?: string }) => r.provides && r.provides.includes('server'));
        plexServersCache.set(cacheKey, { servers, timestamp: Date.now() });
        prunePlexServersCache();
      } else {
        throw new Error('Réponse Plex resources invalide');
      }
    } else {
      throw new Error(`Plex resources HTTP ${resourcesRes.status}`);
    }
  } catch (err) {
    // If timeout or network glitch, return previously cached if available
    if (cached && cached.servers.length > 0) {
      return cached.servers;
    }
    throw err;
  }

  return servers;
}

async function startServer() {
  if (process.env.NODE_ENV === 'production') assertMediaProviderSecrets();
  const app = express();
  installAsyncRouteForwarding(app);
  const PORT = 3000;

  // CORS Middleware for native mobile app requests (APK) and web.
  // Keep this shared with the runtime TNR so cross-origin preview/APK headers cannot drift.
  app.use(seenItCorsMiddleware);
  app.use(createSeenItSecurityHeadersMiddleware(
    process.env.NODE_ENV === 'production' ? 'production' : 'development'
  ));

  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));
  // SEENIT-COST-001 : Cloud Run ne compresse pas ; chaque octet servi vers l'Europe est facturé.
  app.use('/api', createJsonGzipMiddleware());
  registerMediaProviderRoutes(app, {
    authenticate: requireAuth,
    parentalEvidence: {
      read: readPersistedParentalEvidence,
      write: writePersistedParentalEvidence,
    },
  });
  // #1211 : scoops presse (flux RSS publics, cache mémoire, aucune donnée utilisateur envoyée).
  registerNewsScoopRoutes(app, { authenticate: requireAuth });

  const handleResolveSlug = async (req: express.Request, res: express.Response) => {
    try {
      const queryParams = req.query || {};
      const bodyParams = req.body || {};
      const params = { ...queryParams, ...bodyParams };

      const {
        tmdbId,
        imdbId,
        tvdbId,
        type,
        clientId
      } = params;

      const normalizedTmdbId =
        tmdbId && /^\d+$/.test(String(tmdbId))
          ? Number(tmdbId)
          : null;

      const normalizedImdbId =
        imdbId && /^tt\d+$/i.test(String(imdbId))
          ? String(imdbId).toLowerCase()
          : null;

      const normalizedTvdbId =
        tvdbId && /^\d+$/.test(String(tvdbId))
          ? Number(tvdbId)
          : null;

      const hasExternalId =
        !!normalizedTmdbId ||
        !!normalizedImdbId ||
        !!normalizedTvdbId;

      const targetType =
        type === 'show' ||
        type === 'series' ||
        type === 'tv'
          ? 'show'
          : 'movie';

      const plexType = targetType === 'show' ? 2 : 1;

      const plexAgent =
        targetType === 'show'
          ? 'tv.plex.agents.series'
          : 'tv.plex.agents.movie';

      const plexClientId =
        typeof clientId === 'string' && clientId.trim()
          ? clientId
          : (typeof req.headers['x-plex-client-identifier'] === 'string' ? req.headers['x-plex-client-identifier'] : 'seenit-app-server');

      const resolvedToken =
        (typeof req.headers['x-plex-token'] === 'string' && req.headers['x-plex-token']) ||
        '';

      console.log(
        `[Plex Resolve Backend] ` +
        `tmdbId=${normalizedTmdbId ?? 'ABSENT'}, ` +
        `imdbId=${normalizedImdbId ?? 'ABSENT'}, ` +
        `tvdbId=${normalizedTvdbId ?? 'ABSENT'}, ` +
        `hasExternalId=${hasExternalId}, ` +
        `type=${targetType}, ` +
        `token=${resolvedToken ? 'PRÉSENT' : 'ABSENT'}`
      );

      if (!hasExternalId) {
        console.warn(
          '[Plex Resolve Backend] Aucun identifiant externe vérifiable fourni.'
        );

        return res.status(400).json({
          success: false,
          slug: null,
          error: 'Identifiant TMDB, IMDb ou TVDB requis'
        });
      }

      if (!resolvedToken) {
        return res.status(400).json({ success: false, slug: null, error: 'Jeton Plex manquant' });
      }

      const headers: Record<string, string> = {
        'X-Plex-Product': 'SeenIt',
        'X-Plex-Version': '1.4.400',
        'X-Plex-Client-Identifier': plexClientId,
        'Accept': 'application/json'
      };

      if (resolvedToken) {
        headers['X-Plex-Token'] = resolvedToken;
      }

      /**
       * Extrait les résultats Plex quel que soit le format retourné.
       */
      type PlexSearchPayload = {
        MediaContainer?: { SearchResult?: unknown; Metadata?: unknown; Hub?: Array<{ Metadata?: unknown[] }> };
        SearchResult?: unknown;
        Metadata?: unknown;
      };
      type PlexSearchItem = Record<string, unknown> & { slug?: string };
      const extractResults = (data: PlexSearchPayload | null | undefined): PlexSearchItem[] => {
        const results =
          data?.MediaContainer?.SearchResult ||
          data?.MediaContainer?.Metadata ||
          data?.MediaContainer?.Hub?.flatMap((h: { Metadata?: unknown[] }) => h.Metadata || []) ||
          data?.SearchResult ||
          data?.Metadata;

        return Array.isArray(results) ? results as PlexSearchItem[] : [];
      };

      /**
       * Extrait les GUID externes d'un résultat Plex.
       */
      const extractGuids = (item: { Guid?: unknown; guids?: unknown; guid?: string; grandparentGuid?: string; parentGuid?: string } | null | undefined) => {
        const tmdbIds = new Set<number>();
        const imdbIds = new Set<string>();
        const tvdbIds = new Set<number>();

        const addGuid = (raw?: string) => {
          if (typeof raw !== 'string') return;

          const tmdbMatch =
            raw.match(/^tmdb:\/\/(\d+)(?:[?#][^\s]*)?$/i) ||
            raw.match(/^themoviedb:\/\/(\d+)(?:[?#][^\s]*)?$/i) ||
            raw.match(/^com\.plexapp\.agents\.themoviedb:\/\/(\d+)(?:[?#][^\s]*)?$/i);

          if (tmdbMatch) {
            tmdbIds.add(Number(tmdbMatch[1]));
          }

          const imdbMatch =
            raw.match(/^imdb:\/\/(tt\d+)(?:[?#][^\s]*)?$/i) ||
            raw.match(/^com\.plexapp\.agents\.imdb:\/\/(tt\d+)(?:[?#][^\s]*)?$/i);

          if (imdbMatch) {
            imdbIds.add(imdbMatch[1].toLowerCase());
          }

          const tvdbMatch =
            raw.match(/^tvdb:\/\/(\d+)(?:[?#][^\s]*)?$/i) ||
            raw.match(/^thetvdb:\/\/(\d+)(?:[?#][^\s]*)?$/i) ||
            raw.match(/^com\.plexapp\.agents\.thetvdb:\/\/(\d+)(?:[?#][^\s]*)?$/i);

          if (tvdbMatch) {
            tvdbIds.add(Number(tvdbMatch[1]));
          }
        };

        for (const guidList of [item?.Guid, item?.guids]) {
          if (!Array.isArray(guidList)) continue;
          for (const guid of guidList) {
            addGuid(typeof guid === 'string' ? guid : guid?.id);
          }
        }

        addGuid(item?.guid);
        addGuid(item?.grandparentGuid);
        addGuid(item?.parentGuid);

        return {
          tmdbIds,
          imdbIds,
          tvdbIds
        };
      };

      /**
       * Vérifie avec rigueur qu'un item Plex correspond au média recherché
       */
      const isItemStrictMatch = (item: (PlexSearchItem & { guid?: string }) | null | undefined): boolean => {
        if (!item) return false;

        const itemType = String(item.type || '').toLowerCase();
        if (targetType === 'movie' && itemType && itemType !== 'movie') {
          return false;
        }
        if (
          targetType === 'show' &&
          itemType &&
          itemType !== 'show' &&
          itemType !== 'series'
        ) {
          return false;
        }

        const guids = extractGuids(item);

        // 1. Match par TMDB ID
        if (normalizedTmdbId && guids.tmdbIds.has(normalizedTmdbId)) {
          return true;
        }

        // 2. Match par IMDb ID
        if (normalizedImdbId && guids.imdbIds.has(normalizedImdbId)) {
          return true;
        }

        // 3. Match par TVDB ID
        if (normalizedTvdbId && guids.tvdbIds.has(normalizedTvdbId)) {
          return true;
        }

        return false;
      };

      const formatResponseItem = (item: PlexSearchItem & { guid?: string | null; title?: string | null; year?: number | string | null }, sourceDesc: string) => {
        const guids = extractGuids(item);
        return {
          slug: item.slug,
          plexGuid: item.guid || null,
          guid: item.guid || null,
          type: targetType,
          title: item.title || null,
          year: item.year || null,
          tmdbId:
            guids.tmdbIds.size > 0
              ? [...guids.tmdbIds][0]
              : normalizedTmdbId,
          imdbId:
            guids.imdbIds.size > 0
              ? [...guids.imdbIds][0]
              : normalizedImdbId,
          tvdbId:
            guids.tvdbIds.size > 0
              ? [...guids.tvdbIds][0]
              : normalizedTvdbId,
          resolvedFrom: sourceDesc
        };
      };

      // --- ÉTAPE 1 : METADATA PROVIDER MATCHES (GUID exact - Implémentation officielle Plex) ---
      const queryMatchesEndpoint = async (guid: string): Promise<PlexSearchItem | null> => {
        const matchesUrl = `https://metadata.provider.plex.tv/library/metadata/matches?guid=${encodeURIComponent(guid)}&type=${plexType}`;


        try {
          const response = await fetch(matchesUrl, {
            headers,
            signal: AbortSignal.timeout(6000)
          });

          if (!response.ok) return null;

          const data = await response.json();
          const results = extractResults(data);

          if (results.length === 0) {
            console.log(`[Plex Resolve Backend] [Étape 1] Aucun résultat pour ${guid}`);
            return null;
          }

          const match = results.find(item => isItemStrictMatch(item) && item.slug);
          if (match && match.slug) {
            return formatResponseItem(match, guid.replace('://', ':'));
          }
          return null;
        } catch (caught: unknown) {
          const error = caught as { message?: unknown } | null;
          console.warn(`[Plex Resolve Backend] [Étape 1] Erreur ${guid}:`, error?.message || error);
          return null;
        }
      };

      // 1.A : TMDB ID
      if (normalizedTmdbId) {
        const resMatches = await queryMatchesEndpoint(`tmdb://${normalizedTmdbId}`);
        if (resMatches) {
          console.log(`[Plex Resolve Backend] ✅ [Étape 1] TMDB matches → ${resMatches.slug}`);
          return res.json({ success: true, ...resMatches });
        }
      }

      // 1.B : IMDb ID
      if (normalizedImdbId) {
        const resMatches = await queryMatchesEndpoint(`imdb://${normalizedImdbId}`);
        if (resMatches) {
          console.log(`[Plex Resolve Backend] ✅ [Étape 1] IMDb matches → ${resMatches.slug}`);
          return res.json({ success: true, ...resMatches });
        }
      }

      // 1.C : TVDB ID
      if (normalizedTvdbId) {
        const resMatches = await queryMatchesEndpoint(`tvdb://${normalizedTvdbId}`);
        if (resMatches) {
          console.log(`[Plex Resolve Backend] ✅ [Étape 1] TVDB matches → ${resMatches.slug}`);
          return res.json({ success: true, ...resMatches });
        }
      }

      console.warn(
        '[Plex Resolve Backend] ❌ Aucun match Plex exact trouvé pour les identifiants fournis.'
      );

      return res.json({
        success: false,
        slug: null,
        type: targetType,
        tmdbId: normalizedTmdbId,
        imdbId: normalizedImdbId
      });

    } catch (error: unknown) {
      console.error(
        '[Plex Resolve Backend] Erreur critique:',
        error
      );

      return res.status(500).json({
        success: false,
        slug: null,
        error: 'Erreur interne'
      });
    } finally {
      console.log(
        '[Plex Resolve Backend] --- FIN DE LA RÉSOLUTION DU SLUG PLEX ---'
      );
    }
  };

  app.get('/api/plex/resolve-slug', requireAuth, handleResolveSlug);
  app.post('/api/plex/resolve-slug', requireAuth, handleResolveSlug);

  app.post('/api/plex/availability', requireAuth, async (req, res) => {
    try {
      const { clientId, tmdbId, mediaType = 'movie' } = req.body || {};
      const token = typeof req.headers['x-plex-token'] === 'string' ? req.headers['x-plex-token'] : '';
      if (!token || !tmdbId) {
        return res.json({ available: false });
      }

      const plexClientIdentifier = clientId || 'tv-time-ai-studio';
      const seenItUserId = (req as AuthRequest).user?.uid || 'anonymous';
      const servers = await getPlexServers(token, plexClientIdentifier, 5000, seenItUserId);

      if (servers.length === 0) {
        return res.json({ available: false });
      }

      const extractTmdbId = (item: Parameters<typeof extractPlexExternalIds>[0]): number | null =>
        extractPlexExternalIds(item).tmdbId;

      const isMatch = (item: Parameters<typeof extractPlexExternalIds>[0]): boolean => {
        if (!item) return false;

        const itType = (item.type || '').toLowerCase();
        if (itType === 'episode' || itType === 'season' || itType === 'track') return false;
        if (mediaType === 'movie' && itType && itType !== 'movie') return false;
        if (mediaType === 'tv' && itType && itType !== 'show' && itType !== 'series') return false;

        const itTmdbId = extractTmdbId(item);
        if (tmdbId && itTmdbId && Number(itTmdbId) === Number(tmdbId)) {
          return true;
        }

        return false;
      };

      const extractItems = (data: any): any[] => {
        if (!data) return [];
        let items: any[] = [];
        if (data.MediaContainer?.Hub) {
          for (const hub of data.MediaContainer.Hub) {
            if (Array.isArray(hub.Metadata)) {
              items.push(...hub.Metadata);
            }
          }
        } else if (Array.isArray(data.MediaContainer?.Metadata)) {
          items = data.MediaContainer.Metadata;
        } else if (Array.isArray(data.Metadata)) {
          items = data.Metadata;
        }
        return items;
      };

      // Search all servers in parallel with fast direct GUID lookup only
      const serverSearchPromises = servers.map(async (rawServer: PlexRawItem) => {
        const server = rawServer as PlexServerResource;
        const serverName = server.name || 'Serveur Plex';
        const serverAccessToken = server.accessToken || token;
        const rawConnections = server.connections || [];

        type ConnectionOrder = { local?: boolean; relay?: boolean; uri?: string };
        const sortedConnections = [...rawConnections].sort((a: ConnectionOrder, b: ConnectionOrder) => {
          const aIsRemoteHttps = !a.local && (a.uri || '').startsWith('https://');
          const bIsRemoteHttps = !b.local && (b.uri || '').startsWith('https://');
          if (aIsRemoteHttps && !bIsRemoteHttps) return -1;
          if (!aIsRemoteHttps && bIsRemoteHttps) return 1;

          if (a.relay && !b.relay) return -1;
          if (!a.relay && b.relay) return 1;

          if (!a.local && b.local) return -1;
          if (a.local && !b.local) return 1;

          return 0;
        });

        const hasRemoteOrRelay = sortedConnections.some((c: { local?: boolean; relay?: boolean }) => !c.local || c.relay);
        const candidateConnections = hasRemoteOrRelay
          ? sortedConnections.filter((c: { local?: boolean; relay?: boolean }) => !c.local || c.relay)
          : sortedConnections;

        // Execute queries for a single connection (STRICT TMDB GUID MATCHING ONLY)
        const queryConnection = async (uri: string): Promise<any | null> => {
          const endpointsToTry = [
            `${uri}/library/all?guid=${encodeURIComponent(`tmdb://${tmdbId}`)}&includeGuids=1`,
            `${uri}/hubs/search?query=${encodeURIComponent(`tmdb://${tmdbId}`)}&limit=5&includeGuids=1`,
            `${uri}/library/all?guid=${encodeURIComponent(`com.plexapp.agents.themoviedb://${tmdbId}`)}&includeGuids=1`
          ];

          for (const ep of endpointsToTry) {
            try {
              const searchRes = await fetch(ep, {
                headers: { 'Accept': 'application/json', 'X-Plex-Token': serverAccessToken },
                signal: AbortSignal.timeout(1200)
              });
              if (searchRes.ok) {
                const searchData = await searchRes.json();
                const items = extractItems(searchData);
                for (const it of items) {
                  if (isMatch(it)) {
                    const itemTitle = it.title || null;
                    const itemYear = it.year || null;
                    const directPlexUrl = (server.clientIdentifier && it.ratingKey)
                      ? `https://app.plex.tv/desktop/#!/server/${server.clientIdentifier}/details?key=${encodeURIComponent(`/library/metadata/${it.ratingKey}`)}`
                      : 'https://app.plex.tv/desktop';

                    console.log(`[Plex Availability] STRICT TMDB GUID MATCH: tmdb://${tmdbId} ("${itemTitle}") on server "${serverName}"`);
                    return {
                      available: true,
                      serverName,
                      serverId: server.clientIdentifier,
                      title: itemTitle,
                      originalTitle: it.originalTitle || null,
                      year: itemYear,
                      ratingKey: it.ratingKey,
                      plexUrl: directPlexUrl
                    };
                  }
                }
              }
            } catch (e) {
              // Ignore timeout
            }
          }

          return null;
        };

        // Run connections in parallel for this server
        const connPromises = candidateConnections.slice(0, 3).map(c => c.uri ? queryConnection(c.uri) : Promise.resolve(null));
        const connResults = await Promise.all(connPromises);
        return connResults.find(r => r && r.available) || null;
      });

      const results = await Promise.all(serverSearchPromises);
      const found = results.find(r => r && r.available);

      if (found) {
        return res.json(found);
      }

      return res.json({ available: false });
    } catch (err: unknown) {
      console.error('[Plex Availability] Error:', err);
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur interne' });
    }
  });

  // #1158 : collectes Plex en cours par compte et `syncId`, pour que l'APK (requête native non annulable) puisse les arrêter.
  const activePlexCollects = new Map<string, AbortController>();
  // Revue Codex #1160 : un arrêt reçu avant l'enregistrement de la collecte est gardé 2 min (borné) et l'arrête dès son départ.
  const earlyPlexCancels = new Map<string, number>();
  const PLEX_EARLY_CANCEL_TTL_MS = 120_000;
  const PLEX_EARLY_CANCEL_MAX = 500;
  app.post('/api/plex/history/cancel', requireAuth, (req, res) => {
    const uid = (req as AuthRequest).user?.uid;
    const syncId = typeof req.body?.syncId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(req.body.syncId) ? req.body.syncId : '';
    if (!uid || !syncId) return res.json({ cancelled: false });
    const key = `${uid}:${syncId}`;
    const collect = activePlexCollects.get(key);
    if (collect) {
      collect.abort();
      return res.json({ cancelled: true });
    }
    const now = Date.now();
    for (const [pending, at] of earlyPlexCancels) if (now - at > PLEX_EARLY_CANCEL_TTL_MS || earlyPlexCancels.size >= PLEX_EARLY_CANCEL_MAX) earlyPlexCancels.delete(pending);
    earlyPlexCancels.set(key, now);
    return res.json({ cancelled: false, pending: true });
  });

  app.post(['/api/plex/history', '/api/plex-sync'], requireAuth, async (req, res) => {
    try {
      const { clientId, delta = false, since } = req.body || {};
      const token = typeof req.headers['x-plex-token'] === 'string' ? req.headers['x-plex-token'] : '';

      if (!token) {
        return res.status(400).json({ error: 'Jeton Plex (token) manquant. Veuillez reconnecter votre compte Plex.' });
      }

      const plexClientIdentifier = clientId || 'tv-time-ai-studio';
      const syncCursor = Date.now();
      // SEENIT-PLEX-012 : une seule collecte, arrêtée si l'app se déconnecte et bornée sous le délai Cloud Run.
      const requestAbort = new AbortController();
      // #1162 : lu par le garde de réponse Plex, qui ne lance plus l'enrichissement d'une collecte arrêtée.
      res.locals.plexCollectSignal = requestAbort.signal;
      res.on('close', () => { if (!res.writableFinished) requestAbort.abort(); });
      const collectDeadline = AbortSignal.timeout(delta ? PLEX_DELTA_COLLECT_DEADLINE_MS : PLEX_FULL_COLLECT_DEADLINE_MS);
      const routeSignal = (timeoutMs: number) => AbortSignal.any([AbortSignal.timeout(timeoutMs), requestAbort.signal, collectDeadline]);
      const progressUid = (req as AuthRequest).user?.uid;
      const requestedSyncId = typeof req.body?.syncId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(req.body.syncId) ? req.body.syncId : null;
      const syncProgress = createPlexSyncProgressReporter({ syncId: progressUid ? requestedSyncId : null, mode: delta ? 'delta' : 'full', write: progressDoc => adminDb.doc(`users/${progressUid}/settings/plexSyncProgress`).set(progressDoc) });
      res.once('close', () => syncProgress.finish());
      const collectKey = progressUid && requestedSyncId ? `${progressUid}:${requestedSyncId}` : null;
      if (collectKey) {
        const earlyCancelAt = earlyPlexCancels.get(collectKey);
        earlyPlexCancels.delete(collectKey);
        if (earlyCancelAt !== undefined && Date.now() - earlyCancelAt <= PLEX_EARLY_CANCEL_TTL_MS) requestAbort.abort();
        activePlexCollects.set(collectKey, requestAbort);
        res.once('close', () => { if (activePlexCollects.get(collectKey) === requestAbort) activePlexCollects.delete(collectKey); });
      }
      // #1220 : l'état vu des bibliothèques ne dépend pas de la collecte ; en rapide, il est lu en même temps qu'elle.
      const startDeltaSnapshot: unknown = res.locals.startPlexDeltaSnapshot;
      if (delta === true && typeof startDeltaSnapshot === 'function') startDeltaSnapshot();
      console.log(`[Plex Sync] Starting sync for user (${delta ? 'DELTA MODE' : 'FULL SCAN'})...`);

      const allRawItems: PlexSyncEntry[] = [];
      const visitedSources: string[] = [];

      // Helper function to extract items array from various Plex response formats
      const extractItems = (data: any): any[] => {
        if (!data) return [];
        if (Array.isArray(data)) return data;
        if (Array.isArray(data.activities)) return data.activities;
        if (data.MediaContainer && Array.isArray(data.MediaContainer.Metadata)) return data.MediaContainer.Metadata;
        if (data.mediaContainer && Array.isArray(data.mediaContainer.metadata)) return data.mediaContainer.metadata;
        if (Array.isArray(data.Metadata)) return data.Metadata;
        if (Array.isArray(data.metadata)) return data.metadata;
        if (Array.isArray(data.items)) return data.items;
        return [];
      };

      const fetchPlexPages = async (
        endpoint: string,
        headers: Record<string, string>,
        timeoutMs: number,
        maxPages: number,
        stopAtTimestamp?: number,
        validatePage?: (payload: unknown) => boolean,
        pageOptions: { pageSize?: number; onPage?: (count: number, totalSize?: number) => void; limit?: <T>(task: () => Promise<T>) => Promise<T> } = {}
      ): Promise<any[]> => {
        const pageSize = pageOptions.pageSize || 100;
        const collected: unknown[] = [];
        let previousFingerprint = '';

        const readPage = async (page: number) => {
          const pageUrl = new URL(endpoint);
          pageUrl.searchParams.set('X-Plex-Container-Start', String(page * pageSize));
          pageUrl.searchParams.set('X-Plex-Container-Size', String(pageSize));
          pageUrl.searchParams.set('includeGuids', '1');

          // Le délai d'un appel ne court qu'une fois son tour venu dans la file du serveur.
          const request = async () => {
            const response = await fetch(pageUrl, { headers, signal: routeSignal(timeoutMs) });
            if (!response.ok) {
              throw new Error(`Pagination Plex incomplète (${pageUrl.pathname}, HTTP ${response.status}, page ${page + 1})`);
            }
            return response.json();
          };
          const data = await (pageOptions.limit ? pageOptions.limit(request) : request());
          if (validatePage && !validatePage(data)) {
            throw new Error(`Réponse Plex non reconnue (${pageUrl.pathname}, page ${page + 1})`);
          }
          const items = extractItems(data);
          const pageContainer = data?.MediaContainer || {};
          const pageTotal = Number(pageContainer.totalSize ?? pageContainer.total_size);
          if (items.length > 0) pageOptions.onPage?.(items.length, page === 0 && Number.isFinite(pageTotal) ? pageTotal : undefined);
          return { items, totalSize: Number.isFinite(pageTotal) ? pageTotal : undefined };
        };
        const collectPage = (items: Array<{ ratingKey?: unknown; key?: unknown; guid?: unknown }>, page: number): void => {
          const fingerprint = items
            .slice(0, 5)
            .map(item => item.ratingKey || item.key || item.guid || '')
            .filter(Boolean)
            .join('|');
          if (page > 0 && fingerprint && fingerprint === previousFingerprint) {
            throw new Error(`Pagination Plex répétée (${new URL(endpoint).pathname}, page ${page + 1})`);
          }
          previousFingerprint = fingerprint;
          collected.push(...items);
        };

        for (let page = 0; page < maxPages; page++) {
          const { items, totalSize } = await readPage(page);
          if (items.length === 0) break;
          collectPage(items, page);

          // #1220 : une bibliothèque au total connu lit ses pages suivantes en parallèle, rendues dans l'ordre.
          if (page === 0 && pageOptions.limit && totalSize !== undefined && totalSize <= maxPages * pageSize) {
            const rest = await readRemainingPlexPages({ first: { items, totalSize }, pageSize, concurrency: PLEX_SERVER_MAX_REQUESTS, readPage });
            if (rest) {
              rest.forEach((pageItems, index) => collectPage(pageItems, index + 1));
              break;
            }
          }

          if (stopAtTimestamp) {
            const reachedCursor = items.some((item: Partial<Record<'lastViewedAt' | 'viewedAt' | 'date' | 'createdAt' | 'updatedAt', unknown>>) => {
              const rawTimestamp = item.lastViewedAt || item.viewedAt || item.date || item.createdAt || item.updatedAt;
              if (!rawTimestamp) return false;
              const timestamp = Number(rawTimestamp) < 10000000000
                ? Number(rawTimestamp) * 1000
                : Number(rawTimestamp);
              return Number.isFinite(timestamp) && timestamp <= stopAtTimestamp;
            });
            if (reachedCursor) break;
          }

          const nextStart = (page + 1) * pageSize;
          if (items.length < pageSize || (totalSize !== undefined && nextStart >= totalSize)) break;

          if (page === maxPages - 1) {
            throw new Error(`Pagination Plex plafonnée (${new URL(endpoint).pathname}, ${maxPages * pageSize} éléments)`);
          }
        }

        return collected;
      };

      const sourceStats = {
        cloudItems: 0,
        plexAccountHistoryItems: 0,
        plexAccountHistoryMode: 'none',
        plexAccountHistoryDated: 0,
        plexAccountHistoryDateError: '',
        plexAccountHistoryRetained: 0,
        plexAccountHistoryDatingOnly: 0,
        plexAccountActivityItems: 0,
        plexAccountActivityDropped: 0,
        pmsHistoryIdentifiedByAccountEvent: 0,
        pmsHistoryWithoutIdentity: 0,
        plexAccountCurrentStateResolved: 0,
        plexAccountCurrentWatched: 0,
        plexAccountCurrentUnwatched: 0,
        plexAccountCurrentStateUnknown: 0,
        pmsHistoryItems: 0,
        libraryWatchedItems: 0,
        libraryInventoryItems: 0,
        libraryInventoryScanSucceeded: false,
        libraryInventoryScanComplete: false,
        historyCollectionComplete: false
      };
      const libraryAvailabilityItems: Array<{ raw: PlexRawItem; serverName: string; serverId: string }> = [];
      const currentLibraryGuids = new Set<string>();
      // Retour v1.4.305 : identité exacte (GUID, identifiants externes, S/E) de chaque film ou épisode lu dans une
      // bibliothèque. Une entrée du seul fil Activité la reprend par GUID exact au lieu d'un appel provider par entrée.
      const libraryIdentityByGuid = new Map<string, PlexRawItem>();
      const incompleteSources = new Set<string>();

      const getPlexAccountUuid = async (): Promise<string | null> => {
        try {
          const response = await fetch('https://plex.tv/api/v2/user', {
            headers: {
              'Accept': 'application/json',
              'X-Plex-Token': token,
              'X-Plex-Client-Identifier': plexClientIdentifier,
              'X-Plex-Product': 'SeenIt'
            },
            signal: routeSignal(7000)
          });
          if (!response.ok) return null;
          const userData = await response.json();
          return typeof userData?.uuid === 'string' && userData.uuid.trim()
            ? userData.uuid.trim()
            : null;
        } catch (error: unknown) {
          if (!(error instanceof Error)) return null;
          console.log(`[Plex Sync] Plex account UUID unavailable: ${error?.message || error}`);
          return null;
        }
      };

      // SEENIT-PLEX-005 (retour v1.4.304) : le fil « Activité » du compte (« Vous avez regardé … ») porte la date de chaque
      // visionnage depuis l'origine du compte, alors que `watchHistory` n'en renvoie qu'une partie récente. Il est lu en
      // entier à chaque full ; les dates déjà lues restent utilisables si une page suivante échoue (revue Codex #963).
      const fetchPlexActivityFeedDates = async (): Promise<{ dates: Map<string, PlexActivityDate>; events: PlexActivityEvent[]; error?: string }> => {
        const dates = new Map<string, PlexActivityDate>();
        const events: PlexActivityEvent[] = [];
        try {
          let after: string | null = null;
          for (let page = 0; page < PLEX_ACTIVITY_FEED_MAX_PAGES; page++) {
            const response = await fetch('https://community.plex.tv/api', {
              method: 'POST',
              headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-Plex-Token': token, 'X-Plex-Client-Identifier': plexClientIdentifier, 'X-Plex-Product': 'SeenIt' },
              body: JSON.stringify({ query: PLEX_ACTIVITY_FEED_QUERY, operationName: 'GetActivityFeed', variables: { first: 100, ...(after ? { after } : {}) } }),
              signal: routeSignal(10000)
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json() as { errors?: Array<{ message?: unknown }>; data?: { activityFeed?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } } };
            if (Array.isArray(payload?.errors) && payload.errors.length > 0) throw new Error(payload.errors.map(error => String(error?.message || 'GraphQL error')).join(' | '));
            collectPlexActivityDates(dates, payload);
            collectPlexActivityEvents(events, payload);
            const pageInfo = payload?.data?.activityFeed?.pageInfo;
            if (!pageInfo?.hasNextPage || !pageInfo.endCursor) return { dates, events };
            if (page === PLEX_ACTIVITY_FEED_MAX_PAGES - 1) throw new Error(`Fil Activité Plex plafonné à ${PLEX_ACTIVITY_FEED_MAX_PAGES * 100} éléments`);
            after = String(pageInfo.endCursor);
          }
          return { dates, events };
        } catch (activityCaught: unknown) {
          return { dates, events, error: activityCaught instanceof Error ? activityCaught.message : String(activityCaught) };
        }
      };

      const fetchPlexAccountWatchHistory = async (): Promise<{ available: boolean; items: PlexRawItem[]; activityItems: PlexRawItem[]; activityEvents?: PlexActivityEvent[]; queryMode: string; datedError?: string; activityError?: string }> => {
        const uuid = await getPlexAccountUuid();
        if (!uuid) return { available: false, items: [], activityItems: [], queryMode: 'none' };
        const activityTask = fetchPlexActivityFeedDates();
        let datedError: string | undefined;

        const runQuery = async (query: string, queryMode: string) => {
          const collected: PlexRawItem[] = [];
          const seenGuids = new Set<string>();
          let after: string | null = null;

          for (let page = 0; page < 50; page++) {
            const response = await fetch('https://community.plex.tv/api', {
              method: 'POST',
              headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
                'X-Plex-Token': token,
                'X-Plex-Client-Identifier': plexClientIdentifier,
                'X-Plex-Product': 'SeenIt'
              },
              body: JSON.stringify({
                query,
                operationName: 'GetWatchHistoryHub',
                variables: { uuid, first: 100, ...(after ? { after } : {}) }
              }),
              signal: routeSignal(10000)
            });

            if (!response.ok) {
              throw new Error(`HTTP ${response.status}`);
            }

            const payload = await response.json();
            if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
              throw new Error(payload.errors.map((error: unknown) => error && typeof error === 'object' && 'message' in error ? String(error.message) : 'GraphQL error').join(' | '));
            }

            const history = payload?.data?.user?.watchHistory;
            const nodes = Array.isArray(history?.nodes) ? history.nodes : [];

            for (const node of nodes) {
              const normalized = normalizePlexAccountHistoryNode(node);
              if (!normalized?.guid || typeof normalized.guid !== 'string') continue;

              // Le Watch History du compte ne sert ici qu'à retrouver le GUID global.
              // Si les coordonnées S/E manquent, elles seront hydratées plus bas depuis
              // le véritable objet Metadata du provider Plex.
              const identity = normalized.guid.trim();
              if (!identity || seenGuids.has(identity)) continue;
              seenGuids.add(identity);
              collected.push(normalized);
            }

            const pageInfo = history?.pageInfo || {};
            if (!pageInfo.hasNextPage || !pageInfo.endCursor || nodes.length === 0) break;
            if (page === 49) {
              throw new Error('Watch History Plex plafonné à 5000 éléments');
            }
            after = String(pageInfo.endCursor);
          }

          return { available: true, items: collected, queryMode };
        };

        // Retour v1.4.304 : le fil Activité date les entrées du Watch History sans date et ajoute, en datation seule, les
        // visionnages qu'il est seul à connaître ; toujours par GUID global exact, jamais par titre.
        const withActivity = async (history: { available: boolean; items: PlexRawItem[]; queryMode: string }) => {
          const activity = await activityTask;
          for (const item of history.items) {
            const dated = typeof item.guid === 'string' ? activity.dates.get(item.guid) : undefined;
            if (!item.viewedAt && dated) item.viewedAt = dated.viewedAt;
          }
          const activityItems = history.available ? buildPlexActivityDatingItems(history.items, activity.dates) as PlexRawItem[] : [];
          const queryMode = history.queryMode === 'rich' && history.items.some(item => item.viewedAt) ? 'activity' : history.queryMode;
          return { ...history, activityItems, activityEvents: activity.events, queryMode, datedError, activityError: activity.error };
        };

        try {
          return await withActivity(await runQuery(PLEX_ACCOUNT_HISTORY_DATED_QUERY, 'dated'));
        } catch (datedCaught: unknown) {
          // Schéma sans `date` : la requête riche reste la référence ; la raison remonte dans le journal de l'app (#954).
          datedError = datedCaught instanceof Error ? datedCaught.message : String(datedCaught);
        }
        try {
          return await withActivity(await runQuery(PLEX_ACCOUNT_HISTORY_QUERY, 'rich'));
        } catch (caught: unknown) {
          const richError = caught as { message?: unknown } | null;
          console.log(`[Plex Sync] Watch History GraphQL rich query unavailable, fallback minimal: ${richError?.message || richError}`);
          try {
            return await withActivity(await runQuery(PLEX_ACCOUNT_HISTORY_MINIMAL_QUERY, 'minimal'));
          } catch (minimalCaught: unknown) {
            const minimalError = minimalCaught as { message?: unknown } | null;
            console.log(`[Plex Sync] Watch History Plex Account unavailable: ${minimalError?.message || minimalError}`);
            return { available: false, items: [], activityItems: [], queryMode: 'none' };
          }
        }
      };

      // 1. Fetch from Plex Cloud Activity Feeds & Official Plex Watchlist
      const rawWatchlistItems: any[] = [];
      const watchlistEndpoints = [
        'https://discover.provider.plex.tv/library/sections/watchlist/all?includeUserState=1',
        'https://metadata.provider.plex.tv/library/sections/watchlist/all?includeUserState=1',
        'https://metadata.provider.plex.tv/library/sections/watchlist/today?includeUserState=1'
      ];

      // Watchlist, activité cloud et découverte des serveurs sont indépendantes : elles partent ensemble
      // (SEENIT-PLEX-011) et leurs résultats sont fusionnés dans l'ordre d'origine, au lieu de trois allers-retours.
      const seenItUserId = (req as AuthRequest).user?.uid || 'anonymous';
      const serversTask = getPlexServers(token, plexClientIdentifier, delta ? 6000 : 9000, seenItUserId, requestAbort.signal);
      serversTask.catch(() => undefined); // l'erreur est relevée par l'await plus bas, pas en rejet orphelin
      // L'historique du compte (full) ne dépend ni de la Watchlist ni du cloud : il part avec eux (SEENIT-PLEX-012).
      const accountHistoryTask = delta ? null : fetchPlexAccountWatchHistory()
        .catch((error: unknown) => ({ available: false, items: [] as PlexRawItem[], activityItems: [] as PlexRawItem[], activityEvents: [] as PlexActivityEvent[], queryMode: 'none', datedError: error instanceof Error ? error.message : String(error), activityError: undefined as string | undefined }))
        .finally(() => syncProgress.accountStep());
      let watchlistCollectionSucceeded = false;
      let watchlistCollectionComplete = false;
      let watchlistVisited = '';
      const watchlistTask = (async () => { for (const wlEndpoint of watchlistEndpoints) {
        try {
          const items = await fetchPlexPages(wlEndpoint, {
            'X-Plex-Token': token,
            'Accept': 'application/json',
            'X-Plex-Client-Identifier': plexClientIdentifier,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }, delta ? 4000 : 7000, 50, undefined, isRecognizedPlexWatchlistPayload);
          watchlistCollectionSucceeded = true;
          watchlistCollectionComplete = isAuthoritativePlexWatchlistEndpoint(wlEndpoint);
          if (items.length > 0) {
            console.log(`[Plex Sync] Fetched ${items.length} watchlist items from Plex Watchlist endpoint: ${wlEndpoint}`);
            rawWatchlistItems.push(...items);
            watchlistVisited = `Watchlist Plex (${items.length} éléments)`;
          }
          // Chaque URL est une alternative. Un endpoint exhaustif qui répond vide
          // prouve une Watchlist vide ; il ne faut pas la remplacer par le hub /today.
          break;
        } catch (caught: unknown) {
          const e = caught as { message?: unknown } | null;
          console.log(`[Plex Sync] Watchlist endpoint skipped (${wlEndpoint}): ${e?.message || e}`);
        }
      }
      if (!watchlistCollectionSucceeded) {
        console.warn('[Plex Sync] Watchlist indisponible pour ce passage ; elle sera retentée indépendamment du curseur.');
      }
      })().finally(() => syncProgress.accountStep());

      const cloudEndpoints = delta
        ? [
            'https://discover.provider.plex.tv/activities?includeUserState=1'
          ]
        : [
            'https://discover.provider.plex.tv/activities?includeUserState=1',
            'https://discover.provider.plex.tv/library/metadata/userState?state=watched'
          ];

      let cloudCollectionSucceeded = false;
      const cloudTask = (async () => { for (const endpoint of cloudEndpoints) {
        try {
          const items = await fetchPlexPages(endpoint, {
            'X-Plex-Token': token,
            'Accept': 'application/json',
            'X-Plex-Client-Identifier': plexClientIdentifier,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }, delta ? 4000 : 7000, 50, delta ? Number(since) || undefined : undefined);
          cloudCollectionSucceeded = true;
          if (items.length > 0) {
            console.log(`[Plex Sync] Fetched ${items.length} items from Plex Cloud endpoint: ${endpoint}`);
            for (const it of items) {
              allRawItems.push({ raw: it, source: 'Plex Cloud Activity', sourceKind: 'cloud' });
            }
            sourceStats.cloudItems += items.length;
            visitedSources.push(`Plex Cloud (${items.length} éléments)`);
          }
        } catch (caught: unknown) {
          const e = caught as { message?: unknown } | null;
          console.log(`[Plex Sync] Cloud endpoint skipped (${endpoint}): ${e?.message || e}`);
        }
      } })().finally(() => syncProgress.accountStep());
      await Promise.all([watchlistTask, cloudTask]);
      if (watchlistVisited) visitedSources.unshift(watchlistVisited);

      // En scan complet, récupérer l'historique lié au COMPTE Plex. Contrairement
      // au PMS /status/sessions/history, metadataItem.guid est une identité globale Plex.
      let accountHistoryAvailable = delta;
      let accountActivityEvents: PlexActivityEvent[] = [];
      if (!delta) {
        const accountHistory = await accountHistoryTask!;
        accountHistoryAvailable = accountHistory.available;
        if (accountHistory.available && accountHistory.items.length > 0) {
          for (const item of accountHistory.items) {
            allRawItems.push({
              raw: item,
              source: 'Plex Account Watch History',
              sourceKind: 'account-history'
            });
          }
          sourceStats.plexAccountHistoryItems = accountHistory.items.length;
          sourceStats.plexAccountHistoryMode = accountHistory.queryMode; // #954 : « dated »/« activity » seulement si Plex donne l'heure
          sourceStats.plexAccountHistoryDated = accountHistory.items.filter(item => item?.viewedAt).length;
          sourceStats.plexAccountHistoryDateError = [accountHistory.datedError, accountHistory.activityError].filter(Boolean).join(' / ').slice(0, 300);
          visitedSources.push(`Plex Account History (${accountHistory.items.length} GUID, mode ${accountHistory.queryMode})`);
          console.log(`[Plex Sync] Plex Account Watch History: ${accountHistory.items.length} identité(s) globale(s) récupérée(s) (${accountHistory.queryMode}).`);
        }
        // Retour v1.4.304 : visionnages connus du seul fil Activité, en datation seule (filtrés par bibliothèque plus bas).
        for (const item of accountHistory.activityItems) {
          allRawItems.push({ raw: item, source: 'Plex Account Activity', sourceKind: 'account-history', datingOnly: true, accountActivityOnly: true });
        }
        sourceStats.plexAccountActivityItems = accountHistory.activityItems.length;
        accountActivityEvents = accountHistory.activityEvents || [];
      }

      // 2. Fetch user's servers from Plex.tv (Both owned servers & shared servers from friends)
      const servers = await serversTask;
      syncProgress.setServers((servers as PlexServerResource[]).map(server => ({ id: String(server.clientIdentifier || server.name || 'Serveur Plex'), name: server.name || 'Serveur Plex', owned: isPlexOwned(server.owned) })));

      console.log(`[Plex Sync] Found ${servers.length} Plex server(s) (personal & shared)`);

      // 3. Interroger chaque serveur. En FULL, la bibliothèque actuelle gouverne les
      // imports Plex, la disponibilité ET l’état vu/non-vu explicite via viewCount. L’historique PMS n’est
      // qu’un fallback si le Watch History du compte Plex n’a fourni aucun GUID.
      const serverTimeout = delta ? 2500 : 5000;
      const usePmsHistoryInFull = !delta && !accountHistoryAvailable;
      let completeInventoryServers = 0;
      let completeHistoryServers = 0;
      const syncedServers: Array<{ id: string; name: string; watchedItems: number; inventoryItems: number; owned: boolean }> = [];
      const skippedServers: Array<{ id: string; name: string; reason: string; owned: boolean }> = [];
      const libraryWatchStateItems: PlexLibraryWatchState[] = [];

      const describeServerFailure = (message: unknown): string => {
        const normalized = String(message || '').toLowerCase();
        if (/abort|timeout|timed out|délai/.test(normalized)) return 'hors ligne ou délai dépassé';
        return 'inaccessible';
      };

      // SEENIT-PLEX-012 : jusqu'à trois serveurs (et trois bibliothèques par serveur) en parallèle, fusionnés
      // ensuite dans l'ordre d'origine pour un résultat identique à une lecture séquentielle.
      const fullInventoryPageTimeout = 12_000;
      const isPrivateOrLocalUri = (uriStr: string): boolean => {
        try {
          const url = new URL(uriStr);
          const host = url.hostname;
          if (host === 'localhost' || host === '127.0.0.1' || host.startsWith('192.168.') || host.startsWith('10.')) return true;
          if (host.startsWith('172.')) {
            const parts = host.split('.');
            if (parts.length >= 2) {
              const second = parseInt(parts[1], 10);
              if (second >= 16 && second <= 31) return true;
            }
          }
          // Adresses locales publiées par Plex sous forme 192-168-1-10.<hash>.plex.direct.
          if (host.endsWith('.plex.direct') && /^(?:10|127)-\d+-\d+-\d+\.|^192-168-|^172-(?:1[6-9]|2\d|3[01])-/.test(host)) return true;
          return false;
        } catch {
          return false;
        }
      };
      const connectionRank = (conn: PlexConnectionResource): number => {
        const remoteHttps = !conn.local && (conn.uri || '').startsWith('https://');
        if (remoteHttps && !conn.relay) return 0;
        if (remoteHttps) return 1;
        return conn.relay ? 3 : 2;
      };

      interface SectionScan { guids: string[]; availability: Array<{ raw: PlexRawItem; serverName: string; serverId: string }>; watchStates: PlexLibraryWatchState[]; rawItems: PlexSyncEntry[]; count: number; ok: boolean; failure?: unknown }
      const scanSection = async (sec: PlexSectionResource, ctx: { uri: string; serverName: string; serverId: string; serverAccessToken: string; totalsKnown?: boolean; limit: <T>(task: () => Promise<T>) => Promise<T> }): Promise<SectionScan> => {
        const out: SectionScan = { guids: [], availability: [], watchStates: [], rawItems: [], count: 0, ok: true };
        const { uri, serverName, serverId, serverAccessToken } = ctx;
        const secKey = sec.key;
        const secType = String(sec.type || '').toLowerCase();
        if (!secKey || !['movie', 'show'].includes(secType)) return out;
        const sourceName = `${serverName} - ${sec.title || 'Section'}`;
        const headers = { 'Accept': 'application/json', 'X-Plex-Token': serverAccessToken };
        const onPage = (count: number, totalSize?: number) => syncProgress.serverItems(serverId, count, ctx.totalsKnown ? undefined : totalSize);

        if (secType === 'movie') {
          try {
            const movies = await fetchPlexPages(withoutUnusedPlexFields(`${uri}/library/sections/${secKey}/all?sort=lastViewedAt:desc&includeGuids=1`), headers, fullInventoryPageTimeout, 100, undefined, undefined, { pageSize: 300, onPage, limit: ctx.limit });
            for (const movie of movies) {
              if (typeof movie?.guid === 'string' && movie.guid) {
                out.guids.push(movie.guid);
                if (!libraryIdentityByGuid.has(movie.guid)) libraryIdentityByGuid.set(movie.guid, buildPlexLibraryIdentity(movie, 'movie'));
              }
              out.availability.push({ raw: movie, serverName, serverId });
              const watchState = buildPlexLibraryWatchState(movie, { mediaType: 'movie', serverName, serverId });
              if (watchState) out.watchStates.push(watchState);
            }
            out.count += movies.length;
            for (const movie of movies.filter(isPlexLibraryItemWatched)) {
              out.rawItems.push({ raw: movie, source: sourceName, sourceKind: 'library-watched', availableOnServer: true, serverName, serverId, serverUri: uri, serverToken: serverAccessToken });
            }
          } catch (error: unknown) {
            out.ok = false;
            out.failure = `bibliothèque ${secKey} : ${error instanceof Error ? error.message : String(error)}`;
          }
        }

        if (secType === 'show') {
          const showTmdbByRatingKey = new Map<string, number>();
          const showTmdbByGuid = new Map<string, number>();
          // #1220 : la liste des séries et celle des épisodes partent ensemble ; elles sont traitées dans l'ordre d'origine.
          const episodesTask = fetchPlexPages(withoutUnusedPlexFields(`${uri}/library/sections/${secKey}/allLeaves?sort=lastViewedAt:desc&includeGuids=1`), headers, fullInventoryPageTimeout, 200, undefined, undefined, { pageSize: 300, onPage, limit: ctx.limit });
          episodesTask.catch(() => undefined); // l'échec est relevé par l'await plus bas, pas en rejet orphelin
          // 1) Liste des séries = index de disponibilité Plex pour les fiches SeenIt.
          try {
            const shows = await fetchPlexPages(withoutUnusedPlexFields(`${uri}/library/sections/${secKey}/all?includeGuids=1`), headers, fullInventoryPageTimeout, 100, undefined, undefined, { pageSize: 300, onPage, limit: ctx.limit });
            for (const show of shows) {
              if (typeof show?.guid === 'string' && show.guid) out.guids.push(show.guid);
              out.availability.push({ raw: show, serverName, serverId });
              const ids = extractPlexExternalIds(show);
              const tmdbId = Number(ids.tmdbId);
              if (Number.isInteger(tmdbId) && tmdbId > 0) {
                const ratingKey = getPlexMetadataLookupKey(show);
                if (ratingKey) showTmdbByRatingKey.set(String(ratingKey), tmdbId);
                const guidCandidates = [show?.guid, ...plexGuidValues(show?.Guid)];
                for (const guid of guidCandidates) if (typeof guid === 'string' && guid) showTmdbByGuid.set(guid, tmdbId);
              }
            }
            out.count += shows.length;
          } catch (error: unknown) {
            out.ok = false;
            out.failure = `bibliothèque ${secKey} : ${error instanceof Error ? error.message : String(error)}`;
          }

          // 2) allLeaves = TOUS les épisodes. On filtre viewCount côté SeenIt,
          // sans dépendre d'une syntaxe de filtre URL non garantie.
          try {
            const episodes = await episodesTask;
            for (const episode of episodes) {
              if (typeof episode?.guid === 'string' && episode.guid) out.guids.push(episode.guid);
              const parentIdentity = buildPlexParentShowIdentityItem(episode);
              const directTmdb = Number(extractPlexExternalIds(parentIdentity).tmdbId);
              const parentRatingKey = getPlexParentShowMetadataLookupKey(episode);
              const parentGuidCandidates = [episode?.grandparentGuid, ...plexGuidValues(episode?.grandparentGuids)];
              let parentTmdbId = Number.isInteger(directTmdb) && directTmdb > 0 ? directTmdb : null;
              if (!parentTmdbId && parentRatingKey) parentTmdbId = showTmdbByRatingKey.get(String(parentRatingKey)) || null;
              if (!parentTmdbId) {
                for (const guid of parentGuidCandidates) {
                  if (typeof guid === 'string' && showTmdbByGuid.has(guid)) {
                    parentTmdbId = showTmdbByGuid.get(guid) || null;
                    break;
                  }
                }
              }
              const watchState = buildPlexLibraryWatchState(episode, { mediaType: 'episode', parentTmdbId, serverName, serverId });
              if (watchState) out.watchStates.push(watchState);
              if (typeof episode?.guid === 'string' && episode.guid && !libraryIdentityByGuid.has(episode.guid)) {
                libraryIdentityByGuid.set(episode.guid, buildPlexLibraryIdentity(episode, 'episode', parentTmdbId));
              }
            }
            for (const episode of episodes.filter(isPlexLibraryItemWatched)) {
              out.rawItems.push({ raw: episode, source: sourceName, sourceKind: 'library-watched', availableOnServer: true, serverName, serverId, serverUri: uri, serverToken: serverAccessToken });
            }
          } catch (error: unknown) {
            out.ok = false;
            out.failure = `bibliothèque ${secKey} : ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        return out;
      };

      interface ServerScan {
        accepted: boolean; historyItems: PlexSyncEntry[]; libraryItems: PlexSyncEntry[]; availabilityItems: SectionScan['availability']; watchStateItems: PlexLibraryWatchState[]; libraryGuids: Set<string>;
        inventoryCount: number; pmsHistoryCount: number; visited: string; serverHistoryComplete: boolean; serverInventoryComplete: boolean;
        synced?: { id: string; name: string; watchedItems: number; inventoryItems: number; owned: boolean }; skipped?: { id: string; name: string; reason: string; owned: boolean };
      }
      const scanServer = async (server: PlexServerResource): Promise<ServerScan> => {
        const serverName = server.name || 'Serveur Plex';
        const serverId = String(server.clientIdentifier || serverName);
        const serverAccessToken = server.accessToken || token;
        const owned = isPlexOwned(server.owned);
        const result: ServerScan = { accepted: false, historyItems: [], libraryItems: [], availabilityItems: [], watchStateItems: [], libraryGuids: new Set<string>(), inventoryCount: 0, pmsHistoryCount: 0, visited: '', serverHistoryComplete: false, serverInventoryComplete: false };
        let lastFailure: unknown = 'aucune connexion disponible';
        syncProgress.serverScanning(serverId);

        const sortedConnections = [...(server.connections || [])].sort((a, b) => connectionRank(a) - connectionRank(b));
        const hasRemoteConnection = sortedConnections.some(c => c.uri && !isPrivateOrLocalUri(c.uri));
        let attemptedConnection = false;
        // #1220 : toutes les connexions sont sondées ensemble ; un serveur éteint coûte un seul délai, pas un par appel.
        const usableUris = sortedConnections.map(c => c.uri).filter((uri): uri is string => Boolean(uri) && !(isPrivateOrLocalUri(uri!) && hasRemoteConnection));
        const probes = probePlexConnections(usableUris, (url, timeoutMs) => fetch(url, { headers: { 'Accept': 'application/json' }, signal: routeSignal(timeoutMs) }), server.presence === false ? Math.min(serverTimeout, PLEX_ABSENT_SERVER_PROBE_MS) : serverTimeout);
        const limit = createRequestLimiter(PLEX_SERVER_MAX_REQUESTS);

        for (const conn of sortedConnections) {
          const uri = conn.uri;
          if (!uri) continue;
          if (isPrivateOrLocalUri(uri) && hasRemoteConnection) continue;
          if (requestAbort.signal.aborted || collectDeadline.aborted) { lastFailure = 'délai de collecte dépassé'; break; }
          if (!(await probes.get(uri))) { lastFailure = 'délai dépassé'; continue; }
          if (attemptedConnection) syncProgress.serverRestart(serverId);
          attemptedConnection = true;

          const connectionRawItems: PlexSyncEntry[] = [];
          const connectionAvailabilityItems: SectionScan['availability'] = [];
          const connectionWatchStateItems: PlexLibraryWatchState[] = [];
          const connectionLibraryGuids = new Set<string>();
          let connectionHistoryComplete = !delta && !usePmsHistoryInFull;
          let connectionInventoryComplete = delta;
          let connectionInventoryCount = 0;
          let historyFoundOnConnection = 0;
          const historyHeaders = { 'Accept': 'application/json', 'X-Plex-Token': serverAccessToken };
          // #848 : en complète, l'historique PMS (repli sans historique du compte) entre aussi au dénominateur, borné
          // aux pages réellement lues ; en delta, son totalSize couvre tout l'historique et fausserait le %.
          const onHistoryPage = (count: number, totalSize?: number) => syncProgress.serverItems(serverId, count, delta || totalSize === undefined ? undefined : Math.min(totalSize, PMS_HISTORY_MAX_PAGES * 100));

          // #954 : en complète, l'historique de lecture de SES serveurs reste lu même avec l'historique du compte : il garde
          // les films vus puis supprimés, avec leur heure réelle. Il n'est alors qu'un complément (échec non bloquant).
          if (delta || usePmsHistoryInFull || owned) {
            try {
              const items = await fetchPlexPages(`${uri}/status/sessions/history/all?sort=viewedAt:desc`, historyHeaders, serverTimeout, PMS_HISTORY_MAX_PAGES, delta ? Number(since) || undefined : undefined, undefined, { onPage: onHistoryPage });
              connectionHistoryComplete = true;
              // #954 : sur son propre serveur, seules les lectures du titulaire (compte local 1) sont les siennes.
              const ownItems = items.filter(item => isOwnerPmsHistoryEntry(item, owned));
              for (const it of ownItems) connectionRawItems.push({ raw: it, source: serverName, sourceKind: 'pms-history', serverName, serverId, serverUri: uri, serverToken: serverAccessToken });
              historyFoundOnConnection = ownItems.length;
            } catch (error: unknown) {
              // La cause remonte dans la raison du serveur ignoré (log « Serveurs synchronisés … ignorés »).
              lastFailure = error instanceof Error ? error.message : error;
            }
          }

          // Le recentlyViewed n'est qu'un fallback du delta si l'historique PMS n'est
          // pas accessible (cas de certains serveurs partagés). Il ne sert plus au FULL.
          if (delta && historyFoundOnConnection === 0) {
            try {
              const items = await fetchPlexPages(`${uri}/library/recentlyViewed?includeGuids=1`, historyHeaders, serverTimeout, 10, Number(since) || undefined, undefined, { onPage: onHistoryPage });
              connectionHistoryComplete = true;
              for (const it of items) connectionRawItems.push({ raw: it, source: serverName, sourceKind: 'pms-recent-fallback', serverName, serverId, serverUri: uri, serverToken: serverAccessToken });
            } catch (error: unknown) {
              lastFailure = error instanceof Error ? error.message : error;
            }
          }

          if (!delta) {
            connectionInventoryComplete = true;
            try {
              const sectionsRes = await fetch(`${uri}/library/sections`, { headers: historyHeaders, signal: routeSignal(serverTimeout) });
              if (!sectionsRes.ok) throw new Error(`HTTP ${sectionsRes.status}`);
              const sectionsData = await sectionsRes.json();
              const sections = (sectionsData.MediaContainer && sectionsData.MediaContainer.Directory) || [];
              // Retour terrain v1.4.297 : la taille de chaque section est demandée d'emblée (page vide) pour que le % d'un
              // serveur ne redescende plus quand une nouvelle section est découverte ; à défaut, totaux page par page.
              const sizeOf = async (path: string): Promise<number> => {
                try {
                  const response = await fetch(`${uri}${path}?X-Plex-Container-Start=0&X-Plex-Container-Size=0`, { headers: historyHeaders, signal: routeSignal(serverTimeout) });
                  if (!response.ok) return 0;
                  const payload = await response.json() as { MediaContainer?: { totalSize?: unknown } };
                  return Number(payload?.MediaContainer?.totalSize) || 0;
                } catch { return 0; }
              };
              const sizes = await Promise.all((sections as PlexSectionResource[]).map(sec => {
                const type = String(sec.type || '').toLowerCase();
                if (!sec.key || !['movie', 'show'].includes(type)) return Promise.resolve([] as number[]);
                return Promise.all(type === 'movie' ? [sizeOf(`/library/sections/${sec.key}/all`)] : [sizeOf(`/library/sections/${sec.key}/all`), sizeOf(`/library/sections/${sec.key}/allLeaves`)]);
              }));
              const totalsKnown = sizes.every(list => list.every(size => size > 0));
              if (totalsKnown) syncProgress.serverItems(serverId, 0, sizes.flat().reduce((sum, size) => sum + size, 0));
              const sectionScans = await mapOrderedWithConcurrency(sections, 3, sec => scanSection(sec, { uri, serverName, serverId, serverAccessToken, totalsKnown, limit }));
              for (const scan of sectionScans) {
                scan.guids.forEach(guid => connectionLibraryGuids.add(guid));
                connectionAvailabilityItems.push(...scan.availability);
                connectionWatchStateItems.push(...scan.watchStates);
                connectionRawItems.push(...scan.rawItems);
                connectionInventoryCount += scan.count;
                if (!scan.ok) { connectionInventoryComplete = false; lastFailure = scan.failure; }
              }
            } catch (error: unknown) {
              connectionInventoryComplete = false;
              // Comme pour l'historique : la cause remonte dans la raison du serveur ignoré.
              lastFailure = error instanceof Error && error.message ? error.message : error;
            }
          }

          const requiredConnectionComplete = delta
            ? connectionHistoryComplete
            : connectionInventoryComplete && connectionHistoryComplete;
          if (requiredConnectionComplete) {
            result.serverHistoryComplete = connectionHistoryComplete;
            result.serverInventoryComplete = connectionInventoryComplete;
            result.historyItems = connectionRawItems.filter((entry) => entry.sourceKind === 'pms-history' || entry.sourceKind === 'pms-recent-fallback');
            result.libraryItems = connectionRawItems.filter((entry) => entry.sourceKind === 'library-watched');
            result.pmsHistoryCount = result.historyItems.filter((entry) => entry.sourceKind === 'pms-history').length;
            result.availabilityItems = connectionAvailabilityItems;
            result.watchStateItems = connectionWatchStateItems;
            result.libraryGuids = connectionLibraryGuids;
            result.inventoryCount = connectionInventoryCount;
            result.accepted = true;
            const serverItemCount = result.historyItems.length + result.libraryItems.length;
            result.visited = `${serverName} (${serverItemCount} vu(s), ${connectionInventoryCount} média(s) indexé(s))`;
            break;
          }
        }

        const serverSucceeded = delta ? result.serverHistoryComplete : result.serverInventoryComplete && result.serverHistoryComplete;
        if (serverSucceeded) {
          const watchedItems = result.historyItems.length + result.libraryItems.length;
          result.synced = { id: serverId, name: serverName, owned, watchedItems, inventoryItems: result.inventoryCount };
          syncProgress.serverDone(serverId, watchedItems, delta ? undefined : result.inventoryCount);
        } else {
          result.skipped = { id: serverId, name: serverName, owned, reason: describeServerFailure(lastFailure) };
          syncProgress.serverSkipped(serverId, result.skipped.reason);
        }
        return result;
      };

      const serverScans = await mapOrderedWithConcurrency(servers, 3, scanServer);
      for (const scan of serverScans) {
        if (scan.accepted) {
          allRawItems.push(...scan.historyItems);
          sourceStats.pmsHistoryItems += scan.pmsHistoryCount;
          if (!delta) {
            allRawItems.push(...scan.libraryItems);
            libraryAvailabilityItems.push(...scan.availabilityItems);
            libraryWatchStateItems.push(...scan.watchStateItems);
            scan.libraryGuids.forEach((guid) => currentLibraryGuids.add(guid));
            sourceStats.libraryInventoryItems += scan.inventoryCount;
            sourceStats.libraryWatchedItems += scan.libraryItems.length;
          }
          visitedSources.push(scan.visited);
        }
        if (scan.serverHistoryComplete) completeHistoryServers++;
        if (!delta && scan.serverInventoryComplete) completeInventoryServers++;
        if (scan.synced) syncedServers.push(scan.synced);
        if (scan.skipped) skippedServers.push(scan.skipped);
      }
      if (collectDeadline.aborted) incompleteSources.add('délai de collecte dépassé');

      const sourceCompletion = evaluatePlexSourceCompletion({
        delta,
        serverCount: servers.length,
        completeInventoryServers,
        completeHistoryServers,
        accountHistoryAvailable,
        cloudCollectionSucceeded
      });
      sourceStats.libraryInventoryScanComplete = sourceCompletion.libraryInventoryScanComplete;
      sourceStats.libraryInventoryScanSucceeded = sourceCompletion.libraryInventoryScanSucceeded;
      sourceStats.historyCollectionComplete = sourceCompletion.historyCollectionComplete;
      if (!sourceCompletion.historyCollectionComplete) {
        incompleteSources.add(delta ? 'historique récent Plex' : 'historique complet Plex');
      }

      // #954 : un événement Account History en double d'un média VU dans une bibliothèque actuelle est retiré ; présent
      // mais non vu (serveur d'un ami), il reste la seule date de la lecture et ne sert qu'à dater un Vu connu.
      // Retour v1.4.304 : appelée même sans bibliothèque lue, pour écarter les entrées du seul fil Activité.
      let removedAccountDuplicates = 0;
      if (!delta) {
        const reconciled = reconcileAccountHistoryWithLibraries(allRawItems, currentLibraryGuids);
        allRawItems.length = 0;
        for (const entry of reconciled.entries) {
          if (entry.accountActivityOnly !== true) { allRawItems.push(entry); continue; }
          const guid = typeof entry.raw?.guid === 'string' ? entry.raw.guid : '';
          const hydrated = hydratePlexActivityEntry(entry, libraryIdentityByGuid.get(guid));
          if (hydrated) allRawItems.push(hydrated);
          else sourceStats.plexAccountActivityDropped++;
        }
        removedAccountDuplicates = reconciled.removed;
        sourceStats.plexAccountHistoryDatingOnly = reconciled.datingOnly;
        sourceStats.plexAccountActivityDropped += reconciled.activityDropped;
        // Retour v1.4.306 : une ligne d'historique serveur sans identité reprend le GUID de la même lecture du compte.
        const correlated = attachPlexAccountEventIdentity(allRawItems, accountActivityEvents);
        sourceStats.pmsHistoryIdentifiedByAccountEvent = correlated.matched;
      }
      // Retour v1.4.307 : une ligne d'historique serveur restée sans aucune identité ne peut jamais être résolue sans
      // titre ; écartée et comptée, elle n'est jamais un « non résolu » (full comme delta).
      for (let index = allRawItems.length - 1; index >= 0; index--) {
        const entry = allRawItems[index];
        if (entry.sourceKind === 'pms-history' && isIdentitylessPlexHistoryRaw(entry.raw)) {
          allRawItems.splice(index, 1);
          sourceStats.pmsHistoryWithoutIdentity++;
        }
      }
      // #1220 : une lecture d'historique antérieure au curseur est déjà connue ; l'enrichir coûtait un appel Plex par ligne
      // avant de l'écarter. Un média remarqué vu sans nouvelle lecture reste apporté par l'état vu des bibliothèques.
      const deltaSince = delta ? Number(since) || 0 : 0;
      if (deltaSince > 0) {
        const recent = allRawItems.filter(entry => entry.sourceKind !== 'pms-history' || !isPlexHistoryEntryBefore(entry.raw, deltaSince));
        allRawItems.length = 0;
        allRawItems.push(...recent);
      }
      sourceStats.plexAccountHistoryRetained = Math.max(0, sourceStats.plexAccountHistoryItems - removedAccountDuplicates);

      console.log(
        `[Plex Sync] Sources FULL/DELTA: account=${sourceStats.plexAccountHistoryItems} ` +
        `(retained=${sourceStats.plexAccountHistoryRetained}), libraryWatched=${sourceStats.libraryWatchedItems}, ` +
        `libraryInventory=${sourceStats.libraryInventoryItems}, pmsHistory=${sourceStats.pmsHistoryItems}, cloud=${sourceStats.cloudItems}.`
      );

      console.log(`[Plex Sync] Collected a total of ${allRawItems.length} raw history records across all sources.`);

      // 4. Enrichir les entrées dépourvues d'identifiant externe via leur ratingKey serveur.
      // Pour un épisode, les GUID de l'épisode ne suffisent pas : on récupère aussi
      // explicitement les identifiants de la série parente.
      // Le jeton reste exclusivement dans l'en-tête et n'est jamais renvoyé au client.
      const metadataCache = new Map<string, any>();
      const providerMetadataCache = new Map<string, any>();

      const fetchProviderMetadata = async (rawGuid: unknown): Promise<any | null> => {
        if (typeof rawGuid !== 'string' || !rawGuid.trim()) return null;
        const plexId = extractPlexExternalIds({ guid: rawGuid }).plexGuid;
        if (!plexId) return null;
        if (providerMetadataCache.has(plexId)) return providerMetadataCache.get(plexId);

        try {
          const response = await fetch(`https://discover.provider.plex.tv/library/metadata/${encodeURIComponent(plexId)}?includeGuids=1&includeUserState=1`, {
            headers: {
              'Accept': 'application/json',
              'X-Plex-Token': token,
              'X-Plex-Client-Identifier': plexClientIdentifier,
              'X-Plex-Product': 'SeenIt'
            },
            signal: routeSignal(6000)
          });
          if (!response.ok) return null;
          const payload = await response.json();
          const metadata = extractItems(payload)[0] || null;
          if (metadata) providerMetadataCache.set(plexId, metadata);
          return metadata;
        } catch {
          return null;
        }
      };

      const fetchProviderUserState = async (rawGuid: unknown): Promise<any | null> => {
        if (typeof rawGuid !== 'string' || !rawGuid.trim()) return null;
        const plexId = extractPlexExternalIds({ guid: rawGuid }).plexGuid;
        if (!plexId) return null;

        try {
          const response = await fetch(`https://metadata.provider.plex.tv/library/metadata/${encodeURIComponent(plexId)}/userState`, {
            headers: {
              'Accept': 'application/json',
              'X-Plex-Token': token,
              'X-Plex-Client-Identifier': plexClientIdentifier,
              'X-Plex-Product': 'SeenIt'
            },
            signal: routeSignal(4000)
          });
          if (!response.ok) return null;
          return await response.json();
        } catch {
          return null;
        }
      };

      const fetchServerMetadata = async (entry: any, ratingKey: unknown): Promise<any | null> => {
        if (!ratingKey || !entry.serverUri || !entry.serverToken) return null;

        const ratingKeyValue = String(ratingKey);
        const metadataKey = ratingKeyValue.match(/\/library\/metadata\/([^/?]+)/)?.[1] || ratingKeyValue;
        const cacheKey = `${entry.serverId || entry.serverUri}:${metadataKey}`;
        if (metadataCache.has(cacheKey)) return metadataCache.get(cacheKey);

        try {
          const metadataUrl = `${entry.serverUri}/library/metadata/${encodeURIComponent(metadataKey)}?includeGuids=1`;
          const metadataResponse = await fetch(metadataUrl, {
            headers: { 'Accept': 'application/json', 'X-Plex-Token': entry.serverToken },
            signal: routeSignal(2500)
          });
          if (!metadataResponse.ok) return null;

          const metadataData = await metadataResponse.json();
          const metadata = extractItems(metadataData)[0] || null;
          if (metadata) metadataCache.set(cacheKey, metadata);
          return metadata;
        } catch {
          return null;
        }
      };

      const enrichEntry = async (entry: any): Promise<any> => {
        const originalRaw = entry.raw || {};
        let raw = originalRaw;
        let meta = unwrapPlexMediaItem(raw);

        // Le Watch History compte fournit un GUID global. On l'utilise immédiatement
        // pour charger l'objet Metadata documenté par Plex : ratingKey/key/guid et,
        // pour les épisodes, parentIndex/index/grandparentGuid deviennent disponibles.
        // Retour v1.4.305 : une entrée du seul fil Activité porte déjà l'identité de bibliothèque ; aucun appel provider.
        if (entry.sourceKind === 'account-history' && entry.accountActivityOnly !== true && typeof meta?.guid === 'string') {
          let accountCurrentWatched: boolean | null = null;
          const providerMetadata = await fetchProviderMetadata(meta.guid);
          if (providerMetadata) {
            accountCurrentWatched = readExplicitPlexCurrentWatchState(providerMetadata);
            raw = {
              ...originalRaw,
              ...providerMetadata,
              historyKey: originalRaw.historyKey,
              accountHistoryId: originalRaw.accountHistoryId,
              accountMetadataId: originalRaw.accountMetadataId,
              parentAccountMetadataId: originalRaw.parentAccountMetadataId,
              grandparentAccountMetadataId: originalRaw.grandparentAccountMetadataId
            };
            meta = unwrapPlexMediaItem(raw);
          }

          // includeUserState=1 évite normalement un second appel. Si Plex ne renvoie
          // pas viewCount avec Metadata, interroger explicitement le userState courant.
          if (accountCurrentWatched === null) {
            accountCurrentWatched = readExplicitPlexCurrentWatchState(
              await fetchProviderUserState(meta.guid || originalRaw.guid)
            );
          }

          // Pour un épisode hors bibliothèque PMS, enrichir aussi la série parente
          // afin de conserver l'identité canonique TMDB du show.
          const accountType = String(meta?.type || '').toLowerCase();
          if (accountType === 'episode') {
            const parentIdentity = buildPlexParentShowIdentityItem(meta);
            const parentIds = extractPlexExternalIds(parentIdentity);
            if (!parentIds.tmdbId && typeof meta?.grandparentGuid === 'string') {
              const parentMetadata = await fetchProviderMetadata(meta.grandparentGuid);
              if (parentMetadata) {
                raw = {
                  ...raw,
                  grandparentGuid: meta.grandparentGuid || parentMetadata.guid,
                  grandparentGuids: parentMetadata.Guid || parentMetadata.guids || meta.grandparentGuids
                };
                meta = unwrapPlexMediaItem(raw);
              }
            }
          }

          // Retour v1.4.304 : la date de l'événement du compte, avant que le `lastViewedAt` du provider ne la recouvre.
          entry = { ...entry, raw, accountCurrentWatched, accountViewedAt: originalRaw.viewedAt };
        }

        // Retour v1.4.306 : ligne d'historique serveur identifiée par la même lecture du compte. Le provider donne
        // les identifiants externes et S/E ; la date et l'état de lecture restent ceux de la ligne d'historique.
        if (entry.sourceKind === 'pms-history' && originalRaw.identityFromAccountEvent === true && typeof meta?.guid === 'string') {
          const providerMetadata = await fetchProviderMetadata(meta.guid);
          if (providerMetadata) {
            raw = { ...originalRaw, ...providerMetadata, lastViewedAt: undefined, viewCount: undefined, viewedAt: originalRaw.viewedAt, historyKey: originalRaw.historyKey, accountID: originalRaw.accountID };
            meta = unwrapPlexMediaItem(raw);
            if (String(meta?.type || '').toLowerCase() === 'episode' && typeof meta?.grandparentGuid === 'string' && !extractPlexExternalIds(buildPlexParentShowIdentityItem(meta)).tmdbId) {
              const parentMetadata = await fetchProviderMetadata(meta.grandparentGuid);
              if (parentMetadata) raw = { ...raw, grandparentGuids: parentMetadata.Guid || parentMetadata.guids || meta.grandparentGuids };
              meta = unwrapPlexMediaItem(raw);
            }
            entry = { ...entry, raw };
          }
        }

        const rawType = String(meta.type || raw.type || '').toLowerCase();
        const isEpisode = rawType === 'episode' || !!meta.grandparentTitle ||
          (meta.parentIndex !== undefined && meta.index !== undefined);
        const currentIds = extractPlexExternalIds(meta);
        const parentIds = extractPlexExternalIds(buildPlexParentShowIdentityItem(meta));
        const hasExternalIdentity = !!(currentIds.tmdbId || currentIds.imdbId || currentIds.tvdbId);
        const hasParentIdentity = !!(parentIds.tmdbId || parentIds.imdbId || parentIds.tvdbId || parentIds.plexGuid);

        if (!entry.serverUri || !entry.serverToken) return entry;
        if (!isEpisode && hasExternalIdentity) return entry;
        if (isEpisode && hasParentIdentity) return entry;

        // Un épisode d'historique peut perdre son propre ratingKey tout en conservant
        // grandparentKey/grandparentThumb. On résout alors DIRECTEMENT le show parent
        // sur le PMS, sans jamais utiliser le titre de la série.
        let parentMetadata: any | null = null;
        if (isEpisode) {
          const parentLookupKey =
            getPlexParentShowMetadataLookupKey(meta) ||
            getPlexParentShowMetadataLookupKey(raw);

          if (parentLookupKey) {
            parentMetadata = await fetchServerMetadata(entry, parentLookupKey);
            if (parentMetadata) {
              const resolvedParentIds = extractPlexExternalIds(parentMetadata);
              if (resolvedParentIds.tmdbId || resolvedParentIds.imdbId || resolvedParentIds.tvdbId || resolvedParentIds.plexGuid) {
                return {
                  ...entry,
                  raw: {
                    ...raw,
                    grandparentGuid: meta.grandparentGuid || raw.grandparentGuid || parentMetadata.guid,
                    grandparentGuids: meta.grandparentGuids || raw.grandparentGuids || parentMetadata.Guid || parentMetadata.guids,
                    grandparentRatingKey: meta.grandparentRatingKey || raw.grandparentRatingKey || parentMetadata.ratingKey || parentLookupKey,
                    grandparentKey: meta.grandparentKey || raw.grandparentKey || parentMetadata.key,
                    grandparentThumb: meta.grandparentThumb || raw.grandparentThumb || parentMetadata.thumb,
                    grandparentArt: meta.grandparentArt || raw.grandparentArt || parentMetadata.art
                  }
                };
              }
            }
          }
        }

        // Sinon, tenter de retrouver l'objet lui-même. getPlexMetadataLookupKey sait
        // désormais extraire le ratingKey depuis metadataItemID, thumb ou art.
        const ratingKey = getPlexMetadataLookupKey(meta) || getPlexMetadataLookupKey(raw);
        if (!ratingKey) return entry;

        const enriched = await fetchServerMetadata(entry, ratingKey);
        if (!enriched) return entry;
        if (!isEpisode) return { ...entry, raw: { ...raw, ...enriched } };

        const parentLookupKey =
          enriched.grandparentRatingKey ||
          getPlexParentShowMetadataLookupKey(enriched) ||
          getPlexParentShowMetadataLookupKey(meta) ||
          getPlexParentShowMetadataLookupKey(raw);

        if (!parentMetadata && parentLookupKey) {
          parentMetadata = await fetchServerMetadata(entry, parentLookupKey);
        }

        return {
          ...entry,
          raw: {
            ...raw,
            ...enriched,
            // Toujours préserver l'identité structurelle de l'épisode d'historique.
            type: meta.type || raw.type || enriched.type,
            title: meta.title || raw.title || enriched.title,
            grandparentTitle: meta.grandparentTitle || raw.grandparentTitle || enriched.grandparentTitle || parentMetadata?.title,
            parentIndex: meta.parentIndex ?? raw.parentIndex ?? enriched.parentIndex,
            index: meta.index ?? raw.index ?? enriched.index,
            grandparentGuid: enriched.grandparentGuid || meta.grandparentGuid || raw.grandparentGuid || parentMetadata?.guid,
            grandparentGuids: enriched.grandparentGuids || meta.grandparentGuids || raw.grandparentGuids || parentMetadata?.Guid || parentMetadata?.guids,
            grandparentRatingKey: enriched.grandparentRatingKey || meta.grandparentRatingKey || raw.grandparentRatingKey || parentMetadata?.ratingKey || parentLookupKey,
            grandparentKey: enriched.grandparentKey || meta.grandparentKey || raw.grandparentKey || parentMetadata?.key,
            grandparentThumb: enriched.grandparentThumb || meta.grandparentThumb || raw.grandparentThumb || parentMetadata?.thumb,
            grandparentArt: enriched.grandparentArt || meta.grandparentArt || raw.grandparentArt || parentMetadata?.art
          }
        };
      };

      // File continue de 8 enrichissements, résultats dans l'ordre d'origine (SEENIT-PLEX-012).
      let enrichedCount = 0;
      syncProgress.setEnrich(0, allRawItems.length);
      const enrichedEntries = await mapOrderedWithConcurrency(allRawItems, 8, async (entry) => {
        const enriched = await enrichEntry(entry);
        syncProgress.setEnrich(++enrichedCount, allRawItems.length);
        return enriched;
      });

      // #847 : le délai global peut expirer pendant l'enrichissement ; les entrées dont l'état courant n'a pu être lu
      // sont alors écartées à la normalisation. La collecte reste donc incomplète et le curseur n'est pas validé.
      if (collectDeadline.aborted) incompleteSources.add('délai de collecte dépassé');

      // 5. Normaliser sans aucune déduplication par titre ou année.
      // La déduplication fiable a lieu côté client après résolution du TMDB ID.
      let accountCurrentStateResolved = 0;
      let accountCurrentWatched = 0;
      let accountCurrentUnwatched = 0;
      let accountCurrentStateUnknown = 0;

      for (const entry of enrichedEntries) {
        if (entry?.sourceKind !== 'account-history') continue;
        // Retour v1.4.304 : une entrée du seul fil Activité date un Vu et n'alimente jamais l'état courant vu/non vu.
        if (entry?.accountActivityOnly === true) continue;
        if (typeof entry?.accountCurrentWatched !== 'boolean') {
          accountCurrentStateUnknown++;
          continue;
        }

        accountCurrentStateResolved++;
        if (entry.accountCurrentWatched) accountCurrentWatched++;
        else accountCurrentUnwatched++;

        const meta = unwrapPlexMediaItem(entry.raw || {});
        const rawType = String(meta?.type || '').toLowerCase();
        let watchState = null;

        if (rawType === 'movie') {
          watchState = buildPlexLibraryWatchState(
            { ...meta, viewCount: entry.accountCurrentWatched ? 1 : 0 },
            { mediaType: 'movie', serverName: 'Plex Account' }
          );
        } else if (rawType === 'episode') {
          const parentTmdbId = Number(extractPlexExternalIds(buildPlexParentShowIdentityItem(meta)).tmdbId);
          watchState = buildPlexLibraryWatchState(
            { ...meta, viewCount: entry.accountCurrentWatched ? 1 : 0 },
            {
              mediaType: 'episode',
              parentTmdbId: Number.isInteger(parentTmdbId) && parentTmdbId > 0 ? parentTmdbId : null,
              serverName: 'Plex Account'
            }
          );
        }

        if (watchState) libraryWatchStateItems.push(watchState);
      }

      sourceStats.plexAccountCurrentStateResolved = accountCurrentStateResolved;
      sourceStats.plexAccountCurrentWatched = accountCurrentWatched;
      sourceStats.plexAccountCurrentUnwatched = accountCurrentUnwatched;
      sourceStats.plexAccountCurrentStateUnknown = accountCurrentStateUnknown;
      // « retenus » représente désormais les éléments réellement confirmés vus.
      sourceStats.plexAccountHistoryRetained = accountCurrentWatched;

      console.log(
        `[Plex Sync] Account current state: resolved=${accountCurrentStateResolved}, ` +
        `watched=${accountCurrentWatched}, unwatched=${accountCurrentUnwatched}, unknown=${accountCurrentStateUnknown}.`
      );

      const normalizedHistory: any[] = [];
      const normalizedSince = Number.isFinite(Number(since)) ? Number(since) : undefined;

      for (const entry of enrichedEntries) {
        // SEENIT-PLEX-005 (décision du 12/11/2026, #954) : un événement du Watch History du compte prouve un
        // visionnage, même si le média a été supprimé du serveur. Seul un état courant explicitement non vu l'écarte.
        if (isExcludedAccountHistoryEntry(entry)) continue;

        const raw = entry.raw || {};
        const meta = unwrapPlexMediaItem(raw);
        const source = entry.source;

        const rawType = (meta.type || raw.type || raw.activityType || '').toLowerCase();
        const isEpisode = rawType === 'episode' || !!meta.grandparentTitle || (meta.parentIndex !== undefined && meta.index !== undefined);
        const isMovie = rawType === 'movie' || (!isEpisode && (rawType === 'video' || rawType === 'film' || rawType === 'watch' || rawType === 'watched'));
        const type = isEpisode ? 'episode' : (isMovie ? 'movie' : (rawType || 'movie'));

        const title = meta.title || raw.title || meta.name || raw.name || '';
        const grandparentTitle = meta.grandparentTitle || raw.grandparentTitle || (isEpisode ? (meta.showTitle || raw.showTitle) : undefined);
        const parentIndex = meta.parentIndex ?? raw.parentIndex ?? meta.seasonNumber ?? raw.seasonNumber;
        const index = meta.index ?? raw.index ?? meta.episodeNumber ?? raw.episodeNumber;

        // #954 : seule une date de lecture prouve l'heure ; createdAt/updatedAt/addedAt ou « maintenant » ne sont qu'un repli.
        const provenViewed = pickPlexProvenViewedAt(entry, meta, raw);
        const rawViewed = provenViewed || raw.createdAt || raw.updatedAt || meta.updatedAt || meta.addedAt || Date.now();
        const viewedTimestamp = rawViewed ? (Number(rawViewed) < 10000000000 ? Number(rawViewed) * 1000 : Number(rawViewed)) : Date.now();
        const sourceIdentity = getStrongPlexSourceIdentity({ ...meta, serverId: entry.serverId });

        if (!title && !grandparentTitle && !sourceIdentity) continue;

        // Extract item year (also check originallyAvailableAt or title string like 'Cinderella (2015)' if year property missing)
        let itemYear = meta.year || raw.year || meta.parentYear || meta.grandparentYear ? Number(meta.year || raw.year || meta.parentYear || meta.grandparentYear) : undefined;
        if (!itemYear && (meta.originallyAvailableAt || raw.originallyAvailableAt || meta.premiered || raw.premiered)) {
          const dateStr = String(meta.originallyAvailableAt || raw.originallyAvailableAt || meta.premiered || raw.premiered);
          const m = dateStr.match(/^(\d{4})/);
          if (m) itemYear = Number(m[1]);
        }
        if (!itemYear) {
          const matchYear = (title || '').match(/\((\d{4})\)/);
          if (matchYear) itemYear = Number(matchYear[1]);
        }

        if (delta && normalizedSince && viewedTimestamp <= normalizedSince) continue;

        normalizedHistory.push({
          type,
          title,
          grandparentTitle,
          parentTitle: meta.parentTitle || raw.parentTitle,
          parentIndex: parentIndex !== undefined ? Number(parentIndex) : undefined,
          index: index !== undefined ? Number(index) : undefined,
          viewedAt: viewedTimestamp,
          viewedAtKnown: Boolean(provenViewed),
          year: itemYear,
          guid: meta.guid || raw.guid,
          grandparentGuid: meta.grandparentGuid || raw.grandparentGuid,
          grandparentGuids: meta.grandparentGuids || raw.grandparentGuids,
          parentGuid: meta.parentGuid || raw.parentGuid,
          grandparentKey: meta.grandparentKey || raw.grandparentKey,
          parentKey: meta.parentKey || raw.parentKey,
          grandparentRatingKey: meta.grandparentRatingKey || raw.grandparentRatingKey,
          Guid: meta.Guid || raw.Guid,
          guids: meta.guids || raw.guids,
          ratingKey: meta.ratingKey || raw.ratingKey,
          key: meta.key || raw.key,
          metadataKey: meta.metadataKey || meta.metadata_key || raw.metadataKey || raw.metadata_key,
          metadataItemID: meta.metadataItemID || meta.metadataItemId || raw.metadataItemID || raw.metadataItemId,
          historyKey: meta.historyKey || raw.historyKey,
          librarySectionID: meta.librarySectionID || raw.librarySectionID,
          thumb: meta.thumb || raw.thumb,
          art: meta.art || raw.art,
          grandparentThumb: meta.grandparentThumb || raw.grandparentThumb,
          grandparentArt: meta.grandparentArt || raw.grandparentArt,
          serverId: entry.serverId,
          serverName: entry.serverName || source,
          sourceKind: entry.sourceKind || 'unknown',
          ...(entry.datingOnly === true ? { datingOnly: true } : {}),
          availableOnServer: entry.availableOnServer === true,
          sourceIdentity,
          source
        });
      }

      normalizedHistory.sort((a, b) => b.viewedAt - a.viewedAt);

      // Normaliser la Watchlist sans fusion par titre/année.
      const normalizedWatchlist: any[] = [];
      for (const rawItem of rawWatchlistItems) {
        const meta = unwrapPlexMediaItem(rawItem);
        const rawType = (meta.type || rawItem.type || '').toLowerCase();
        const type = (rawType === 'show' || rawType === 'series' || rawType === 'tv') ? 'show' : 'movie';
        const title = meta.title || rawItem.title || meta.name || '';
        const sourceIdentity = getStrongPlexSourceIdentity(meta);
        if (!title && !sourceIdentity) continue;

        let wlYear = meta.year || rawItem.year ? Number(meta.year || rawItem.year) : undefined;
        if (!wlYear) {
          const matchYear = title.match(/\((\d{4})\)/);
          if (matchYear) wlYear = Number(matchYear[1]);
        }

        normalizedWatchlist.push({
          type,
          title,
          year: wlYear,
          guid: meta.guid || rawItem.guid,
          grandparentGuid: meta.grandparentGuid || rawItem.grandparentGuid,
          parentGuid: meta.parentGuid || rawItem.parentGuid,
          Guid: meta.Guid || rawItem.Guid,
          guids: meta.guids || rawItem.guids,
          ratingKey: meta.ratingKey || rawItem.ratingKey,
          key: meta.key || rawItem.key,
          metadataKey: meta.metadataKey || meta.metadata_key || rawItem.metadataKey || rawItem.metadata_key,
          addedAt: meta.addedAt || rawItem.addedAt || null,
          sourceIdentity
        });
      }

      const normalizedLibraryAvailability: Array<Record<string, unknown>> = [];
      const availabilitySeen = new Set<string>();
      for (const entry of libraryAvailabilityItems) {
        const meta = unwrapPlexMediaItem(entry.raw || {});
        const rawType = String(meta.type || '').toLowerCase();
        const mediaType = rawType === 'show' || rawType === 'series' ? 'tv' : rawType === 'movie' ? 'movie' : null;
        if (!mediaType) continue;

        const ids = extractPlexExternalIds(meta);
        if (!ids.tmdbId) continue;
        const ratingKey = getPlexMetadataLookupKey(meta);
        if (!ratingKey || !entry.serverId) continue;

        // Le client ne conserve qu'une destination Plex par média TMDB. Éviter de
        // renvoyer le même média une fois par serveur réduit fortement le payload
        // des bibliothèques partagées sans introduire de rapprochement par titre.
        const availabilityKey = `${mediaType}:${ids.tmdbId}`;
        if (availabilitySeen.has(availabilityKey)) continue;
        availabilitySeen.add(availabilityKey);

        normalizedLibraryAvailability.push({
          tmdbId: ids.tmdbId,
          mediaType,
          serverName: entry.serverName || 'Plex',
          serverId: entry.serverId,
          ratingKey
        });
      }

      const allNormalizedLibraryWatchStates = delta ? [] : mergePlexLibraryWatchStates(libraryWatchStateItems);
      const supportsSafeUnwatch = supportsPlexOwnedUnwatch(req.get('X-Plex-Version'));
      const normalizedLibraryWatchStates = supportsSafeUnwatch
        ? allNormalizedLibraryWatchStates
        : allNormalizedLibraryWatchStates.filter(state => state.watched !== false);

      const stats = {
        ...sourceStats,
        rawItems: allRawItems.length,
        normalizedHistoryItems: normalizedHistory.length,
        availabilitySeedItems: normalizedLibraryAvailability.length,
        watchlistCollectionSucceeded,
        watchlistCollectionComplete
      };
      const integrity = {
        collectionComplete: incompleteSources.size === 0,
        watchlistCollectionComplete,
        libraryInventoryScanSucceeded: sourceStats.libraryInventoryScanSucceeded,
        libraryInventoryScanComplete: sourceStats.libraryInventoryScanComplete,
        incompleteSources: [...incompleteSources],
        syncedServers,
        skippedServers
      };

      console.log(`[Plex Sync] Returning ${normalizedHistory.length} history items, ${normalizedWatchlist.length} watchlist items and ${normalizedLibraryAvailability.length} availability item(s).`);
      console.log(
        `[Plex Sync] Serveurs synchronisés: ${syncedServers.map((server) => server.name).join(', ') || 'aucun'}; ` +
        `ignorés: ${skippedServers.map((server) => `${server.name} (${server.reason})`).join(', ') || 'aucun'}.`
      );
      if (!integrity.collectionComplete) {
        console.warn(`[Plex Sync] Collecte incomplète, curseur non validable : ${integrity.incompleteSources.join(', ')}`);
        emitOperationalEvent({
          code: 'PLEX_SYNC_PARTIAL',
          context: {
            mode: delta ? 'delta' : 'full',
            incompleteSourceCount: integrity.incompleteSources.length
          },
          domain: 'plex',
          level: 'warn'
        });
      }

      return res.status(200).json({
        history: normalizedHistory,
        watchlist: normalizedWatchlist,
        libraryAvailability: normalizedLibraryAvailability,
        libraryWatchStates: normalizedLibraryWatchStates,
        stats,
        integrity,
        visitedSources,
        totalFound: normalizedHistory.length + normalizedWatchlist.length,
        cursor: syncCursor
      });
    } catch (err: unknown) {
      console.error('[Plex Sync Error]', err);
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur lors de la synchronisation de l\'historique Plex' });
    }
  });

  // Test de connexion C411 pour l'utilisateur authentifié
  app.post('/api/c411/test', requireAuth, rateLimit('c411-test', 12, 60_000), async (req: AuthRequest, res) => {
    try {
      const userId = req.user?.uid;
      if (!userId) {
        return res.status(401).json({ success: false, error: 'Utilisateur non authentifie' });
      }

      const submittedApiKey =
        typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
      if (submittedApiKey.length > 512) {
        return res.status(400).json({ success: false, error: 'Cle API C411 invalide' });
      }

      let apiKey = submittedApiKey;
      if (!apiKey) {
        const configSnapshot = await adminDb
          .doc(`users/${userId}/settings/downloadConfig`)
          .get();
        apiKey = readDownloadConfigSecret(userId, configSnapshot, 'c411ApiKey');
      }

      if (!apiKey) {
        return res.status(400).json({
          success: false,
          error: 'Cle API C411 non configuree pour cet utilisateur'
        });
      }

      const response = await fetch(
        'https://c411.org/api/torrents?name=matrix&category=1',
        {
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Accept': 'application/json',
            'User-Agent': 'SeenIt-App',
            'Referer': 'https://c411.org/torrents'
          },
          signal: AbortSignal.timeout(8000)
        }
      );

      if (response.status === 401 || response.status === 403) {
        return res.status(401).json({
          success: false,
          error: 'Cle API C411 refusee'
        });
      }

      if (!response.ok) {
        return res.status(502).json({
          success: false,
          error: `C411 a retourne le statut ${response.status}`
        });
      }

      return res.json({
        success: true,
        message: 'Connexion C411 reussie !'
      });
    } catch (error: unknown) {
      const errorCode = operationalErrorCode(error, 'C411_TEST_FAILED');
      emitOperationalEvent({
        code: 'DOWNLOAD_C411_FAILED',
        context: { action: 'test', errorCode },
        domain: 'downloads',
        level: 'warn'
      });
      return res.status(502).json({
        success: false,
        error: errorCode === 'TimeoutError'
          ? 'C411 ne repond pas dans le delai imparti'
          : 'Impossible de tester la connexion C411'
      });
    }
  });

  // C411 Tracker API proxy
  app.post('/api/c411/search', requireAuth, rateLimit('c411-search', 30, 60_000), async (req: AuthRequest, res) => {
    try {
      const query = (typeof req.body?.query === 'string' ? req.body.query : '').trim();
      const mediaType = req.body?.mediaType === 'movie' || req.body?.mediaType === 'tv'
        ? req.body.mediaType
        : undefined;
      const year = /^\d{4}$/.test(String(req.body?.year || '')) ? String(req.body.year) : undefined;
      const userId = req.user?.uid;
      if (!userId) {
        return res.status(401).json({ error: 'Utilisateur non authentifie', torrents: [] });
      }

      const configSnapshot = await adminDb
        .doc(`users/${userId}/settings/downloadConfig`)
        .get();
      const apiKey = readDownloadConfigSecret(userId, configSnapshot, 'c411ApiKey');

      if (!query) {
        return res.json({ torrents: [] });
      }
      if (!apiKey) {
        return res.status(400).json({
          error: 'Cle API C411 non configuree pour cet utilisateur',
          torrents: []
        });
      }

      // Nettoyage de la recherche pour C411
      const searchParams = buildC411SearchParams(query, mediaType, year);
      const effectiveQuery = searchParams.get('name') || query;
      const searchAbortController = new AbortController();
      req.once('aborted', () => searchAbortController.abort());
      const c411Signal = () => AbortSignal.any([
        searchAbortController.signal,
        AbortSignal.timeout(8000)
      ]);

      const torrents = await fetchC411Torrents({ apiKey, query: effectiveQuery, searchParams, signal: c411Signal });

      return res.json({ torrents });
    } catch (error: unknown) {
      const errorCode = operationalErrorCode(error, 'C411_SEARCH_FAILED');
      emitOperationalEvent({
        code: 'DOWNLOAD_C411_FAILED',
        context: { action: 'search', errorCode },
        domain: 'downloads',
        level: 'warn'
      });
      const timedOut = errorCode === 'TimeoutError' || errorCode === 'AbortError';
      return res.status(timedOut ? 504 : 502).json({
        error: timedOut
          ? 'C411 ne répond pas dans le délai imparti.'
          : 'La recherche C411 est momentanément indisponible.',
        torrents: []
      });
    }
  });

  // SEENIT-C411-004 (#900) — Top C411 d'Explorer : réglage Téléchargements et clé relus pour l'UID authentifié,
  // clé jamais renvoyée ; une panne n'est jamais un classement vide.
  // Page par page au défilement (retour terrain du 08/11) ; une page déjà lue pour la même clé est servie depuis
  // un cache de 5 minutes (empreinte de la clé, jamais la clé elle-même).
  const c411TopIdentityCache = new Map<string, C411TmdbIdentity | null>();
  const c411TopPageCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof fetchC411TopPage>> }>();
  app.post('/api/c411/top', requireAuth, rateLimit('c411-top', 20, 60_000), async (req: AuthRequest, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const scope = req.body?.scope ?? 'videos';
    if (!isC411TopScope(scope)) return res.status(400).json({ code: 'INVALID_SCOPE', error: 'Périmètre inconnu.' });
    const page = Number(req.body?.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 12) return res.status(400).json({ code: 'INVALID_PAGE', error: 'Page inconnue.' });
    const userId = req.user?.uid;
    if (!userId) return res.status(401).json({ code: 'UNAUTHENTICATED', error: 'Utilisateur non authentifié.' });
    try {
      const configSnapshot = await adminDb.doc(`users/${userId}/settings/downloadConfig`).get();
      if (configSnapshot.get('downloadsEnabled') !== true) return res.status(403).json({ code: 'DOWNLOADS_DISABLED', error: 'Téléchargements désactivés.' });
      const apiKey = readDownloadConfigSecret(userId, configSnapshot, 'c411ApiKey');
      if (!apiKey) return res.status(409).json({ code: 'C411_NOT_CONFIGURED', error: 'Clé C411 à configurer.' });
      const controller = new AbortController();
      req.once('aborted', () => controller.abort());
      const deadline = AbortSignal.timeout(12_000);
      const cacheKey = `${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}:${scope}:${page}`;
      const cached = c411TopPageCache.get(cacheKey);
      const top = cached && Date.now() - cached.at < 5 * 60_000 ? cached.value
        : await fetchC411TopPage({ apiKey, scope, page, signal: () => AbortSignal.any([controller.signal, deadline]), identityCache: c411TopIdentityCache });
      if (!cached || cached.value !== top) {
        if (c411TopPageCache.size >= 200) c411TopPageCache.delete(c411TopPageCache.keys().next().value as string);
        c411TopPageCache.set(cacheKey, { at: Date.now(), value: top });
      }
      return res.json({ scope, page, items: top.entries, unresolved: top.unresolved, scanned: top.scanned, hasMore: top.hasMore });
    } catch (error: unknown) {
      const errorCode = error instanceof C411TopError ? error.code : operationalErrorCode(error, 'C411_TOP_FAILED');
      emitOperationalEvent({ code: 'DOWNLOAD_C411_FAILED', context: { action: 'top', errorCode }, domain: 'downloads', level: 'warn' });
      if (error instanceof C411TopError) {
        if (error.code === 'C411_RATE_LIMITED') {
          if (error.retryAfter) res.setHeader('Retry-After', error.retryAfter);
          return res.status(429).json({ code: error.code, error: error.message });
        }
        return res.status(502).json({ code: error.code, error: error.message });
      }
      const timedOut = errorCode === 'TimeoutError' || errorCode === 'AbortError';
      return res.status(timedOut ? 504 : 502).json({ code: timedOut ? 'C411_TIMEOUT' : 'C411_UNAVAILABLE', error: timedOut ? 'C411 ne répond pas dans le délai imparti.' : 'Le classement C411 est momentanément indisponible.' });
    }
  });

  app.post(
    '/api/diagnostics/client-signals',
    requireAuth,
    rateLimit('client-operational-signals', 4, 60 * 60_000),
    (req: AuthRequest, res) => {
      const signals = normalizeClientOperationalSignalBatch(req.body);
      if (!signals) return res.status(400).json({ error: 'Lot de diagnostics invalide.' });
      for (const signal of signals) {
        const metadata = CLIENT_OPERATIONAL_SIGNAL_METADATA[signal.code];
        emitOperationalEvent({
          code: signal.code,
          context: { count: signal.count },
          domain: metadata.domain,
          level: 'warn'
        });
      }
      return res.status(204).end();
    }
  );

  app.post(
    '/api/diagnostics/plex-availability',
    requireAuth,
    rateLimit('plex-availability-diagnostics', 10, 60 * 60_000),
    (req: AuthRequest, res) => {
      const events = normalizePlexAvailabilityTraceBatch(req.body);
      if (!events) return res.status(400).json({ error: 'Lot de diagnostics Plex invalide.' });
      const warningOutcomes = new Set([
        'fcm_failed', 'missing_exhausted', 'uid_mismatch', 'invalid_payload',
        'not_available_exhausted', 'error_exhausted', 'disabled', 'security_error'
      ]);
      for (const event of events) {
        emitOperationalEvent({
          code: 'PLEX_AVAILABILITY_TRACE',
          context: {
            stage: event.stage,
            outcome: event.outcome,
            attempt: event.attempt,
            count: 1
          },
          domain: 'notifications',
          level: warningOutcomes.has(event.outcome) ? 'warn' : 'info'
        }, undefined, {
          correlationId: event.traceId,
          now: new Date(event.timestamp)
        });
      }
      return res.status(204).end();
    }
  );

  app.get("/api/health", backendHealthHandler);

  app.post('/api/releases/notify', rateLimit('release-notification', 30, 60_000), async (req, res) => {
    const result = await processReleaseUpdateNotificationRequest(req.body, {
      githubToken: process.env.GITHUB_PAT || ''
    });
    if (result.status === 204) return res.status(204).end();

    const body = result.body || { success: false, error: 'release_notification_failed' };
    if (result.status < 400 && typeof body.version === 'string') {
      console.log(
        `[ReleaseUpdatePush] v${body.version}: ${Number(body.sent || 0)} envoyée(s), ` +
        `${Number(body.alreadySent || 0)} déjà traitée(s), ${Number(body.invalid || 0)} token(s) invalide(s).`
      );
    } else if (isReleaseUpdatePushFailure(result.status, body.error)) {
      emitOperationalEvent({
        code: 'RELEASE_UPDATE_PUSH_FAILED',
        context: {
          status: result.status,
          errorCode: String(body.error || 'RELEASE_PUSH_FAILED')
        },
        domain: 'release',
        level: 'warn'
      });
    }
    return res.status(result.status).json(body);
  });

  // Dépôt privé (01/12/2026) : l'APK ne se télécharge plus sans jeton depuis GitHub. Le backend
  // résout, avec son GITHUB_PAT, l'URL signée éphémère de l'APK de la dernière release et y redirige.
  app.get('/api/update/apk/:version', rateLimit('update-apk', 20, 60_000), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const location = await resolveLatestApkDownloadLocation(String(req.params.version || ''), {
        githubToken: process.env.GITHUB_PAT || ''
      });
      return res.redirect(302, location);
    } catch (error: unknown) {
      const status = error instanceof GithubReleaseAssetError ? error.status : 502;
      const code = error instanceof GithubReleaseAssetError ? error.code : 'apk_download_failed';
      if (status >= 500) {
        emitOperationalEvent({
          code: 'UPDATE_CHECK_BACKEND_FAILED',
          context: { errorCode: `apk_${code}` },
          domain: 'release',
          level: 'warn'
        });
      }
      return res.status(status).json({ error: code });
    }
  });

  // Dépôt privé (01/12/2026) : l'historique des releases (Nouveautés) n'est plus lisible sans jeton.
  app.get('/api/update/releases', rateLimit('update-releases', 60, 60_000), async (req, res) => {
    const page = Number(req.query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10) {
      return res.status(400).json({ error: 'invalid_page' });
    }
    try {
      const token = process.env.GITHUB_PAT || '';
      const response = await fetch(`https://api.github.com/repos/julfou7/seenit-app/releases?per_page=100&page=${page}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'SeenIt-Backend',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      });
      if (!response.ok) throw new Error(`GitHub API returned ${response.status}`);
      res.setHeader('Cache-Control', 'public, max-age=300');
      const releases = await response.json();
      // Le filtrage peut raccourcir la page : l'APK sait ainsi s'il reste une page suivante.
      res.setHeader('Access-Control-Expose-Headers', 'X-SeenIt-Releases-Page-Full');
      res.setHeader('X-SeenIt-Releases-Page-Full', Array.isArray(releases) && releases.length >= 100 ? '1' : '0');
      return res.json(toPublicReleaseList(releases));
    } catch (error: unknown) {
      emitOperationalEvent({
        code: 'UPDATE_CHECK_BACKEND_FAILED',
        context: { errorCode: operationalErrorCode(error, 'RELEASE_HISTORY_FAILED') },
        domain: 'release',
        level: 'warn'
      });
      return res.status(502).json({ error: 'release_history_unavailable' });
    }
  });

  app.get('/api/update', async (req, res) => {
    try {
      const token = process.env.GITHUB_PAT || '';
      const repo = 'julfou7/seenit-app';
      const headers: Record<string, string> = {
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'SeenIt-Backend'
      };
      if (token) {
        headers['Authorization'] = `token ${token}`;
      }
      const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers
      });

      if (!response.ok) {
        throw new Error(`GitHub API returned ${response.status}`);
      }

      const data = await response.json();
      res.json(data);
    } catch (error: unknown) {
      emitOperationalEvent({
        code: 'UPDATE_CHECK_BACKEND_FAILED',
        context: { errorCode: operationalErrorCode(error, 'UPDATE_CHECK_FAILED') },
        domain: 'release',
        level: 'warn'
      });
      const message = error instanceof Error ? error.message : 'Update check failed';
      res.status(500).json({ error: message });
    }
  });

  // Proxy pour les requêtes vers les services tiers (Sonarr, Radarr, qBittorrent, etc.) en mode Web
  app.post('/api/service-proxy', requireAuth, rateLimit('service-proxy', 180, 60_000), async (req: AuthRequest, res) => {
    try {
      const { targetUrl, method = 'GET', headers = {}, body } = req.body;
      if (!targetUrl) {
        return res.status(400).json({ error: 'targetUrl requis' });
      }

      const normalizedMethod = String(method).toUpperCase();
      const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
      if (!allowedMethods.has(normalizedMethod)) {
        return res.status(400).json({ error: 'Methode HTTP non autorisee' });
      }
      if (!isAllowedServiceProxyPath(targetUrl, normalizedMethod)) {
        return res.status(403).json({ error: 'Chemin de service non autorise' });
      }

      await validateOutboundUrl(targetUrl);

      // Dériver Origin et Referer automatiquement pour qBittorrent et autres services avec vérification CSRF / Host
      const sanitizedHeaders = sanitizeProxyHeaders(headers);
      let origin = sanitizedHeaders['Origin'] || sanitizedHeaders['origin'];
      let referer = sanitizedHeaders['Referer'] || sanitizedHeaders['referer'];
      try {
        const parsedUrl = new URL(targetUrl);
        if (!origin) origin = parsedUrl.origin;
        if (!referer) referer = `${parsedUrl.origin}/`;
      } catch {}

      const cleanHeaders: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 SeenIt/1.0',
        ...sanitizedHeaders
      };
      if (origin && !cleanHeaders['Origin'] && !cleanHeaders['origin']) cleanHeaders['Origin'] = origin;
      if (referer && !cleanHeaders['Referer'] && !cleanHeaders['referer']) cleanHeaders['Referer'] = referer;

      const requestId = String(
        cleanHeaders['X-SeenIt-Request-Id']
        || cleanHeaders['x-seenit-request-id']
        || ''
      ).trim();
      const mutationCacheKey = normalizedMethod === 'POST' && requestId && req.user?.uid
        ? `${req.user.uid}:${normalizedMethod}:${targetUrl}:${requestId}`
        : null;
      const fetchOptions: RequestInit & { headers: Record<string, string> } = {
        method: normalizedMethod,
        headers: cleanHeaders,
        signal: AbortSignal.timeout(downloadServiceTimeoutMs(normalizedMethod, targetUrl))
      };

      if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD' && body !== undefined && body !== null) {
        fetchOptions.body = typeof body === 'string' ? body : JSON.stringify(body);
        if (!fetchOptions.headers['Content-Type'] && !fetchOptions.headers['content-type'] && typeof body !== 'string') {
          fetchOptions.headers['Content-Type'] = 'application/json';
        }
      }

      const performRequest = async (): Promise<Record<string, unknown>> => {
        const response = await secureServerFetch(targetUrl, fetchOptions);
        const text = await response.text();
        let data: unknown = text;
        try {
          data = JSON.parse(text);
        } catch {}

        const responseHeaders: Record<string, string> = {};
        const contentType = response.headers.get('content-type');
        if (contentType) responseHeaders['content-type'] = contentType;
        const setCookie = response.headers.get('set-cookie');
        return {
          status: response.status,
          ok: response.ok,
          data,
          headers: responseHeaders,
          cookie: setCookie
        };
      };

      let responsePayload: Record<string, unknown>;
      if (mutationCacheKey) {
        responsePayload = await executeIdempotentMutation({
          key: mutationCacheKey,
          cache: proxyMutationCache,
          inFlight: proxyMutationsInFlight,
          operation: performRequest,
          ttlMs: 10 * 60_000
        });
      } else {
        responsePayload = await performRequest();
      }
      res.status(200).json(responsePayload);
    } catch (err: unknown) {
      const errorName = err instanceof Error ? err.name : '';
      const errorMessage = err instanceof Error ? err.message : String(err);
      const timedOut = errorName === 'TimeoutError' || errorMessage.includes('aborted') || errorMessage.includes('timeout');
      emitOperationalEvent({
        code: 'DOWNLOAD_SERVICE_PROXY_FAILED',
        context: { errorCode: timedOut ? 'TIMEOUT' : operationalErrorCode(err, 'PROXY_FETCH_ERROR') },
        domain: 'downloads',
        level: 'warn'
      });
      if (timedOut) {
        return res.status(200).json({
          status: 504,
          ok: false,
          error: 'TIMEOUT',
          message: 'Délai d\'attente dépassé (timeout) pour joindre le service cible.'
        });
      }
      res.status(200).json({
        status: 500,
        ok: false,
        error: 'PROXY_FETCH_ERROR',
        message: errorMessage || 'Erreur lors de la requête proxy'
      });
    }
  });

  const getPublicAppBaseUrl = (req: Request) => (
    process.env.PUBLIC_APP_URL?.trim()
    || (process.env.NODE_ENV === 'production' ? 'https://seenit.cloud.run' : '')
    || `${req.protocol}://${req.get('host')}`
  ).replace(/\/+$/, '');

  app.post('/api/devices/register', requireAuth, rateLimit('device-register', 20, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    const installationId = typeof req.body?.installationId === 'string' ? req.body.installationId.trim() : '';
    const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';
    const platform = req.body?.platform === 'android' ? 'android' : 'web';
    const plexAvailabilityBackgroundV1 = supportsPlexAvailabilityBackgroundV1(
      platform,
      req.body?.capabilities
    );
    if (!uid || !/^[a-zA-Z0-9_-]{16,128}$/.test(installationId) || fcmToken.length < 20 || fcmToken.length > 4096) {
      return res.status(400).json({ error: 'Installation ou token de notification invalide' });
    }

    const installationHash = hashDownloadSecret(installationId);
    const bindingRef = adminDb.doc(`notificationInstallations/${installationHash}`);
    const deviceRef = adminDb.doc(`users/${uid}/devices/${installationHash}`);
    await adminDb.runTransaction(async transaction => {
      const previous = await transaction.get(bindingRef);
      const previousUid = previous.get('uid');
      if (previousUid && previousUid !== uid) {
        transaction.delete(adminDb.doc(`users/${String(previousUid)}/devices/${installationHash}`));
      }
      transaction.set(deviceRef, {
        fcmToken,
        platform,
        ownerUid: uid,
        installationHash,
        plexAvailabilityBackgroundV1,
        updatedAt: new Date()
      }, { merge: true });
      transaction.set(bindingRef, { uid, updatedAt: new Date() });
    });
    return res.json({ success: true, deviceId: installationHash });
  });

  app.delete('/api/devices/:installationId', requireAuth, rateLimit('device-revoke', 20, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    const installationId = String(req.params.installationId || '').trim();
    if (!uid || !/^[a-zA-Z0-9_-]{16,128}$/.test(installationId)) {
      return res.status(400).json({ error: 'Installation invalide' });
    }
    const installationHash = hashDownloadSecret(installationId);
    const bindingRef = adminDb.doc(`notificationInstallations/${installationHash}`);
    await adminDb.runTransaction(async transaction => {
      const binding = await transaction.get(bindingRef);
      if (binding.get('uid') === uid) transaction.delete(bindingRef);
      transaction.delete(adminDb.doc(`users/${uid}/devices/${installationHash}`));
    });
    return res.json({ success: true });
  });

  // SEENIT-SECURITY-006 : secrets de `settings/downloadConfig` scellés par compte (AES-256-GCM, clé Secret Manager).
  const SETTINGS_ENCRYPTION_KEY = loadSettingsEncryptionKey(process.env.SETTINGS_ENCRYPTION_KEY);
  const downloadConfigSecretAad = (uid: string, field: DownloadConfigSecretField) => settingsSecretAad(uid, 'downloadConfig', field);

  app.get('/api/settings/download-config/secrets', requireAuth, rateLimit('download-secrets-read', 30, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    if (!SETTINGS_ENCRYPTION_KEY) return res.status(503).json({ code: 'SECRETS_UNAVAILABLE', error: 'Chiffrement des réglages indisponible' });
    const configRef = adminDb.doc(`users/${uid}/settings/downloadConfig`);
    // Lecture et migration dans une même transaction : une valeur modifiée entre-temps n'est jamais écrasée.
    const values = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(configRef);
      const revealed: Partial<Record<DownloadConfigSecretField, string>> = {};
      const unreadable: DownloadConfigSecretField[] = [];
      const migration: Partial<Record<DownloadConfigSecretField, string>> = {};
      for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) {
        const stored = snapshot.get(field);
        const plaintext = readStoredSettingsSecret(SETTINGS_ENCRYPTION_KEY, downloadConfigSecretAad(uid, field), stored);
        // Un chiffré illisible n'est jamais présenté comme « non configuré » : le client ne doit pas l'écraser.
        if (plaintext === null) unreadable.push(field);
        else revealed[field] = plaintext;
        // Une valeur héritée en clair est scellée à la première lecture.
        if (typeof stored === 'string' && stored.trim() && !isSealedSettingsSecret(stored) && plaintext) {
          migration[field] = sealSettingsSecret(SETTINGS_ENCRYPTION_KEY, downloadConfigSecretAad(uid, field), plaintext);
        }
      }
      if (Object.keys(migration).length > 0) transaction.set(configRef, migration, { merge: true });
      return { revealed, unreadable };
    });
    // Valeurs en clair : jamais conservées par un cache HTTP (URL identique pour tous les comptes).
    res.set('Cache-Control', 'private, no-store');
    return res.json({ values: values.revealed, unreadable: values.unreadable });
  });

  app.put('/api/settings/download-config/secrets', requireAuth, rateLimit('download-secrets-write', 30, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    if (!SETTINGS_ENCRYPTION_KEY) return res.status(503).json({ code: 'SECRETS_UNAVAILABLE', error: 'Chiffrement des réglages indisponible' });
    const input: unknown = req.body?.values;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return res.status(400).json({ error: 'Valeurs invalides' });
    const update: Partial<Record<DownloadConfigSecretField, string>> = {};
    for (const field of DOWNLOAD_CONFIG_SECRET_FIELDS) {
      const raw: unknown = (input as Record<string, unknown>)[field];
      if (raw === undefined) continue;
      if (typeof raw !== 'string' || raw.length > 1024) return res.status(400).json({ error: `Valeur invalide : ${field}` });
      const plaintext = raw.trim();
      update[field] = plaintext ? sealSettingsSecret(SETTINGS_ENCRYPTION_KEY, downloadConfigSecretAad(uid, field), plaintext) : '';
    }
    if (Object.keys(update).length > 0) await adminDb.doc(`users/${uid}/settings/downloadConfig`).set(update, { merge: true });
    return res.json({ success: true });
  });

  // SEENIT-SECURITY-007 (#1164) : jeton Plex scellé par compte, avec une empreinte non secrète pour la révocation.
  const plexTokenAad = (uid: string) => settingsSecretAad(uid, 'plex', 'authToken');

  app.get('/api/settings/plex/token', requireAuth, rateLimit('plex-token-read', 30, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    if (!SETTINGS_ENCRYPTION_KEY) return res.status(503).json({ code: 'SECRETS_UNAVAILABLE', error: 'Chiffrement des réglages indisponible' });
    const plexRef = adminDb.doc(`users/${uid}/settings/plex`);
    const result = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(plexRef);
      const stored = snapshot.get('authToken');
      const plaintext = readStoredSettingsSecret(SETTINGS_ENCRYPTION_KEY, plexTokenAad(uid), stored);
      if (plaintext === null) return null;
      const username = snapshot.get('username');
      // Un jeton hérité en clair (ou sans empreinte) est scellé à la première lecture, dans la même transaction.
      if (plaintext && (!isSealedSettingsSecret(stored) || snapshot.get('authTokenId') !== plexTokenFingerprint(plaintext))) {
        transaction.set(plexRef, {
          authToken: isSealedSettingsSecret(stored) ? stored : sealSettingsSecret(SETTINGS_ENCRYPTION_KEY, plexTokenAad(uid), plaintext),
          authTokenId: plexTokenFingerprint(plaintext)
        }, { merge: true });
      }
      return { authToken: plaintext, username: typeof username === 'string' ? username : '' };
    });
    res.set('Cache-Control', 'private, no-store');
    if (!result) return res.status(409).json({ code: 'SECRET_UNREADABLE', error: 'Jeton Plex chiffré illisible' });
    return res.json(result);
  });

  app.put('/api/settings/plex/token', requireAuth, rateLimit('plex-token-write', 30, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    if (!SETTINGS_ENCRYPTION_KEY) return res.status(503).json({ code: 'SECRETS_UNAVAILABLE', error: 'Chiffrement des réglages indisponible' });
    const rawToken: unknown = req.body?.authToken;
    const rawUsername: unknown = req.body?.username ?? '';
    if (typeof rawToken !== 'string' || !rawToken.trim() || rawToken.length > 512) return res.status(400).json({ error: 'Jeton Plex invalide' });
    if (typeof rawUsername !== 'string' || rawUsername.length > 256) return res.status(400).json({ error: 'Nom Plex invalide' });
    const authToken = rawToken.trim();
    await adminDb.doc(`users/${uid}/settings/plex`).set({
      authToken: sealSettingsSecret(SETTINGS_ENCRYPTION_KEY, plexTokenAad(uid), authToken),
      authTokenId: plexTokenFingerprint(authToken),
      username: rawUsername.trim()
    }, { merge: true });
    return res.json({ success: true });
  });

  // SEENIT-SECURITY-008 (#1200) : compte Jellyfin. Le backend scelle le jeton et n'appelle jamais le serveur lui-même.
  const jellyfinTokenAad = (uid: string) => settingsSecretAad(uid, 'jellyfin', 'accessToken');

  app.get('/api/settings/jellyfin/token', requireAuth, rateLimit('jellyfin-token-read', 30, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    if (!SETTINGS_ENCRYPTION_KEY) return res.status(503).json({ code: 'SECRETS_UNAVAILABLE', error: 'Chiffrement des réglages indisponible' });
    const snapshot = await adminDb.doc(`users/${uid}/settings/jellyfin`).get();
    const stored: unknown = snapshot.get('accessToken');
    res.set('Cache-Control', 'private, no-store');
    if (!isSealedSettingsSecret(stored)) return res.status(404).json({ code: 'NOT_CONNECTED', error: 'Aucun compte Jellyfin associé' });
    const accessToken = readStoredSettingsSecret(SETTINGS_ENCRYPTION_KEY, jellyfinTokenAad(uid), stored);
    if (!accessToken) return res.status(409).json({ code: 'SECRET_UNREADABLE', error: 'Jeton Jellyfin chiffré illisible' });
    return res.json({ accessToken, accessTokenId: snapshot.get('accessTokenId') });
  });

  app.put('/api/settings/jellyfin/token', requireAuth, rateLimit('jellyfin-token-write', 30, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    if (!SETTINGS_ENCRYPTION_KEY) return res.status(503).json({ code: 'SECRETS_UNAVAILABLE', error: 'Chiffrement des réglages indisponible' });
    const account = parseJellyfinAccountInput(req.body);
    if (!account) return res.status(400).json({ error: 'Compte Jellyfin invalide' });
    const { accessToken, ...details } = account;
    // Remplacement complet : le curseur d'un ancien serveur ne s'applique pas au nouveau.
    await adminDb.doc(`users/${uid}/settings/jellyfin`).set({
      ...details,
      accessToken: sealSettingsSecret(SETTINGS_ENCRYPTION_KEY, jellyfinTokenAad(uid), accessToken),
      accessTokenId: plexTokenFingerprint(accessToken)
    });
    return res.json({ success: true });
  });

  const readDownloadConfigSecret = (uid: string, snapshot: { get: (field: string) => unknown }, field: DownloadConfigSecretField): string =>
    readStoredSettingsSecret(SETTINGS_ENCRYPTION_KEY, downloadConfigSecretAad(uid, field), snapshot.get(field)) ?? '';

  const ensurePersonalWebhookConfig = async (uid: string, rotate = false) => {
    // SEENIT-SECURITY-005 : le secret reste dans le document serveur de l'endpoint, jamais dans `settings`.
    const settingsRef = adminDb.doc(`users/${uid}/settings/downloadWebhooks`);
    let resolved: { endpointId: string; secret: string } | null = null;
    await adminDb.runTransaction(async transaction => {
      const currentSnapshot = await transaction.get(settingsRef);
      const current = currentSnapshot.data() || {};
      const currentEndpointRef = typeof current.endpointId === 'string' && current.endpointId
        ? adminDb.doc(`downloadWebhookEndpoints/${current.endpointId}`)
        : null;
      const currentEndpoint = currentEndpointRef ? await transaction.get(currentEndpointRef) : null;
      const plan = planPersonalWebhookConfig(uid, {
        settings: current,
        endpoint: currentEndpoint?.exists ? currentEndpoint.data() || {} : null
      }, rotate);

      if (plan.kind === 'reuse' && currentEndpointRef) {
        if (plan.migrateLegacySecret) {
          transaction.set(currentEndpointRef, { secret: plan.secret }, { merge: true });
          transaction.set(settingsRef, { secret: FieldValue.delete() }, { merge: true });
        }
        resolved = { endpointId: plan.endpointId, secret: plan.secret };
        return;
      }

      const endpointId = randomBytes(12).toString('base64url');
      const secret = randomBytes(32).toString('base64url');
      transaction.set(adminDb.doc(`downloadWebhookEndpoints/${endpointId}`), {
        uid,
        secretHash: hashDownloadSecret(secret),
        secret,
        createdAt: new Date()
      });
      transaction.set(settingsRef, { endpointId, secret: FieldValue.delete(), rotatedAt: new Date() }, { merge: true });
      // Le document settings est modifiable par le client : on ne supprime que l'endpoint de ce compte.
      if (currentEndpointRef && currentEndpoint?.exists && currentEndpoint.get('uid') === uid) {
        transaction.delete(currentEndpointRef);
      }
      resolved = { endpointId, secret };
    });
    if (!resolved) throw new Error('Configuration webhook introuvable');
    return resolved as { endpointId: string; secret: string };
  };

  app.get('/api/webhooks/config', requireAuth, rateLimit('webhook-config', 20, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifie' });
    const config = await ensurePersonalWebhookConfig(uid);
    const baseUrl = getPublicAppBaseUrl(req);
    res.set('Cache-Control', 'private, no-store');
    return res.json({
      ...config,
      headerName: WEBHOOK_SECRET_HEADER,
      sonarrUrl: `${baseUrl}/api/webhook/sonarr/${config.endpointId}`,
      radarrUrl: `${baseUrl}/api/webhook/radarr/${config.endpointId}`
    });
  });

  app.post('/api/downloads/failure-notification', requireAuth, rateLimit('download-failure-notification', 30, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    const result = await processDownloadFailureNotification(uid, req.body, async (ownerUid, notification, data) => {
      // Android affiche le FCM visible ; le SW Web reçoit un seul message data-only.
      await Promise.all([
        sendPushToUserDevices(ownerUid, notification, data, { platform: 'android' }),
        sendPushToUserDevices(ownerUid, null, { ...data, title: notification.title, body: notification.body }, { platform: 'web' })
      ]);
    });
    return res.status(result.accepted ? 200 : 400).json(result);
  });

  // SEENIT-SOCIAL-001 — Amis : graphe réciproque et cartes d'activité, lus par le seul backend.
  const friendsRoute = (handler: (uid: string, name: string, req: AuthRequest) => Promise<unknown>) => async (req: AuthRequest, res: Response, next: NextFunction) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifié' });
    try {
      return res.json(await handler(uid, friendDisplayName(req.user?.name), req));
    } catch (error) {
      if (error instanceof FriendError) return res.status(error.code === 'limit' ? 429 : 400).json({ error: error.message, code: error.code });
      // Le gestionnaire global journalise un événement opérationnel sans message ni identité.
      return next(error);
    }
  };
  app.get('/api/friends', requireAuth, rateLimit('friends-read', 30, 60_000), friendsRoute((uid, name, req) => getFriendsOverview(uid, name, req.user?.picture)));
  // Demandes, acceptations et recommandations préviennent l'ami par un push (retour du 03/12).
  // Comme l'échec de téléchargement : notification visible pour Android, data-only pour le Web, dont le service worker
  // affiche lui-même le push (sinon Firebase l'afficherait une seconde fois).
  const notifyFriend: FriendNotifier = (uid, notification, data) => Promise.all([
    sendPushToUserDevices(uid, notification, data, { platform: 'android' }),
    sendPushToUserDevices(uid, null, { ...data, title: notification.title, body: notification.body }, { platform: 'web' }),
  ]);
  app.post('/api/friends/request', requireAuth, rateLimit('friends-request', 10, 60_000), friendsRoute((uid, name, req) => requestFriend(uid, name, req.body?.code, notifyFriend, req.user?.picture)));
  app.post('/api/friends/accept', requireAuth, rateLimit('friends-write', 30, 60_000), friendsRoute((uid, _name, req) => acceptFriend(uid, req.body?.uid, notifyFriend)));
  app.post('/api/friends/recommend', requireAuth, rateLimit('friends-recommend', 20, 60_000), friendsRoute((uid, name, req) => recommendToFriend(uid, name, req.body, notifyFriend)));
  app.post('/api/friends/remove', requireAuth, rateLimit('friends-write', 30, 60_000), friendsRoute((uid, _name, req) => removeFriend(uid, req.body?.uid)));
  app.put('/api/friends/card', requireAuth, rateLimit('friends-card', 12, 60_000), friendsRoute((uid, name, req) => publishFriendCard(uid, name, req.body, req.user?.picture)));

  app.post('/api/webhooks/config/rotate', requireAuth, rateLimit('webhook-rotate', 5, 60_000), async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: 'Utilisateur non authentifie' });
    const config = await ensurePersonalWebhookConfig(uid, true);
    const baseUrl = getPublicAppBaseUrl(req);
    return res.json({
      ...config,
      headerName: WEBHOOK_SECRET_HEADER,
      sonarrUrl: `${baseUrl}/api/webhook/sonarr/${config.endpointId}`,
      radarrUrl: `${baseUrl}/api/webhook/radarr/${config.endpointId}`
    });
  });

  // Webhooks personnels : l'identifiant public est dans l'URL, le secret reste
  // exclusivement dans un en-tête afin de ne pas finir dans les journaux d'URL.
  app.post(
    '/api/webhook/:source(sonarr|radarr)/:endpointId',
    rateLimit('download-webhook', 90, 60_000, req => String(req.params.endpointId || req.ip || 'unknown')),
    async (req, res) => {
    try {
      const endpointId = String(req.params.endpointId || '');
      const endpoint = await adminDb.doc(`downloadWebhookEndpoints/${endpointId}`).get();
      const endpointData = endpoint.data();
      const providedSecret = typeof req.headers[WEBHOOK_SECRET_HEADER] === 'string'
        ? String(req.headers[WEBHOOK_SECRET_HEADER]).trim()
        : '';
      if (!endpoint.exists || !endpointData?.uid || !providedSecret || !downloadSecretMatches(String(endpointData.secretHash || ''), providedSecret)) {
        return res.status(401).json({ error: 'Webhook personnel invalide' });
      }

      const uid = String(endpointData.uid);
      const source = String(req.params.source);
      const payload = req.body || {};
      const eventType = payload.eventType || payload.event_type || 'Unknown';
      if (eventType === 'Test') {
        return res.json({ success: true, message: 'Test webhook reçu avec succès par SeenIt !' });
      }

      const presentation = buildDownloadWebhookPresentation(source as 'sonarr' | 'radarr', payload);
      const ownerUidHash = createHash('sha256').update(uid).digest('hex').slice(0, 16);
      const traceId = presentation.plexAvailabilityData ? randomUUID() : undefined;

      const {
        delivered,
        invalidTokensRemoved,
        plexCheckAttempted,
        plexCheckDelivered,
        plexCheckFailed
      } = await deliverDownloadWebhookPresentation({
        uid,
        ownerUidHash,
        presentation,
        sendPush: sendPushToUserDevices,
        resolveMedia: resolveDownloadNotificationMedia,
        traceId,
      });

      if (traceId) {
        const outcome = plexCheckAttempted === 0
          ? 'no_capable_device'
          : plexCheckDelivered > 0
            ? 'fcm_accepted'
            : 'fcm_failed';
        emitOperationalEvent({
          code: 'PLEX_AVAILABILITY_TRACE',
          context: {
            stage: 'dispatch',
            outcome,
            attempt: 0,
            count: plexCheckAttempted
          },
          domain: 'notifications',
          level: outcome === 'fcm_failed' ? 'warn' : 'info'
        }, undefined, { correlationId: traceId });
      }

      return res.json({
        success: true,
        eventType: presentation.eventType,
        delivered,
        invalidTokensRemoved,
        plexCheckAttempted,
        plexCheckDelivered,
        plexCheckFailed
      });
    } catch (err: unknown) {
      emitOperationalEvent({
        code: 'DOWNLOAD_WEBHOOK_FAILED',
        context: {
          source: String(req.params.source || 'unknown'),
          errorCode: operationalErrorCode(err, 'WEBHOOK_ERROR')
        },
        domain: 'downloads',
        level: 'warn'
      });
      res.status(500).json({ error: 'Impossible de traiter ce webhook.' });
    }
    }
  );

  // Une adresse /api inconnue répond 404 JSON, jamais la page de l'application.
  app.use('/api', apiNotFoundHandler);
  // Dernier garde API : toute erreur async qui échappe à une route devient une réponse JSON générique.
  app.use('/api', apiErrorMiddleware);

  app.get('/firebase-messaging-sw.js', (req, res) => {
    const filename = req.path.replace('/', '');
    applySeenItServiceWorkerHeaders(
      res,
      process.env.NODE_ENV === 'production' ? 'production' : 'development'
    );

    const distFilePath = path.join(process.cwd(), 'dist', filename);
    const publicFilePath = path.join(process.cwd(), 'public', filename);

    if (process.env.NODE_ENV === 'production' && fs.existsSync(distFilePath)) {
      res.sendFile(distFilePath);
    } else if (fs.existsSync(publicFilePath)) {
      res.sendFile(publicFilePath);
    } else if (fs.existsSync(distFilePath)) {
      res.sendFile(distFilePath);
    } else {
      res.status(404).type('text/plain').send('Service worker file not found');
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(createSeenItFrontendRouter(path.join(process.cwd(), "dist")));
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });

  startCronJobs();
}

void startServer().catch((error: unknown) => {
  emitOperationalEvent({
    code: 'BACKEND_STARTUP_FAILED',
    context: { errorCode: operationalErrorCode(error, 'StartupError') },
    domain: 'runtime',
    level: 'error'
  });
  process.exitCode = 1;
});
