/**
 * #1211 : rattache un scoop presse à une série suivie. C'est un rapprochement éditorial (un lien vers un article),
 * jamais une identité média : aucune donnée de série, de téléchargement ou de Plex n'en dépend. Faute d'identifiant
 * dans un flux RSS, le titre est le seul indice ; les règles restent strictes pour limiter les faux positifs :
 *  1. une catégorie du flux égale au titre (TVLine classe chaque article par série) ;
 *  2. un titre d'article qui commence par le titre de la série suivi de « : », « - », « saison » ou « season »
 *     (forme habituelle d'AlloCiné : « Silo : … ») ;
 *  3. une mention exacte, en mots entiers, d'un titre d'au moins deux mots et huit caractères ;
 *  4. un nom d'œuvre cité par l'article (guillemets du résumé, premier lien AlloCiné) égal au titre, ou à la
 *     franchise d'une série dérivée suivie (« Prison Break » pour « Prison Break: Black Creek »).
 * Un titre de moins de trois caractères n'est jamais rapproché.
 */

export interface ScoopShowCandidate {
  id: string;
  tmdbId?: number | string;
  title: string;
  originalTitle?: string;
}

export interface ScoopLike {
  title: string;
  categories?: string[];
  /** Noms d'œuvres cités par l'article (guillemets du résumé, premier lien AlloCiné). */
  subjects?: string[];
}

/** Minuscules, sans accents, ponctuation remplacée par des espaces, apostrophes typographiques unifiées. */
export function normalizeTitle(value: string | undefined): string {
  return (value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`´]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9']+/g, ' ')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const titlesOf = (show: ScoopShowCandidate) => [...new Set([normalizeTitle(show.title), normalizeTitle(show.originalTitle)])]
  .filter(title => title.length >= 3);

/** « Prison Break: Black Creek » → « prison break » : la franchise d'une série dérivée ou d'un reboot. */
const franchiseOf = (title: string | undefined) => {
  const raw = title || '';
  const root = raw.split(/\s*:\s|\s[–—-]\s/)[0] ?? '';
  return root && root.length < raw.length ? normalizeTitle(root) : '';
};

const containsWords = (haystack: string, needle: string) => ` ${haystack} `.includes(` ${needle} `);

/** Texte avant le premier séparateur « : », « – », « — » ou « - » entouré d'espaces (« Silo : … » → « Silo »). */
const leadingSubject = (raw: string) => raw.split(/\s*:\s|\s[–—-]\s/)[0] ?? '';

/** Règle de rapprochement pour un titre normalisé ; renvoie la force (3 = catégorie, 2 = préfixe, 1 = mention). */
function matchStrength(scoop: ScoopLike, normalizedArticle: string, title: string): number {
  if ((scoop.categories || []).some(category => normalizeTitle(category) === title)) return 3;
  if ((scoop.subjects || []).some(subject => normalizeTitle(subject) === title)) return 3;
  if (normalizeTitle(leadingSubject(scoop.title)) === title) return 2;
  if (new RegExp(`^${title} (saison|season) \\d`).test(normalizedArticle)) return 2;
  if (title.includes(' ') && title.length >= 8 && containsWords(normalizedArticle, title)) return 1;
  return 0;
}

/**
 * Série suivie dont parle l'article, ou `null`. À force égale, le titre le plus long gagne (« The Walking Dead :
 * Daryl Dixon » plutôt que « The Walking Dead »).
 */
export function matchScoopToShow<T extends ScoopShowCandidate>(scoop: ScoopLike, shows: readonly T[]): T | null {
  const normalizedArticle = normalizeTitle(scoop.title);
  if (!normalizedArticle) return null;
  const matches: Array<{ show: T; strength: number; title: string }> = [];
  const subjects = new Set((scoop.subjects || []).map(normalizeTitle).filter(subject => subject.length >= 3));
  for (const show of shows) {
    for (const title of titlesOf(show)) {
      const strength = matchStrength(scoop, normalizedArticle, title);
      if (strength) matches.push({ show, strength, title });
    }
    // Un article sur « Prison Break » (le reboot) concerne aussi « Prison Break: Black Creek » suivie.
    const franchise = franchiseOf(show.title) || franchiseOf(show.originalTitle);
    if (franchise.length >= 3 && subjects.has(franchise)) matches.push({ show, strength: 1, title: normalizeTitle(show.title) });
  }
  matches.sort((a, b) => b.strength - a.strength || b.title.length - a.title.length);
  const best = matches[0];
  if (!best) return null;
  // « Dexter : Resurrection, saison 2 » : la série dérivée suivie, plus précise, l'emporte sur « Dexter ».
  const longer = matches.find(match => match.title.startsWith(`${best.title} `));
  return (longer ?? best).show;
}

export type ScoopKind = 'casting' | 'trailer' | 'renewal' | 'cancel' | 'scoop';

/** Badge d'un scoop, d'après les mots de son titre (français ou anglais). */
export function classifyScoop(title: string): ScoopKind {
  const text = normalizeTitle(title);
  if (/\b(annule|annulee|arretee|cancel+ed|axed|no season)\b/.test(text)) return 'cancel';
  if (/\b(renouvele|renouvelee|renewed|renewal|saison \d+ confirmee|season \d+ (?:order|confirmed))\b/.test(text)) return 'renewal';
  if (/\b(bande annonce|teaser|trailer)\b/.test(text)) return 'trailer';
  if (/\b(casting|cast|rejoint|joins|series regular|recurring|recrute)\b/.test(text)) return 'casting';
  return 'scoop';
}
