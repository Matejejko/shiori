// Sites Shiori doesn't know: what a page's address and title say about its series and chapter. The addresses that
// don't say "chapter" ("/manga/x/5", "/chapter/98121") are learnt from the page (tracker learnPage). Pure functions.

export const LANG = '(?:en|es|pt|fr|de|it|ru|id|vi|th|tr|ar|ja|ko|zh|pl)(?:-[a-z0-9]{2,4})?';
/** "Chapter" in addresses: English, Spanish, Portuguese, French, German, Italian, Indonesian, Turkish, Vietnamese, Polish, Russian. */
export const WORD = 'chapter|chap|ch|episode|ep|capitulo|cap|chapitre|kapitel|capitolo|bab|bolum|chuong|rozdzial|glava';
/** The same where only the address says so: "/shop/baseball-cap-5" is no chapter. */
export const SURE_WORD = WORD.replace('cap|', '(?<![-_])cap|').replace('bab|', '(?<![-_])bab|');
// (第2季, 第5巻: a season, a volume; "latest chapter 3 hours ago": a time; group 2: "1-179" and "1 - 179 | Site" are lists, "6 - 100 Days Later" is a chapter's name)
const TITLE_CHAPTER = new RegExp(`(?<![\\p{L}\\p{N}])(?:${WORD}|rozdział|глава|الفصل|ตอนที่|第)[\\s.:_#-]{0,3}(\\d,\\d{3}|\\d{1,5}(?:[.,]\\d{1,2})?)(?![\\d]|\\s*[季期巻卷部]|\\s+(?:sec|min|hour|day|week|month|year)[a-z]*\\s+ago)([-–~]\\d|\\s*[-–~]\\s*\\d+(?=\\s*(?:$|[|()\\[\\],–—-]|(?:free|online|raws?|english|manga|read)(?![a-z]))))?|(?<![\\d.])(\\d{1,5}(?:\\.\\d{1,2})?)\\s?(?:화|話|话)`, 'giu');

const unaccented = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
/** The chapter a title names ("Solo Chapter 5", "Capítulo 5", "5화"), or null; "Chapter 1-179" is a list, and two different ones ("Re:Zero Chapter 3 Chapter 12") say nothing. */
export function titleChapter(t) {
  const all = [...unaccented(String(t ?? '').slice(0, 500)).matchAll(TITLE_CHAPTER)];
  const said = new Set(all.map((m) => (m[2] ? null : Number((m[1] ?? m[3]).replace(/,(?=\d{3})/, '').replace(',', '.')))));
  return said.size === 1 ? [...said][0] : null;
}

/** The names in a title, without its chapter: "Read Solo Chapter 5 online | Site" -> ["Solo", "Site"]. */
export const titleNames = (t) => String(t ?? '').slice(0, 500).normalize('NFC').split(/\s+[-|–—:·]+\s+|:\s/)
  .map((x) => { const i = unaccented(x).search(TITLE_CHAPTER); return (i >= 0 ? x.slice(0, i) : x).replace(/^read\s+/i, '').trim(); }).filter(Boolean);

// ---- the parts of an address --------------------------------------------------------------

const ROUTED = /^https?:\/\/[^/?#]+\/(?:index\.\w{2,5})?#!?\//i; // "/#/manga/x/5": the page is what follows the #
/** An address without its #part, unless that is what says which page it is. */
export const dropHash = (url) => (ROUTED.test(url) ? String(url) : String(url).split('#')[0]);
/** The path, with such a route. */
export const routeOf = (u) => (ROUTED.test(u.href) ? u.pathname + u.hash : u.pathname);

// a path that names no series: "/webtoon/detail", "/read.php"; what comes after the ? says which one it is
const PLAIN = new RegExp(`^(?:/(?:${LANG}|manga|manhwa|manhua|comics?|series|webtoons?|toons?|titles?|novels?|lists?|details?|view(?:er)?|read(?:er)?|watch|show|index|home|chapters?|episodes?|${WORD}|c|serie|komik|baca|leer|ler|lector|leitor|lire|app|news|blog|posts?|articles?|forums?|threads?)(?:\\.[a-z]{2,5})?)*/?$`, 'i');
export const plainPath = (path) => PLAIN.test(path);
const CHAPTER_KEY = '[?&](?:(?:chapter|episode)(?:[-_]?(?:no|num|number))?|chap|ch|ep|no|c)=';
const CHAPTER_PARAM = new RegExp(`${CHAPTER_KEY}(\\d{1,5}(?:[.-]\\d{1,2})?)(?=&|$)`, 'i');
const SERIES_PARAM = /[?&]((?:(?:manga|series|title|comic|webtoon|toon|book|work)[-_]?(?:id|no|slug)|id)=[\w-]{1,100})(?=&|$)/i;
const SERIES_NAME = /[?&]((?:manga|series|title|comic|webtoon|slug)=([\w-]{1,100}))(?=&|$)/i; // (alone, "?title=solo" is a search)

/** The chapter after the ? ("?titleId=1&no=5" -> 5), or null. */
export function queryChapter(u) {
  const m = plainPath(u.pathname) && CHAPTER_PARAM.exec(u.search);
  return m ? Number(m[1].replace('-', '.')) : null;
}
/** The series after the ?, as its slug ("/?titleId=1": the same on the site's list and reader pages), or null. */
export function querySeries(u) {
  if (!u.search || !plainPath(u.pathname)) return null;
  const named = SERIES_NAME.exec(u.search);
  const m = SERIES_PARAM.exec(u.search) || (named && (/^\d+$/.test(named[2]) || queryChapter(u) !== null) ? named : null);
  return m ? `/?${m[1]}` : null;
}
/** The series' address, from one of its chapters' there: without the chapter. */
export const withoutChapter = (href) => dropHash(href).replace(CHAPTER_PARAM, (m) => (m[0] === '?' ? '?' : '')).replace(/\?&?$/, '').replace('?&', '?');

/** Under a series, but none of its chapters, whatever number their text has. */
export const NO_CHAPTER = /\/(?:comments?|reviews?|discussions?|report)(?:\/|$)/i;

const ID_PAGE = /^\/(?:chapters?|episodes?|read|viewer?)\/\d{3,}\/?$/i; // "/chapter/363822?source=user": another source may number another chapter so
/** What tells a page from the site's others: its path, and what follows the ? where the path names nothing but an id (not a page number, nor where you came from). */
export function pageOf(u) {
  const q = u.search && (plainPath(u.pathname) || ID_PAGE.test(u.pathname)) ? u.search.slice(1).split('&').filter((p) => p && !/^(?:page|p|ref|from|utm_\w+)(?:=|$)/i.test(p)).join('&') : '';
  return routeOf(u) + (q && `?${q}`);
}

// ---- a chapter's number in its address -----------------------------------------------------

const BEFORE = new RegExp(`(?:/|${CHAPTER_KEY}|[/_-](?:${WORD}|c)[-_.]?)$`, 'i');
const AFTER = new RegExp(`^(?:\\.\\w{2,5}|/(?:\\d{1,4}|${LANG}|viewer|all-pages|full)|&[^#]*)?$`, 'i');
const trim = (at) => at.replace(/\/+$/, '');
/**
 * What stands before and after chapter `chap` in its address: "/manga/x/5" is chapter 5, so "/manga/x/6" is chapter 6.
 * Null where the number isn't there, stands in a name ("/level-5-hero"), is there twice, or may be an id ("/chapter/5", "?id=5"). Not its comments ("/5/comments").
 */
export function shapeOf(at, chap) {
  const n = String(chap);
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(n)) return null;
  const all = [...trim(at).matchAll(new RegExp(`(?<![\\d.])0*${n.replace('.', '[.-]')}(?!\\d|[.-]\\d)`, 'g'))];
  if (all.length !== 1) return null;
  const pre = at.slice(0, all[0].index), post = trim(at).slice(all[0].index + all[0][0].length);
  if (!BEFORE.test(pre) || !AFTER.test(post)) return null;
  return pre.endsWith('/') && plainPath(pre.replace(/^\/#!?/, '')) ? null : { pre, post };
}
/** The chapter an address is by such a shape, or null. */
export function byShape(at, shape) {
  const a = trim(at);
  if (!shape || a.length <= shape.pre.length + shape.post.length || !a.startsWith(shape.pre) || !a.endsWith(shape.post)) return null;
  const n = a.slice(shape.pre.length, a.length - shape.post.length);
  return /^\d{1,4}(?:[.-]\d{1,2})?$/.test(n) && parseInt(n, 10) < 5000 /* (an id) */ ? Number(n.replace('-', '.')) : null;
}

// ---- what pages said, for this browser session ---------------------------------------------

const TAUGHT_MAX = 2000;
let taught = new Map(); // "host|address" -> { slug, chap }, newest last
let shapes = new Map(); // host -> [{ slug, pre, post }]
const hostOf = (u) => u.hostname.replace(/^www\./, '');
const keyOf = (u) => `${hostOf(u)}|${trim(pageOf(u))}`;
function addShape(host, slug, shape) {
  const list = (shapes.get(host) || []).filter((s) => s.pre !== shape.pre || s.post !== shape.post);
  shapes.set(host, [...list, { slug, ...shape }].slice(-50));
}
/** The page at `u` is chapter `chap` of the series `slug` of that site. True if that is new. */
export function teach(u, slug, chap) {
  const k = keyOf(u), had = taught.get(k), known = had ?? lesson(u);
  if (known && known.slug === slug && known.chap === chap) return false;
  taught.delete(k); taught.set(k, { slug, chap });
  while (taught.size > TAUGHT_MAX) taught.delete(taught.keys().next().value);
  const shape = shapeOf(pageOf(u), chap);
  if (shape) addShape(hostOf(u), slug, shape);
  return true;
}
/** What the pages of its site said this address is: { slug, chap }, or null. */
export function lesson(u) {
  if (!taught.size) return null;
  const at = pageOf(u), exact = taught.get(`${hostOf(u)}|${trim(at)}`);
  if (exact) return exact;
  for (const s of shapes.get(hostOf(u)) || []) { const chap = byShape(at, s); if (chap !== null) return { slug: s.slug, chap }; }
  return null;
}
export const taughtAll = () => [...taught];
export function setTaught(list) {
  taught = new Map(Array.isArray(list) ? list : []); shapes = new Map();
  for (const [k, v] of taught) { const i = k.indexOf('|'), shape = shapeOf(k.slice(i + 1), v.chap); if (shape) addShape(k.slice(0, i), v.slug, shape); }
}
