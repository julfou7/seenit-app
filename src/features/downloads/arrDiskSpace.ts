/**
 * Retour terrain du 15/11 (Dexter : Résurrection S02E01–E02) : Programmés disait « Recherché · pas encore de version »
 * alors que Sonarr refusait toutes les versions faute de place sur le disque. Un recherché bloqué par le disque est
 * prouvé avec les règles mêmes de Sonarr/Radarr (contrôle d'espace libre de leur moteur de décision) :
 * - la plus petite version acceptée par le profil fait au moins `minSize` (Mo/min) × durée, pour la meilleure
 *   qualité autorisée la moins exigeante ;
 * - une version est refusée si l'espace libre du dossier racine, moins sa taille, passe sous la marge minimale
 *   (`minimumFreeSpaceWhenImporting`, Mo), sauf si ce contrôle est désactivé.
 * Si même la plus petite version possible est refusée, toutes le sont : le disque bloque, ce n'est pas une absence
 * de version. Toute donnée manquante (dossier, durée, profil, réglage) ne prouve rien.
 */
export interface DiskRules { roots: Array<{ path: string; freeSpace: number }>; minFreeMb: number; skip: boolean; minMbPerMinute: Map<number, number>; profileQualities: Map<number, number[]> }

type RawProfileItem = { allowed?: boolean; quality?: { id?: number }; items?: RawProfileItem[] };
const MB = 1024 * 1024;

// #1050 (revue Codex #1049) : Sonarr/Radarr ne lisent que l'autorisation du groupe ; un groupe désactivé exclut
// toutes ses qualités, même celles cochées à l'intérieur.
const allowedQualities = (items: RawProfileItem[] = []): number[] => items.flatMap(item => item.items?.length
  ? item.allowed ? allowedQualities(item.items.map(child => ({ ...child, allowed: true }))) : []
  : item.allowed && Number(item.quality?.id) >= 0 ? [Number(item.quality!.id)] : []);

/** Règles lues dans Sonarr ou Radarr ; `null` si une lecture manque (jamais de preuve partielle). */
export function parseDiskRules(rootFolders: unknown, mediaManagement: unknown, definitions: unknown, profiles: unknown): DiskRules | null {
  if (!Array.isArray(rootFolders) || !Array.isArray(definitions) || !Array.isArray(profiles) || !mediaManagement || typeof mediaManagement !== 'object') return null;
  const config = mediaManagement as { minimumFreeSpaceWhenImporting?: number; skipFreeSpaceCheckWhenImporting?: boolean };
  return {
    roots: parseRoots(rootFolders),
    minFreeMb: Number(config.minimumFreeSpaceWhenImporting) || 0,
    skip: config.skipFreeSpaceCheckWhenImporting === true,
    minMbPerMinute: new Map((definitions as Array<{ quality?: { id?: number }; minSize?: number }>).filter(entry => Number(entry.quality?.id) >= 0).map(entry => [Number(entry.quality!.id), Number(entry.minSize) || 0])),
    profileQualities: new Map((profiles as Array<{ id?: number; items?: RawProfileItem[] }>).filter(profile => Number(profile.id) > 0).map(profile => [Number(profile.id), allowedQualities(profile.items)])),
  };
}

/** Revue Codex #1049 : la casse compte sur un serveur Linux ; seuls les chemins Windows (lecteur ou `\`) l'ignorent. */
const normalize = (path: string) => {
  const windows = /^[a-z]:[\\/]|\\/i.test(path);
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return windows ? slashed.toLowerCase() : slashed;
};

export function parseRoots(rootFolders: unknown): DiskRules['roots'] {
  return Array.isArray(rootFolders) ? (rootFolders as Array<{ path?: string; freeSpace?: number }>).filter(root => root.path && Number.isFinite(root.freeSpace)).map(root => ({ path: String(root.path), freeSpace: Number(root.freeSpace) })) : [];
}
const rootFor = (roots: DiskRules['roots'], target: string) => {
  const path = normalize(target);
  return roots.filter(entry => path === normalize(entry.path) || path.startsWith(`${normalize(entry.path)}/`)).sort((a, b) => b.path.length - a.path.length)[0];
};

/**
 * Retour terrain du 15/11 (v1.4.317, « c'est bien un problème de place » : 1,2 Go libres sur D:) : quand aucune
 * preuve n'est possible (taille minimale à 0 dans Radarr, indexers en pause), l'espace libre réel du dossier du
 * titre est montré tel que Sonarr/Radarr le donnent, dès qu'il passe sous 10 Go. C'est un constat chiffré, pas
 * une cause déclarée.
 */
export const LOW_DISK_BYTES = 10 * 1024 ** 3;
export function lowFreeSpace(roots: DiskRules['roots'], path?: string): number | undefined {
  const root = path ? rootFor(roots, path) : undefined;
  return root && root.freeSpace < LOW_DISK_BYTES ? root.freeSpace : undefined;
}
/** « 1,2 Go » */
export const formatFreeSpace = (bytes: number) => `${(Math.max(0, bytes) / 1024 ** 3).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`;

type DestinationDisk = { label: string; freeSpace: number; services?: string[] };

/** Disque où Sonarr (série) ou Radarr (film) importe, seulement s'il est certain : le service n'en utilise qu'un. */
export function destinationDisk<T extends DestinationDisk>(disks: readonly T[], mediaType: 'tv' | 'movie'): T | undefined {
  const service = mediaType === 'tv' ? 'Sonarr' : 'Radarr';
  const used = disks.filter(disk => disk.services?.includes(service));
  return used.length === 1 ? used[0] : undefined;
}

/** Marge laissée libre à l'import (réglage par défaut de Sonarr/Radarr : 100 Mo). */
export const IMPORT_MARGIN_BYTES = 100 * 1024 ** 2;

/**
 * #1076 (audit du 16/11, Dexter S02E02 bloqué à l'import faute de place) : une version plus grosse que l'espace
 * libre du disque de destination est signalée avant l'envoi. Taille ou disque inconnus : rien n'est affirmé.
 */
export function spaceShortfall(disk: DestinationDisk | undefined, sizeBytes: number): string | undefined {
  const size = Number(sizeBytes);
  if (!disk || !(size > 0) || size + IMPORT_MARGIN_BYTES <= disk.freeSpace) return undefined;
  return `Pas assez de place : ${formatFreeSpace(size)} pour ${formatFreeSpace(disk.freeSpace)} libres sur ${disk.label}`;
}

/** Vrai seulement si chaque version acceptable serait refusée faute de place. */
export function proveDiskFull(rules: DiskRules | null, target: { path?: string; runtime?: number; profileId?: number; special?: boolean }): boolean {
  // Revue Codex #1049 : Sonarr n'applique pas de taille minimale aux spéciaux (saison 0) ; rien n'y est prouvable.
  if (!rules || rules.skip || target.special || !target.path || !target.profileId) return false;
  const root = rootFor(rules.roots, target.path);
  const qualities = rules.profileQualities.get(target.profileId);
  if (!root || !qualities?.length) return false;
  const runtime = Number(target.runtime) > 0 ? Number(target.runtime) : 0;
  const smallestMb = Math.min(...qualities.map(id => (rules.minMbPerMinute.get(id) ?? 0) * runtime));
  return root.freeSpace - smallestMb * MB < rules.minFreeMb * MB;
}
