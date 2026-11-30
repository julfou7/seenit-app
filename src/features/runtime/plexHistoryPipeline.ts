/**
 * SEENIT-PLEX-005 (#977) : chaîne de la synchro complète Plex appelée par la route `/api/plex/history`, hors de
 * `startServer` pour qu'un TNR la traverse avec des fournisseurs simulés : entrées du seul fil Activité → réconciliation
 * avec les bibliothèques → enrichissement → normalisation renvoyée à l'app. Aucun appel réseau ici : les lectures
 * provider et serveur sont injectées par la route.
 */
import {
  buildPlexParentShowIdentityItem,
  extractPlexExternalIds,
  getPlexMetadataLookupKey,
  getPlexParentShowMetadataLookupKey,
  getStrongPlexSourceIdentity,
  unwrapPlexMediaItem
} from '../plex/plexIdentity.ts';
import {
  attachPlexAccountEventIdentity,
  hydratePlexActivityEntry,
  isExcludedAccountHistoryEntry,
  pickPlexProvenViewedAt,
  reconcileAccountHistoryWithLibraries,
  type PlexActivityEvent
} from '../plex/plexAccountHistory.ts';
import { readExplicitPlexCurrentWatchState } from './plexAccountCurrentState.ts';

/** Élément Plex brut : forme ouverte, lue champ par champ. */
export type PlexRawItem = Record<string, unknown>;
/** Métadonnées renvoyées par Plex (provider ou serveur). */
export type PlexMetadata = Record<string, unknown>;
export interface PlexSyncEntry {
  raw: PlexRawItem; source: string; sourceKind: string; availableOnServer?: boolean; datingOnly?: boolean;
  accountActivityOnly?: boolean; serverName?: string; serverId?: string; serverUri?: string; serverToken?: string;
  accountCurrentWatched?: boolean | null; accountViewedAt?: unknown;
}

/** Retour v1.4.304 : visionnages connus du seul fil Activité, en datation seule (filtrés par bibliothèque ensuite). */
export function buildPlexAccountActivityEntries(items: readonly PlexRawItem[]): PlexSyncEntry[] {
  return items.map(raw => ({ raw, source: 'Plex Account Activity', sourceKind: 'account-history', datingOnly: true, accountActivityOnly: true }));
}

/**
 * #954 : un événement Account History en double d'un média VU dans une bibliothèque actuelle est retiré ; présent
 * mais non vu (serveur d'un ami), il reste la seule date de la lecture et ne sert qu'à dater un Vu connu.
 * Retour v1.4.304 : appelée même sans bibliothèque lue, pour écarter les entrées du seul fil Activité.
 * Retour v1.4.305 : une entrée du seul fil Activité reprend l'identité de bibliothèque de son GUID exact, sinon écartée.
 * Retour v1.4.306 : une ligne d'historique serveur sans identité reprend le GUID de la même lecture du compte.
 */
export function reconcilePlexFullSyncSources<T extends PlexSyncEntry>(
  entries: readonly T[],
  context: { libraryGuids: ReadonlySet<string>; libraryIdentityByGuid: ReadonlyMap<string, PlexRawItem>; activityEvents: readonly PlexActivityEvent[] }
): { entries: T[]; removed: number; datingOnly: number; activityDropped: number; identifiedByAccountEvent: number } {
  const reconciled = reconcileAccountHistoryWithLibraries(entries, context.libraryGuids);
  const out: T[] = [];
  let activityDropped = reconciled.activityDropped;
  for (const entry of reconciled.entries) {
    if (entry.accountActivityOnly !== true) { out.push(entry); continue; }
    const guid = typeof entry.raw?.guid === 'string' ? entry.raw.guid : '';
    const hydrated = hydratePlexActivityEntry(entry, context.libraryIdentityByGuid.get(guid));
    if (hydrated) out.push(hydrated);
    else activityDropped++;
  }
  const correlated = attachPlexAccountEventIdentity(out, context.activityEvents);
  return { entries: out, removed: reconciled.removed, datingOnly: reconciled.datingOnly, activityDropped, identifiedByAccountEvent: correlated.matched };
}

export interface PlexEnrichmentPorts {
  fetchProviderMetadata: (guid: unknown) => Promise<PlexMetadata | null>;
  fetchProviderUserState: (guid: unknown) => Promise<unknown>;
  fetchServerMetadata: (entry: PlexSyncEntry, ratingKey: unknown) => Promise<PlexMetadata | null>;
}

/**
 * 4. Enrichir les entrées dépourvues d'identifiant externe via leur ratingKey serveur.
 * Pour un épisode, les GUID de l'épisode ne suffisent pas : on récupère aussi
 * explicitement les identifiants de la série parente.
 */
export function createPlexHistoryEnricher({ fetchProviderMetadata, fetchProviderUserState, fetchServerMetadata }: PlexEnrichmentPorts) {
  return async (input: PlexSyncEntry): Promise<PlexSyncEntry> => {
    let entry = input;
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
    let parentMetadata: PlexMetadata | null = null;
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
}

/** Élément d'historique renvoyé à l'app (normalisé sans aucune déduplication par titre ou année). */
export type PlexNormalizedHistoryItem = Record<string, unknown> & { viewedAt: number };

/**
 * 5. Normalise une entrée enrichie pour l'app ; null quand elle est écartée. La déduplication fiable a lieu côté client
 * après résolution du TMDB ID.
 */
export function normalizePlexHistoryEntry(entry: PlexSyncEntry, options: { delta: boolean; since?: unknown }): PlexNormalizedHistoryItem | null {
  const since = Number.isFinite(Number(options.since)) ? Number(options.since) : undefined;
  // SEENIT-PLEX-005 (décision du 12/11/2026, #954) : un événement du Watch History du compte prouve un
  // visionnage, même si le média a été supprimé du serveur. Seul un état courant explicitement non vu l'écarte.
  if (isExcludedAccountHistoryEntry(entry)) return null;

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

  if (!title && !grandparentTitle && !sourceIdentity) return null;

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

  if (options.delta && since && viewedTimestamp <= since) return null;

  return {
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
  };
}
