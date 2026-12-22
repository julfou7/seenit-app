/**
 * #1211 : lecture bornée d'un flux RSS 2.0 public (scoops presse). Sont gardés : titre, lien, date, catégories,
 * noms d'œuvres cités et le résumé que l'éditeur publie lui-même dans son flux pour les lecteurs RSS (chapô et
 * accroche, déjà coupés par la source, bornés à 700 caractères). La page de l'article n'est jamais lue ; le
 * bouton « Lire l'article » l'ouvre sur le site de la source.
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
  /** Résumé fourni par le flux pour les lecteurs RSS : chapô puis accroche (texte brut, 700 caractères au plus). */
  summary: string;
  /** Image d'illustration que le flux joint à l'article (`enclosure`, `media:content`), https seulement. */
  image?: string;
}

export const RSS_MAX_ITEMS_PER_FEED = 80;
const MAX_TITLE = 300;

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  // Typographie et lettres accentuées que les flux français écrivent en entités HTML (Écran Large : « s&amp;rsquo;apprête »).
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', hellip: '…', ndash: '–', mdash: '—',
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', ccedil: 'ç', icirc: 'î', iuml: 'ï',
  ocirc: 'ô', ugrave: 'ù', ucirc: 'û', uuml: 'ü', oelig: 'œ', Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç',
};

const decodeOnce = (value: string) => value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
  if (code[0] === '#') {
    const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  }
  return ENTITIES[code] ?? ENTITIES[code.toLowerCase()] ?? match;
});

/**
 * Décode les entités XML/HTML courantes (nommées et numériques). Une entité encodée deux fois par la source
 * (« &amp;amp;rsquo; ») est décodée aussi : le texte affiché ne montre jamais « &rsquo; ».
 */
export function decodeXmlEntities(value: string): string {
  const once = decodeOnce(value);
  return /&(#x[0-9a-f]+|#\d+|[a-z]+);/i.test(once) ? decodeOnce(once) : once;
}

/** Texte brut d'un champ RSS : CDATA déballé, balises HTML retirées, entités décodées, espaces normalisés. */
export function plainText(raw: string | undefined): string {
  if (!raw) return '';
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  // Un contenu HTML échappé (« &lt;p&gt; ») est décodé avant d'en retirer les balises.
  const markup = /&lt;[a-z/!]/i.test(unwrapped) ? decodeXmlEntities(unwrapped) : unwrapped;
  // Une balise retirée laisse un espace : jamais devant une virgule, un point ou des points de suspension.
  return decodeXmlEntities(markup.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').replace(/ ([,.…)])/g, '$1').trim();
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

const MAX_SUBJECTS = 2;
const MAX_SUMMARY = 700;
const MAX_SUBJECT_LENGTH = 80;

/**
 * Sujet d'un article : le premier nom entre guillemets du résumé (« … », “ … ”, " … ") et le premier lien d'œuvre
 * AlloCiné (`bo-link`) du contenu. Les suivants citent d'autres œuvres (retour terrain 22/12 : un article sur la
 * série Warcraft citait « Westworld » et « Fallout » pour présenter ses producteurs), ils ne sont pas gardés.
 */
export function articleSubjects(description: string | undefined, content: string | undefined): string[] {
  const summary = plainText(description);
  const quoted = [...summary.matchAll(/[«“"]\s*([^«»“”"]{2,80}?)\s*[»”"]/g)].slice(0, 1).map(match => match[1]);
  const unwrapped = (content || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const raw = unwrapped.includes('&lt;') ? decodeXmlEntities(unwrapped) : unwrapped;
  const linked = [...raw.matchAll(/class="[^"]*bo-link[^"]*"[^>]*>([^<]{2,80})</g)].slice(0, 1).map(match => plainText(match[1]));
  return [...new Set([...quoted, ...linked].map(value => value.trim()).filter(value => value.length >= 2 && value.length <= MAX_SUBJECT_LENGTH))]
    .slice(0, MAX_SUBJECTS);
}

/**
 * Résumé d'un article tel que l'éditeur le diffuse dans son flux : le chapô (`description`), puis l'accroche du
 * contenu quand elle dit autre chose (AlloCiné et Écran Large la coupent eux-mêmes). Les mentions de fin
 * (« […] », « Article original publié sur AlloCiné ») sont retirées ; la coupe tombe sur une fin de mot.
 */
export function articleSummary(description: string | undefined, content: string | undefined): string {
  const clean = (value: string) => value.replace(/Article original publié sur [^.]+\.?$/i, '').replace(/\s*\[(…|\.\.\.)\]\s*$/, '…').trim();
  const lead = clean(plainText(description));
  const body = clean(plainText(content));
  const startsTheSame = (a: string, b: string) => a.slice(0, 60) === b.slice(0, 60);
  const parts = [lead];
  if (body && !startsTheSame(lead, body) && !lead.includes(body.slice(0, 60))) parts.push(body);
  const text = parts.filter(Boolean).join('\n\n');
  if (text.length <= MAX_SUMMARY) return text;
  const cut = text.slice(0, MAX_SUMMARY);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), MAX_SUMMARY - 40)).replace(/[\s,;:–—-]+$/, '')}…`;
}

/** Hôtes d'images des sources : leur propre domaine et le CDN d'images d'AlloCiné. */
const IMAGE_HOSTS = ['acsta.net'];

/** Image jointe par le flux à un article : `enclosure` ou `media:content`/`media:thumbnail` de type image, en https. */
export function articleImage(block: string, allowedHost: string): string | undefined {
  const candidates = [
    ...[...block.matchAll(/<enclosure\b[^>]*>/gi)].filter(match => /type="image\//i.test(match[0]) || !/type=/i.test(match[0])).map(match => match[0]),
    ...[...block.matchAll(/<media:(?:content|thumbnail)\b[^>]*>/gi)].filter(match => !/medium="(video|audio)"/i.test(match[0])).map(match => match[0]),
  ];
  for (const element of candidates) {
    const raw = element.match(/\burl="([^"]+)"/i)?.[1];
    if (!raw) continue;
    try {
      const url = new URL(decodeXmlEntities(raw));
      const host = url.hostname.toLowerCase();
      const allowed = [allowedHost, ...IMAGE_HOSTS].some(domain => host === domain || host.endsWith(`.${domain}`));
      if (url.protocol === 'https:' && allowed && /\.(jpe?g|png|webp)$/i.test(url.pathname)) return url.toString();
    } catch { /* image ignorée */ }
  }
  return undefined;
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
      summary: articleSummary(tag(block, 'description'), tag(block, 'content:encoded')),
      image: articleImage(block, allowedHost),
    });
  }
  return items;
}
