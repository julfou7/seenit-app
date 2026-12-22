/**
 * #1211 : lecture bornée d'un flux RSS 2.0 public (scoops presse). Seules des métadonnées sont gardées :
 * titre, lien, date, catégories, chapô du flux et noms d'œuvres cités. Le corps de l'article n'est jamais repris ;
 * la carte ouvre l'article.
 */

export interface RssScoopItem {
  /** Identifiant stable : source + guid (ou lien). */
  id: string;
  source: string;
  title: string;
  url: string;
  publishedAt: number;
  categories: string[];
  /**
   * #1211 (retour terrain) : noms d'œuvres que l'article désigne sans les mettre dans son titre (« cette série
   * culte… ») : titres entre guillemets du résumé et premier lien d'œuvre du contenu AlloCiné. Noms seuls.
   */
  subjects: string[];
  /** Chapô fourni par le flux pour les lecteurs RSS (texte brut, 220 caractères au plus). */
  summary: string;
}

export const RSS_MAX_ITEMS_PER_FEED = 80;
const MAX_TITLE = 300;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Décode les entités XML/HTML courantes (nommées et numériques). */
export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** Texte brut d'un champ RSS : CDATA déballé, balises HTML retirées, entités décodées, espaces normalisés. */
export function plainText(raw: string | undefined): string {
  if (!raw) return '';
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeXmlEntities(unwrapped.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

const tag = (block: string, name: string) => block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))?.[1];
const tags = (block: string, name: string) => [...block.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'gi'))].map(match => match[1]);

/**
 * Lien d'article accepté seulement en https et sur le domaine de la source (jamais une redirection vers un tiers).
 */
export function safeArticleUrl(raw: string, allowedHost: string): string | null {
  try {
    const url = new URL(plainText(raw));
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || !(host === allowedHost || host.endsWith(`.${allowedHost}`))) return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

const MAX_SUBJECTS = 6;
const MAX_SUMMARY = 220;
const MAX_SUBJECT_LENGTH = 80;

/**
 * Noms cités par un article : segments entre guillemets du résumé (« … », “ … ”, " … ") puis le premier lien
 * d'œuvre AlloCiné (`bo-link`) du contenu, le sujet de l'article (les suivants citent souvent d'autres œuvres). Le texte de l'article lui-même n'est pas conservé.
 */
export function articleSubjects(description: string | undefined, content: string | undefined): string[] {
  const summary = plainText(description);
  const quoted = [...summary.matchAll(/[«“"]\s*([^«»“”"]{2,80}?)\s*[»”"]/g)].map(match => match[1]);
  const unwrapped = (content || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const raw = unwrapped.includes('&lt;') ? decodeXmlEntities(unwrapped) : unwrapped;
  const linked = [...raw.matchAll(/class="[^"]*bo-link[^"]*"[^>]*>([^<]{2,80})</g)].slice(0, 1).map(match => plainText(match[1]));
  return [...new Set([...quoted, ...linked].map(value => value.trim()).filter(value => value.length >= 2 && value.length <= MAX_SUBJECT_LENGTH))]
    .slice(0, MAX_SUBJECTS);
}

/** Analyse un flux RSS 2.0 ; un élément incomplet (titre, lien sûr ou date manquants) est ignoré. */
export function parseRssFeed(xml: string, source: string, allowedHost: string, now = Date.now()): RssScoopItem[] {
  const items: RssScoopItem[] = [];
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    if (items.length >= RSS_MAX_ITEMS_PER_FEED) break;
    const block = match[1];
    const title = plainText(tag(block, 'title')).slice(0, MAX_TITLE);
    const url = safeArticleUrl(tag(block, 'link') || '', allowedHost);
    const publishedAt = Date.parse(plainText(tag(block, 'pubDate')));
    // Une date future (fuseau erroné) est ramenée à maintenant pour ne pas épingler l'article en tête.
    if (!title || !url || !Number.isFinite(publishedAt)) continue;
    const guid = plainText(tag(block, 'guid')) || url;
    items.push({
      id: `${source}:${guid}`.slice(0, 200),
      source,
      title,
      url,
      publishedAt: Math.min(publishedAt, now),
      categories: tags(block, 'category').map(plainText).filter(Boolean).slice(0, 12),
      subjects: articleSubjects(tag(block, 'description'), tag(block, 'content:encoded')),
      summary: plainText(tag(block, 'description')).slice(0, MAX_SUMMARY),
    });
  }
  return items;
}
