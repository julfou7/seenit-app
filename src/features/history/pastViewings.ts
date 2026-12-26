import type { PastViewing, Show } from '../../types';
import { resolveHistoryTimestamp } from './historyPresentation.ts';
import { historyEpisodeEntries, historyEpisodeKey, historyRecordsWithoutTarget, materializeHistoryRecords } from './historyRecords.ts';
import { VIEWING_SOURCE_PLEX, VIEWING_SOURCE_SEENIT, viewingSourceOf, type ViewingSource } from './viewingSource.ts';

/**
 * SEENIT-PROFILE-008 (#1234) : un film ou un épisode peut avoir été vu plusieurs fois. `episodeRecords[clé]` garde le
 * visionnage le plus récent de la progression ; les autres vivent dans `pastViewings[clé]`, hors de la progression :
 * ils comptent dans l'historique et le temps de visionnage, jamais dans le nombre de titres vus.
 */
type Progress = Pick<Show, 'mediaType' | 'seenEpisodes' | 'episodeRecords' | 'pastViewings' | 'lastWatchedAt' | 'updatedAt' | 'createdAt'>;
type WatchRecord = Record<string, unknown>;

/** Deux lecteurs, ou un Vu marqué juste avant la lecture, décrivent la même séance à quelques heures près. */
export const SAME_VIEWING_MS = 12 * 60 * 60 * 1000;
/** Une date sans heure est posée à midi : la lecture du même jour, même tard le soir, reste la même séance. */
const SAME_VIEWING_DAY_MS = 36 * 60 * 60 * 1000;

const canonical = (key: string) => historyEpisodeKey(key) || key;

export function recordOf(show: Pick<Show, 'episodeRecords'>, key: string): WatchRecord | null {
  const direct = show.episodeRecords?.[key];
  if (direct) return direct;
  return Object.entries(show.episodeRecords || {}).find(([raw]) => canonical(raw) === key)?.[1] ?? null;
}

const storedPast = (show: Pick<Show, 'pastViewings'>, key: string): PastViewing[] => show.pastViewings?.[key] || [];

/** Visionnages passés d'une clé, sans les lectures retirées par l'utilisateur. */
export const pastViewingsOf = (show: Pick<Show, 'pastViewings'>, key: string): PastViewing[] => storedPast(show, key).filter(viewing => !viewing.removed);

/** Tous les visionnages passés d'une fiche, clé par clé. */
export function pastViewingEntries(show: Pick<Show, 'pastViewings'>): { key: string; viewing: PastViewing }[] {
  return Object.keys(show.pastViewings || {}).flatMap(key => pastViewingsOf(show, key).map(viewing => ({ key, viewing })));
}

function snapshot(record: WatchRecord | null, show: Progress): PastViewing | null {
  const timing = resolveHistoryTimestamp(record?.watchedAt, show.lastWatchedAt, show.updatedAt, show.createdAt);
  if (!timing) return null;
  const source = viewingSourceOf(record);
  // Même preuve de date que les statistiques : un repli sur la date de la fiche s'affiche mais ne se compte pas.
  const dated = resolveHistoryTimestamp(record?.watchedAt, show.mediaType === 'movie' ? show.lastWatchedAt : undefined);
  return {
    watchedAt: timing.watchedAt,
    watchedTimeKnown: record?.watchedTimeKnown === false ? false : timing.timeKnown,
    ...(source ? { source } : {}),
    ...(typeof record?.runtime === 'number' ? { runtime: record.runtime } : {}),
    ...(typeof record?.episodeTitle === 'string' ? { episodeTitle: record.episodeTitle } : {}),
    ...(dated ? {} : { undated: true }),
  };
}

const withPast = (show: Pick<Show, 'pastViewings'>, key: string, viewings: PastViewing[]): NonNullable<Show['pastViewings']> => {
  const { [key]: _previous, ...others } = show.pastViewings || {};
  return viewings.length > 0 ? { ...others, [key]: [...viewings].sort((a, b) => b.watchedAt - a.watchedAt) } : others;
};

/** Le visionnage le plus récent devient celui de la progression ; notes et émotions restent en place. */
function withCurrent(show: Progress, key: string, viewing: PastViewing): Show['episodeRecords'] {
  const { source: _source, ...previous } = recordOf(show, key) || {};
  return {
    ...historyRecordsWithoutTarget(show.episodeRecords, key),
    [key]: {
      ...previous, watchedAt: viewing.watchedAt, watchedTimeKnown: viewing.watchedTimeKnown !== false,
      // Firestore refuse `undefined` : une origine inconnue reste absente.
      ...(viewing.source ? { source: viewing.source } : {}),
      // Plex ne reste propriétaire du Vu que si le visionnage courant est aussi une lecture Plex.
      ...(previous.plexImported === true && viewing.source !== VIEWING_SOURCE_PLEX ? { plexImported: false } : {}),
      ...(viewing.runtime ? { runtime: viewing.runtime } : {}),
    },
  };
}

const sameViewing = (viewing: PastViewing, playedAt: number) =>
  Math.abs(viewing.watchedAt - playedAt) <= (viewing.watchedTimeKnown === false ? SAME_VIEWING_DAY_MS : SAME_VIEWING_MS);

const isSeen = (show: Progress, key: string) => (show.seenEpisodes || []).some(raw => canonical(raw) === key);

/**
 * Une lecture d'un titre remis à zéro (« Revoir la série », retrait) ne le remarque vu que si elle est nouvelle : ni déjà
 * connue, ni antérieure au dernier visionnage passé.
 */
export function isSettledPlay(show: Progress, key: string, playedAt: number | null): boolean {
  const past = storedPast(show, key);
  if (past.length === 0 || isSeen(show, key)) return false;
  return playedAt === null || past.some(viewing => sameViewing(viewing, playedAt) || (!viewing.removed && playedAt < viewing.watchedAt));
}

/**
 * Ajoute une lecture Plex ou Jellyfin d'un titre déjà vu, ou renvoie null si elle est déjà connue. Une lecture antérieure
 * au visionnage courant est ambiguë (Vu marqué plus tard à la main) : elle ne compte que si `olderPlays` le permet et que
 * le visionnage courant vient lui aussi de Plex.
 */
export function withSyncedPlay<T extends Progress>(show: T, key: string, playedAt: number | null, source: ViewingSource, olderPlays = false): T | null {
  if (playedAt === null || !Number.isFinite(playedAt) || playedAt <= 0 || !isSeen(show, key)) return null;
  const record = recordOf(show, key);
  const current = resolveHistoryTimestamp(record?.watchedAt) ? snapshot(record, show) : null;
  if (!current || [current, ...storedPast(show, key)].some(viewing => sameViewing(viewing, playedAt))) return null;
  const played: PastViewing = { watchedAt: playedAt, watchedTimeKnown: true, source };
  const past = storedPast(show, key);
  const now = Date.now();
  if (playedAt > current.watchedAt) {
    return { ...show, episodeRecords: withCurrent(show, key, played), pastViewings: withPast(show, key, [...past, current]), lastWatchedAt: Math.max(Number(show.lastWatchedAt) || 0, playedAt), updatedAt: now };
  }
  if (!olderPlays || current.source !== VIEWING_SOURCE_PLEX) return null;
  return { ...show, pastViewings: withPast(show, key, [...past, { ...played, ...(current.runtime ? { runtime: current.runtime } : {}) }]), updatedAt: now };
}

export type ViewingPatch = Pick<Show, 'episodeRecords' | 'pastViewings'>;

/** Ajout à la main : toujours compté, à l'instant donné. */
export function addManualViewing(show: Progress, key: string, now: number): ViewingPatch {
  const added: PastViewing = { watchedAt: now, watchedTimeKnown: true, source: VIEWING_SOURCE_SEENIT };
  if (!isSeen(show, key)) return { episodeRecords: show.episodeRecords || {}, pastViewings: withPast(show, key, [...storedPast(show, key), added]) };
  const current = snapshot(recordOf(show, key), show);
  const base = { ...show, episodeRecords: materializeHistoryRecords(show) };
  if (current && current.watchedAt > now) return { episodeRecords: base.episodeRecords, pastViewings: withPast(show, key, [...storedPast(show, key), added]) };
  return { episodeRecords: withCurrent(base, key, added), pastViewings: withPast(show, key, [...storedPast(show, key), ...(current ? [current] : [])]) };
}

/** Une lecture synchronisée puis retirée ou redatée reste connue : la synchro complète ne la ramène pas. */
const tombstones = (viewing: PastViewing | null | undefined): PastViewing[] =>
  viewing && (viewing.source === 'plex' || viewing.source === 'jellyfin') ? [{ watchedAt: viewing.watchedAt, watchedTimeKnown: viewing.watchedTimeKnown, source: viewing.source, removed: true }] : [];

/** `pastAt` désigne un visionnage passé par sa date ; null, le visionnage courant de la progression. */
const splitPast = (show: Progress, key: string, pastAt: number | null) => {
  const past = storedPast(show, key);
  const index = pastAt === null ? -1 : past.findIndex(viewing => !viewing.removed && viewing.watchedAt === pastAt);
  return { target: index < 0 ? null : past[index], others: past.filter((_, position) => position !== index) };
};

/** Retire un visionnage d'un titre qui en a plusieurs ; null si le retirer rendrait le titre non vu. */
export function removeViewing(show: Progress, key: string, pastAt: number | null): ViewingPatch | null {
  const { target, others } = splitPast(show, key, pastAt);
  if (pastAt !== null) return target ? { episodeRecords: show.episodeRecords || {}, pastViewings: withPast(show, key, [...others, ...tombstones(target)]) } : null;
  const latest = others.filter(viewing => !viewing.removed).sort((a, b) => b.watchedAt - a.watchedAt)[0];
  if (!latest) return null;
  return {
    episodeRecords: withCurrent(show, key, latest),
    pastViewings: withPast(show, key, [...others.filter(viewing => viewing !== latest), ...tombstones(snapshot(recordOf(show, key), show))]),
  };
}

/** Change la date d'un visionnage ; le plus récent reste celui de la progression. */
export function redateViewing(show: Progress, key: string, pastAt: number | null, watchedAt: number, watchedTimeKnown: boolean): ViewingPatch | null {
  const { target, others } = splitPast(show, key, pastAt);
  const records = materializeHistoryRecords(show);
  const current = isSeen(show, key) ? snapshot(recordOf(show, key), show) : null;
  const edited = pastAt === null ? current : target;
  if (!edited) return null;
  const { undated: _undated, ...kept } = edited;
  const next: PastViewing = { ...kept, watchedAt, watchedTimeKnown };
  const removed = tombstones(edited);
  if (!current) return { episodeRecords: records, pastViewings: withPast(show, key, [...others, next, ...removed]) };
  const visible = [next, ...(pastAt === null ? [] : [current]), ...others.filter(viewing => !viewing.removed)].sort((a, b) => b.watchedAt - a.watchedAt);
  return {
    episodeRecords: withCurrent({ ...show, episodeRecords: records }, key, visible[0]),
    pastViewings: withPast(show, key, [...visible.slice(1), ...others.filter(viewing => viewing.removed), ...removed]),
  };
}

/** « Revoir la série » : la progression repart de zéro, les visionnages déjà faits restent dans l'historique et le temps. */
export function archiveViewings(show: Progress): NonNullable<Show['pastViewings']> {
  let pastViewings = show.pastViewings || {};
  for (const { key, record } of historyEpisodeEntries(show)) {
    const viewing = snapshot(record, show);
    if (viewing) pastViewings = withPast({ pastViewings }, key, [...storedPast({ pastViewings }, key), viewing]);
  }
  return pastViewings;
}
