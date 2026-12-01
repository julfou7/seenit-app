import type { ActorCredit } from './actorCredits';
import { isExplicitSelfAppearance } from './personFilmography.ts';

/**
 * #958 — Frise de la fiche acteur : années, titres incontournables et apparitions secondaires.
 * Tout se décide depuis les champs TMDB du crédit (genres, ordre au casting, épisodes, votes) :
 * jamais depuis le titre.
 */

/** Documentaire (films et séries). */
const DOCUMENTARY_GENRE = 99;
/** Séries hors fiction : actualités, téléréalité, talk-show. */
const NON_FICTION_TV_GENRES = new Set([DOCUMENTARY_GENRE, 10763, 10764, 10767]);
const FRENCH_SELF = /^(?:lui|elle|eux|elles)[- ]?memes?\b/;

function normalized(value: unknown): string {
  return typeof value === 'string'
    ? value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ')
    : '';
}

/** Documentaires, émissions (talk-show, téléréalité, actualités) et apparitions « Lui-même ». */
export function isSecondaryActorCredit(credit: ActorCredit): boolean {
  const genres = Array.isArray(credit.genre_ids) ? credit.genre_ids : [];
  if (genres.includes(DOCUMENTARY_GENRE)) return true;
  if (credit.media_type === 'tv' && genres.some(genre => NON_FICTION_TV_GENRES.has(genre))) return true;
  const character = typeof credit.character === 'string' ? credit.character : '';
  return isExplicitSelfAppearance(character) || FRENCH_SELF.test(normalized(character));
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));

/**
 * Poids d'un titre dans la carrière : place du rôle (ordre au casting, nombre d'épisodes) multipliée par
 * la notoriété (votes TMDB) et la qualité (note TMDB, seulement avec assez de votes). Entre 0 et 1.
 */
export function actorCreditNotability(credit: ActorCredit): number {
  if (isSecondaryActorCredit(credit)) return 0;
  const votes = Math.max(0, Number(credit.vote_count) || 0);
  const average = Number(credit.vote_average) || 0;
  let role: number;
  if (credit.media_type === 'movie') {
    const order = typeof credit.order === 'number' && Number.isFinite(credit.order) ? credit.order : null;
    role = order === null ? 0.5 : order <= 2 ? 1 : order <= 5 ? 0.65 : order <= 10 ? 0.35 : 0.2;
  } else {
    const episodes = Number(credit.episode_count) || 0;
    role = episodes >= 10 ? 1 : episodes >= 4 ? 0.6 : episodes > 0 ? 0.25 : 0.4;
  }
  const fame = clamp(Math.log10(1 + votes) / 4); // 10 000 votes → 1
  const quality = votes >= 50 ? clamp((average - 5) / 3) : 0; // 8/10 → 1
  return Math.round(role * (0.6 * fame + 0.4 * quality) * 1000) / 1000;
}

export const ACTOR_NOTABLE_THRESHOLD = 0.5;

/** Titres sortis qui portent la carrière, du plus marquant au moins marquant. */
export function selectNotableActorCredits(credits: readonly ActorCredit[], today: string, max = 6): ActorCredit[] {
  return credits
    .filter(credit => {
      const date = credit.release_date || credit.first_air_date || '';
      return date !== '' && date <= today;
    })
    .map(credit => ({ credit, score: actorCreditNotability(credit) }))
    .filter(entry => entry.score >= ACTOR_NOTABLE_THRESHOLD)
    .sort((a, b) => b.score - a.score || a.credit.id - b.credit.id)
    .slice(0, Math.max(0, max))
    .map(entry => entry.credit);
}

export interface ActorTimelineYear {
  /** Année sur quatre chiffres, ou chaîne vide pour une date inconnue. */
  year: string;
  credits: ActorCredit[];
}

const creditDate = (credit: ActorCredit) => credit.release_date || credit.first_air_date || '';

/** Trie du plus récent au plus ancien (dates inconnues à la fin) puis regroupe par année. */
export function sortActorTimeline(credits: readonly ActorCredit[]): ActorCredit[] {
  return [...credits].sort((a, b) => {
    const dateA = creditDate(a), dateB = creditDate(b);
    if (!dateA !== !dateB) return dateA ? -1 : 1;
    return dateB.localeCompare(dateA) || (Number(b.popularity) || 0) - (Number(a.popularity) || 0) || a.id - b.id;
  });
}

export function groupActorTimeline(sorted: readonly ActorCredit[]): ActorTimelineYear[] {
  const years: ActorTimelineYear[] = [];
  for (const credit of sorted) {
    const year = /^\d{4}/.test(creditDate(credit)) ? creditDate(credit).slice(0, 4) : '';
    const last = years[years.length - 1];
    if (last && last.year === year) last.credits.push(credit);
    else years.push({ year, credits: [credit] });
  }
  return years;
}

/** Sortie générique TMDB dans les `days` derniers jours ; la preuve d'affiche reste TMDB release_dates FR (isMovieAtCinema). */
export function inCinemaWindow(releaseDate: string | undefined, today: string, days = 75): boolean {
  if (!releaseDate || !/^\d{4}-\d{2}-\d{2}/.test(releaseDate) || releaseDate > today) return false;
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - days);
  return releaseDate.slice(0, 10) >= start.toISOString().slice(0, 10);
}
