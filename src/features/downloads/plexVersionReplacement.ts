import type { LiveDownloadItem } from '../../services/sonarrRadarrLive.ts';

/**
 * #1204 — Retour terrain du 21/12/2026 (« mon épisode n'était pas lisible sur Plex, j'ai voulu télécharger une autre
 * version, impossible ») : un épisode déjà présent dans Sonarr se remplace par une autre version.
 *
 * Choix de Julian (21/12) : l'ancien fichier reste lisible jusqu'à l'arrivée du nouveau. Sonarr refuse alors l'import
 * (« Not an upgrade for existing episode file(s) ») ; pour une version que l'utilisateur a demandée en remplacement,
 * SeenIt force l'import manuel de ce transfert précis, qui remplace le fichier de l'épisode. Aucun fichier n'est
 * supprimé avant que le nouveau ne soit arrivé, et rien n'est forcé sans demande de remplacement mémorisée ou appui
 * explicite sur « Remplacer la version sur Plex ».
 */

export interface PresentEpisode {
  title: string;
  tmdbId: number;
  tvdbId?: number;
  imdbId?: string;
  season: number;
  episode: number;
  posterPath?: string;
  episodeTitle?: string;
}

/** Élément d'affichage de l'épisode présent, pour ouvrir « Autre version » sans transfert en cours. */
export function presentEpisodeItem(target: PresentEpisode): LiveDownloadItem {
  return {
    id: `present_${target.tmdbId}_${target.season}_${target.episode}`,
    mediaType: 'tv',
    title: target.title,
    seriesTitle: target.title,
    episodeTitle: target.episodeTitle,
    tmdbId: target.tmdbId,
    tvdbId: target.tvdbId,
    imdbId: target.imdbId,
    posterPath: target.posterPath,
    seasonNumber: target.season,
    episodeNumber: target.episode,
    size: 0,
    sizeleft: 0,
    progress: 100,
    status: 'completed',
    statusText: 'Sur Plex',
    importState: 'confirmed'
  };
}

const NOT_AN_UPGRADE = /not an upgrade|pas une amélioration|existing (?:episode )?file/i;

/** Transfert Sonarr arrivé mais refusé parce qu'un fichier existe déjà pour l'épisode. */
export function isBlockedByExistingFile(item: LiveDownloadItem): boolean {
  return item.mediaType === 'tv' && /^sonarr_/.test(item.id) && Boolean(item.downloadId)
    && item.seasonNumber != null && item.episodeNumber != null
    && NOT_AN_UPGRADE.test(`${item.errorMessage || ''} ${item.statusText || ''}`);
}

// ─── Demandes de remplacement mémorisées (7 jours, sur l'appareil) ─────────────────────────────────────────────

export interface ReplacementIntent { tmdbId: number; season: number; episode: number; at: number }
const STORAGE_KEY = 'seenit:plex-replacements';
const INTENT_TTL_MS = 7 * 24 * 60 * 60_000;

interface IntentStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
const defaultStorage = (): IntentStorage | null => typeof localStorage === 'undefined' ? null : localStorage;

export function readReplacementIntents(storage = defaultStorage(), now = Date.now()): ReplacementIntent[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is ReplacementIntent => typeof entry === 'object' && entry !== null
      && [entry.tmdbId, entry.season, entry.episode, entry.at].every(value => Number.isFinite(value))
      && now - entry.at < INTENT_TTL_MS);
  } catch {
    return [];
  }
}

function writeIntents(intents: ReplacementIntent[], storage: IntentStorage | null) {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(intents)); } catch { /* stockage plein ou privé : le bouton explicite reste */ }
}

export function rememberReplacement(target: { tmdbId: number; season: number; episode: number }, storage = defaultStorage(), now = Date.now()): void {
  const others = readReplacementIntents(storage, now).filter(entry => !sameEpisode(entry, target));
  writeIntents([...others, { tmdbId: target.tmdbId, season: target.season, episode: target.episode, at: now }], storage);
}

export function forgetReplacement(target: { tmdbId: number; season: number; episode: number }, storage = defaultStorage(), now = Date.now()): void {
  writeIntents(readReplacementIntents(storage, now).filter(entry => !sameEpisode(entry, target)), storage);
}

const sameEpisode = (a: { tmdbId: number; season: number; episode: number }, b: { tmdbId: number; season: number; episode: number }) =>
  Number(a.tmdbId) === Number(b.tmdbId) && Number(a.season) === Number(b.season) && Number(a.episode) === Number(b.episode);

/** Transfert bloqué qui correspond exactement (TMDB, saison, épisode) à un remplacement demandé. */
export function replacementIntentFor(item: LiveDownloadItem, intents: readonly ReplacementIntent[]): ReplacementIntent | undefined {
  if (!isBlockedByExistingFile(item) || !item.tmdbId) return undefined;
  return intents.find(entry => sameEpisode(entry, { tmdbId: Number(item.tmdbId), season: Number(item.seasonNumber), episode: Number(item.episodeNumber) }));
}

// ─── Import forcé (Sonarr manualimport) ────────────────────────────────────────────────────────────────────────

export interface ForcedImportPorts {
  get(url: string, headers: Record<string, string>): Promise<unknown>;
  post(url: string, body: unknown, headers: Record<string, string>): Promise<unknown>;
}
export interface SonarrAccess { sonarrUrl?: string; sonarrApiKey?: string }

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Rec : {};
const list = (value: unknown): Rec[] => Array.isArray(value) ? value.map(rec) : [];
const rejectionText = (value: unknown) => typeof value === 'string' ? value : String(rec(value).reason || '');

/**
 * Importe le transfert bloqué en remplaçant le fichier de l'épisode. Seuls les fichiers de ce transfert qui portent
 * exactement cet épisode (saison et numéro) et dont les refus se limitent à « fichier déjà présent » sont importés :
 * un fichier mal identifié, un extrait ou un autre épisode n'est jamais forcé.
 */
export async function forceReplacementImport(config: SonarrAccess, item: LiveDownloadItem, ports: ForcedImportPorts): Promise<number> {
  if (!isBlockedByExistingFile(item)) throw new Error('Ce téléchargement n’attend pas de remplacement.');
  const base = String(config.sonarrUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(config.sonarrApiKey || '').trim();
  if (!base || !apiKey) throw new Error('Configure Sonarr pour remplacer la version.');
  const headers = { 'X-Api-Key': apiKey, Accept: 'application/json' };
  const query = new URLSearchParams({ downloadId: String(item.downloadId).toUpperCase(), filterExistingFiles: 'false' });
  const candidates = list(await ports.get(`${base}/api/v3/manualimport?${query}`, headers));
  const files = candidates.filter(file => {
    const episodes = list(file.episodes);
    const series = rec(file.series);
    const sameSeries = !item.tvdbId || !series.tvdbId || Number(series.tvdbId) === Number(item.tvdbId);
    const exactEpisode = episodes.length === 1 && Number(episodes[0].seasonNumber) === Number(item.seasonNumber)
      && Number(episodes[0].episodeNumber) === Number(item.episodeNumber) && Number(episodes[0].id) > 0;
    const rejections = (Array.isArray(file.rejections) ? file.rejections : []).map(rejectionText);
    return typeof file.path === 'string' && file.path && Number(series.id) > 0 && sameSeries && exactEpisode
      && rejections.every(reason => NOT_AN_UPGRADE.test(reason));
  });
  if (!files.length) throw new Error('Sonarr ne retrouve pas le fichier de cet épisode dans le téléchargement : rien n’a été remplacé.');
  await ports.post(`${base}/api/v3/command`, {
    name: 'ManualImport',
    importMode: 'auto',
    files: files.map(file => ({
      path: file.path,
      folderName: file.folderName,
      seriesId: Number(rec(file.series).id),
      episodeIds: list(file.episodes).map(episode => Number(episode.id)),
      quality: file.quality,
      languages: file.languages,
      releaseGroup: file.releaseGroup,
      indexerFlags: file.indexerFlags,
      releaseType: file.releaseType,
      downloadId: file.downloadId || item.downloadId
    }))
  }, { ...headers, 'Content-Type': 'application/json' });
  return files.length;
}
