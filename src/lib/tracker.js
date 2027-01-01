// Tab URL -> pinned entry + chapter, and forward-only progress updates. Pure functions.

import { MAX_PATH, matchUrl, entrySlug, matchChapterForSeries, slugKey, chapterUrl, seriesUrl, liveUrl, getAdapter, urlsIn, idsDiffer } from './adapters.js';
import { setProgress, isUnread } from './library.js';
import { withField } from './mangapin.js';
import { LANG, WORD, SURE_WORD, NO_CHAPTER, dropHash, routeOf, pageOf, plainPath, queryChapter, querySeries, shapeOf, byShape, lesson, teach, titleChapter, titleNames } from './shapes.js';

// "chapter-10-5", "ch_10", "ep10", also "chapter/10" (a slash only after the whole word), and "/c010"
const CHAP_IN_PATH = new RegExp(`(?:^|[/_-])(?:(?:${SURE_WORD})[-_ .]?|(?:chapter|episode)/|(?<=/)c(?=\\d+(?:\\.\\d+)?(?:/|$)))(\\d{1,5}(?:[.-]\\d{1,2})?)(?=$|[/?#_.-])`, 'i');

const bareHost = (h) => h.replace(/^www\./, '');
/** A page's links, up to what takes about half a second to read (see MAX_PATH): thousands of long made-up ones froze the background. */
const readable = (links) => { let left = 1e9; return (links || []).filter((l) => (left -= String(l).length ** 2) > 0); };

/** Chapter number from a URL path for generic sites ("chapter-10-5" -> 10.5). */
export function genericChapter(path) {
  const m = CHAP_IN_PATH.exec(path);
  if (!m) return null;
  const n = Number(m[1].replace('-', '.'));
  return Number.isFinite(n) ? n : null;
}

/**
 * Find the library entry a URL belongs to, plus chapter info if it is a chapter page.
 * @returns {{entry: object|null, match: object|null}} match = {siteId, slug, kind, chap?, chapSlug?, cid?}
 */
export function locate(lib, url) {
  return locator(lib)(url);
}

/** locate() for many URLs of one library (a page's links): each site's series are read once, not per URL. */
export function locator(lib) {
  const entries = [...lib.entries.values()];
  // siteId -> { keys: Map(slugKey -> first entry with it), list: [{ e, slug }] (sites with chapterForSlug) }
  const sites = new Map();
  const hosts = new Map(); // bare host -> [{ e, s, paths }] (sites without an adapter)
  const site = (id) => {
    if (!sites.has(id)) {
      const keys = new Map(), list = [];
      for (const e of entries) {
        if (e.siteId !== id) continue;
        const slug = entrySlug(e), k = slugKey(id, slug);
        if (!keys.has(k)) keys.set(k, e);
        list.push({ e, slug });
      }
      list.sort((a, b) => b.slug.length - a.slug.length); // ("/hero-2-5/": of hero-2, when you have both)
      sites.set(id, { keys, list: getAdapter(id)?.chapterForSlug ? list : [] });
    }
    return sites.get(id);
  };
  const generic = (host) => {
    if (!hosts.has(host)) {
      const list = [];
      for (const e of entries) {
        if (typeof e.siteId !== 'string' || bareHost(e.siteId.toLowerCase()) !== host) continue;
        const s = String(e.slug ?? '');
        const prefixes = [];
        if (/^https?:\/\//i.test(s)) { try { prefixes.push(decodeURI(routeOf(new URL(s)))); } catch { /* ignore */ } }
        else if (s.startsWith('/')) { prefixes.push(s); try { prefixes.push(decodeURI(s)); } catch { /* ignore */ } } // ("/caf%C3%A9": paths are compared decoded)
        let q = s.startsWith('/?') ? s : null;
        if (typeof e.url === 'string') { try { const at = new URL(e.url); prefixes.push(decodeURI(routeOf(at))); q ||= querySeries(at); } catch { /* ignore */ } }
        const paths = prefixes.map((p) => p.replace(/\/+$/, '')).filter((p) => p && !((q || s.includes('?')) && plainPath(p))); // ("/viewer?book=1": not every page of /viewer)
        // the chapters it has the address of say how the site numbers them ("/manga/x/5" is 5)
        const said = (at) => paths.some((p) => genericChapter(seriesRest(at, p) ?? '') !== null); // (in words: read as such below)
        const marks = [e.progress, e.next, e.latest].filter((c) => typeof c?.slug === 'string' && c.slug.startsWith('/') && isNum(c.chap) && !said(c.slug)).map((c) => ({ at: c.slug.replace(/\/+$/, ''), chap: c.chap, shape: shapeOf(c.slug, c.chap) }));
        list.push({ e, s, q, marks, paths });
      }
      hosts.set(host, list);
    }
    return hosts.get(host);
  };
  return (url) => {
    let long = false;
    try { long = pageOf(new URL(url)).length > MAX_PATH; } catch { /* not an address: nothing below matches it */ }
    if (long) return { entry: null, match: null };
    const match = matchUrl(url);
    if (match) {
      const { keys, list } = site(match.siteId);
      const entry = match.slug ? keys.get(slugKey(match.siteId, match.slug)) : null; // the first of sameSeries()
      if (entry) return { entry, match };
      // slug-aware parse against pinned series of this site ("/kaiju-no-8-12/" is ambiguous alone)
      for (const { e, slug } of list) {
        const hit = matchChapterForSeries(url, e.siteId, slug);
        if (hit) return { entry: e, match: hit };
      }
      // a chapter whose address names no series ("/chapter-23/"), or another spelling of it ("/heroo-chapter-6/"), as its series page
      // lists it: one Shiori sent you to, or you read last
      const at = list.length ? new URL(url).pathname.replace(/^\/|\/$/g, '') : null;
      if (at) for (const { e } of list) for (const c of [e.next, e.progress]) if (c?.slug === at && isNum(c.chap)) return { entry: e, match: { siteId: e.siteId, slug: e.slug, kind: 'chapter', chap: c.chap, chapSlug: at } };
      return { entry: null, match };
    }
    // Generic sites: siteId is the hostname and MangaPin's slug is usually the full path (or a
    // URL); otherwise the stored url, or the slug as a whole path segment. A match must be the
    // whole series path followed by nothing, "/…", or "-chapter-N" — "/read/solo-leveling" must
    // not swallow "/read/solo-leveling-ragnarok/chapter-60". The longest match wins.
    let u;
    try { u = new URL(url); } catch { return { entry: null, match: null }; }
    const at = pageOf(u), bareAt = at.replace(/\/+$/, ''), q = querySeries(u), told = lesson(u), list = generic(bareHost(u.hostname));
    const chapterOf = (e, chap, more) => ({ entry: e, match: { siteId: e.siteId, slug: e.slug, kind: 'chapter', chap, chapSlug: at, generic: true, ...more } });
    for (const { e, marks } of list) for (const m of marks) { const chap = m.at === bareAt ? m.chap : byShape(at, m.shape); if (chap !== null) return chapterOf(e, chap); }
    let path = sameSeriesPath(routeOf(u));
    try { path = decodeURI(path); } catch { /* keep raw */ }
    // what the page said it is, unless it is a series' own page
    for (const { e, s } of list) if (s.includes('?') && s === bareAt) return { entry: e, match: { siteId: e.siteId, slug: e.slug, kind: 'series', generic: true } }; // (a page noted by hand)
    const toldPath = told && decoded(told.slug); // ("/caf%C3%A9", as the paths)
    if (told && !list.some((x) => x.paths.includes(path.replace(/\/+$/, '')))) for (const { e, q: its, paths } of list) if (its === told.slug || paths.includes(toldPath)) return chapterOf(e, told.chap);
    if (q) for (const { e, q: its } of list) if (its === q) { const chap = queryChapter(u); return chap === null ? { entry: e, match: { siteId: e.siteId, slug: e.slug, kind: 'series', generic: true } } : chapterOf(e, chap); }
    let best = null, other = null; // other: only where nothing is under a series' own path; false: more than one could be it
    // shortcut: every link checks each series pinned on its host; index the paths if one host holds thousands
    for (const { e, s, paths } of list) {
      if (u.search && idsDiffer(url, e.url)) continue; // /list?titleId=2 is not the series /list?titleId=1
      for (const p of paths) {
        const rest = seriesRest(path, p);
        if (rest !== null && (!best || p.length > best.len)) best = { e, rest, len: p.length };
        // its chapters elsewhere: /manga/x at /x-chapter-3/ (the MangaThemesia theme), /x/list at /x/ep-3/viewer (webtoons)
        const name = p.slice(p.lastIndexOf('/')), under = p.replace(/\/list$/, '');
        const there = path.startsWith(`${name}-`) || path.startsWith(`${name}_`) ? seriesRest(path, name) : under !== p && path.startsWith(`${under}/`) ? path.slice(under.length) : null;
        if (there !== null && genericChapter(there) !== null) other = other === null || other.e === e ? { e, rest: there } : false;
      }
      if (s && !s.includes('/')) {
        const i = path.indexOf('/' + s);
        if (i >= 0) {
          const rest = seriesRest(path.slice(i), '/' + s);
          if (rest !== null && (!best || s.length + 1 > best.len)) best = { e, rest, len: s.length + 1 };
        }
      }
    }
    best ||= other;
    if (!best) return { entry: null, match: null };
    const chap = SIDE_STORY.test(best.rest) ? null : genericChapter(best.rest); // (has numbers of its own)
    if (chap !== null) return chapterOf(best.e, chap, OWN_CHAPTER.test(best.rest) ? {} : { aside: true });
    return { entry: best.e, match: { siteId: best.e.siteId, slug: best.e.slug, kind: 'series', chap: undefined, chapSlug: undefined, generic: true } };
  };
}

const decoded = (path) => { try { return decodeURI(path); } catch { return path; } };
const SIDE_STORY = /^\/(?:side[-_]?stor(?:y|ies)|spin[-_]?offs?|extras?|bonus|specials?|omake)[-_/]/i;
// what follows the series path in the address of one of its own chapters (aside: "/season-2-chapter-5", which may be another 5 than "/chapter-5")
const OWN_CHAPTER = new RegExp(`^[-_/](?:vol(?:ume)?[-_.]?\\d{1,3}/|[a-z]{2}/)?(?:${WORD}|c(?=\\d))(?![a-z])`, 'i');

// mangapill: "/chapters/7529-10143000/kagurabachi-chapter-143", another id before each chapter of a series: left out
const CHAPTER_ID = new RegExp(`^(/chapters?)/[\\d-]{3,}(?=/[^/]+[-_](?:${WORD})[-_]?\\d[^/]*/?$)`, 'i');
const sameSeriesPath = (path) => path.replace(CHAPTER_ID, '$1');
const AFTER_NAME = new RegExp(`^[-_](?:${WORD})[-_.]?\\d`, 'i');
/** If `path` is the series path `p` (or below it), the remainder; else null. */
function seriesRest(path, p) {
  if (path === p || path === p + '/') return '';
  if (path.startsWith(p + '/')) return path.slice(p.length);
  if (path.startsWith(p) && AFTER_NAME.test(path.slice(p.length))) return path.slice(p.length);
  return null;
}

/**
 * Called on every tab URL change. Advances progress of a pinned series (forward only) and
 * bumps `latest` if the user reads past it. Mutates `lib`; returns the entry id if changed.
 */
export function trackVisit(lib, url, now = Date.now(), { bumpLatest = true } = {}) {
  const { entry, match } = locate(lib, url);
  if (!entry || !match || match.kind !== 'chapter' || typeof match.chap !== 'number') return null;
  const changed = setProgress(lib, entry.id, match.chap, { slug: match.chapSlug, now });
  if (!changed) return null;
  let e = lib.entries.get(entry.id);
  if (bumpLatest && (!e.latest || typeof e.latest.chap !== 'number' || e.latest.chap < match.chap)) {
    const { slug, id, ...keep } = e.latest || {}; // the old chapter's link fields don't describe this one
    const latest = { ...keep, chap: match.chap, ts: e.progress.ts };
    e = withField(e, 'latest', latest);
    lib.entries.set(entry.id, e);
  }
  return entry.id;
}

/**
 * A chapter page of a pinned series more than one chapter past your progress (a series you haven't
 * started: past its first chapters): a skip, a peek, or a page's own script setting the address.
 * Automatic tracking holds it until you say (the box's Save ch N / No). null if it is the next
 * chapter, or not a read. `gap`: the page of chapter `from` linked chapter `chap` as its next (the
 * site has no number in between), remembered per series by the background.
 * @returns {{id:string, chap:number, known:number|null} | null} known: your progress, null if not started
 */
/** Read in order: any part of the next chapter (6.2 -> 7.1), or ch 0, 1 of a series you haven't started. Further is a skip. */
export const inOrder = (chap, read) => chap < Math.floor(read ?? 0) + 2;

export function farRead(lib, url, gap = null) {
  const { entry, match } = locate(lib, url);
  if (!entry || !match || match.kind !== 'chapter' || !isNum(match.chap)) return null;
  const read = isNum(entry.progress?.chap) ? entry.progress.chap : null;
  if (inOrder(match.chap, read)) return null;
  if (gap && gap.from === read && gap.chap === match.chap) return null;
  // the next chapter the site lists after your progress (63 -> 65), as the last release check found it
  if (entry.next && isNum(entry.next.chap) && entry.next.chap > (read ?? -1) && freshNext(entry) && match.chap === entry.next.chap) return null;
  return { id: entry.id, chap: match.chap, known: read };
}

/**
 * The series to read next when you are caught up: the first of the popup's Unread list (same folder,
 * newest release first, from `min` chapters waiting), not this one. Its next chapter's page, else its series page.
 * @returns {{name:string, chap:number|null, url:string} | null}
 */
export function nextUp(lib, folder, exceptId, min = 1) {
  const list = [...lib.entries.values()].filter((e) => e.id !== exceptId && e.folder === folder && isUnread(e, min))
    .sort((a, b) => (b.latest.ts || 0) - (a.latest.ts || 0));
  for (const e of list) {
    const next = e.next && isNum(e.next.chap) && e.next.chap > e.progress.chap && freshNext(e) ? e.next : null;
    let url = null;
    try { url = next ? chapterUrl(e, next) : null; } catch { /* no link for it */ }
    url = url || liveUrl(e.siteId, e.url) || seriesUrl(e, { link: true });
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return { name: String(e.name || e.slug), chap: next ? next.chap : null, url };
  }
  return null;
}

// ---- reading before pinning -------------------------------------------------------------

// a site's list of its series (/manga/, /series, /en/, /en/manga/…) is none of them: as a series it would take over every one under it
const LIST_PATH = new RegExp(`^/(?:${LANG}|(?:${LANG}/)?(?:manga|manhwa|manhua|comics?|series|webtoons?|titles?|read|novels?))$`, 'i');
// (and what may follow it: a page of the chapter, /2, /p/2, /page-2, /2.html, /all-pages, or its language, /en)
const GENERIC_CHAPTER_TAIL = new RegExp(`[-_/](?:(?:(?:${SURE_WORD})[-_ .]?|(?:chapter|episode)/)\\d[^/]*|(?<=/)c\\d+(?:\\.\\d+)?)(?:/(?:p/|page[-/]?)?\\d{1,4}(?:\\.html?)?|/all-pages|/[a-z]{2})?/?$`, 'i');
const VIEWER_TAIL = /\/(?:[^/]*[-_])?(?:chapter|chap|ch|episode|ep)[-_.]?\d[^/]*\/viewer\/?$/i; // webtoons: /<series>/season-3-ep-200/viewer
const VOLUME = /\/vol(?:ume)?[-_.]?\d{1,3}$/i; // /<series>/volume-2/chapter-12
export const SEEN_MAX = 100;
export const SEEN_TTL = 30 * 86400e3; // forget reads you never pinned after 30 days

/** A tracker's site (lists of series, not chapters to read): its series pages are no series to pin, check or import. */
export const trackerHost = (host) => /^(?:www\.)?(?:myanimelist\.net|mangaupdates\.com|anilist\.co|kitsu\.(?:app|io)|anime-planet\.com|kenmei\.co|mangabaka\.(?:dev|org))$/i.test(String(host));

/** Series identity (+ chapter if it is a chapter page) for any URL, pinned or not. */
export function seriesOf(url) {
  const m = matchUrl(url);
  if (m && m.siteId) return m.slug ? { siteId: m.siteId, slug: m.slug, chap: m.kind === 'chapter' ? m.chap : null, chapSlug: m.chapSlug } : null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const at = pageOf(u);
  if (at.length > MAX_PATH) return null; // (see MAX_PATH)
  const path = sameSeriesPath(routeOf(u)), told = lesson(u), q = querySeries(u);
  if (told) return { siteId: u.hostname, slug: told.slug, chap: told.chap, chapSlug: at, generic: true };
  if (q) { const chap = queryChapter(u); return { siteId: u.hostname, slug: q, chap, chapSlug: chap === null ? undefined : at, generic: true }; }
  // generic site: like MangaPin's local sites, the slug is the series path on that host
  const tail = VIEWER_TAIL.exec(path) || GENERIC_CHAPTER_TAIL.exec(path);
  let slug = (tail ? path.slice(0, tail.index).replace(VOLUME, '') : path).replace(/\/+$/, '').replace(/^\/#!?$/, '') || '/';
  // ("/title/81-solo/22-ch_5": 22 is that chapter's id, not the series; "/manga/86-chapter-5" is the series 86)
  const up = tail?.[0].startsWith('-') ? slug.replace(/\/\d+$/, '') : slug;
  if (up !== slug && !plainPath(up.replace(/^\/#!?/, ''))) slug = up;
  // ("/manga/chapter-2-life": not chapter 2 of the list, but a series with a title like that)
  if (LIST_PATH.test(slug.replace(/^\/#!?(?=\/)/, ''))) return tail && /\/[^/]*\d[-_][a-z][^/]*\/?$/i.test(tail[0]) ? { siteId: u.hostname, slug: path.replace(/\/+$/, ''), chap: null, chapSlug: undefined, generic: true } : null;
  if (tail && /^\/[^/]+$/.test(slug) && plainPath(slug)) return null; // ("/app/chapter/5": the site's own folder)
  // the number from that chapter part, where there is one: a series named "ch-3-boys" is not on chapter 3
  const chap = genericChapter(tail ? tail[0] : path);
  return { siteId: u.hostname, slug, chap, chapSlug: chap === null ? undefined : at, generic: true };
}

/**
 * The series of a series page `s` on a site Shiori doesn't know, by where the page links its chapters: under
 * its own path (/manga/x/chapter-3), it is `s`; only elsewhere under the same name (/x-chapter-3/, as the
 * MangaThemesia theme does; /read/x/ch3-…), it is that path, as pinning one of those chapters makes it:
 * else reading them would never count, and Pin would add the series a second time.
 * An address read as a chapter ("/manga/x-episode-1-the-legend") is a series where chapters are under all of it: a title
 * can have "Episode 1" in it.
 */
export function chapterSeries(s, html, url) {
  if (typeof s.chap === 'number') {
    const whole = new URL(url).pathname.replace(/\/+$/, '');
    // (not the pictures of a chapter: /x/chapter-1/ch-001.jpg)
    const under = (u) => u.hostname === s.siteId && !/\.(?:jpe?g|png|webp|avif|gif)$/i.test(u.pathname) && genericChapter(seriesRest(u.pathname, whole) ?? '') !== null;
    return urlsIn(html, url).some(under) ? whole : s.slug;
  }
  const tail = s.slug.slice(s.slug.lastIndexOf('/')), under = s.slug.replace(/\/list$/, ''); // (webtoons: /x/list, its episodes /x/ep-3/viewer)
  let other = null;
  for (const u of urlsIn(html, url)) {
    const o = seriesOf(u.href);
    if (!o || o.siteId !== s.siteId || typeof o.chap !== 'number') continue;
    if (o.slug === s.slug || o.slug === under) return o.slug;
    if (!other && o.slug.slice(o.slug.lastIndexOf('/')) === tail) other = o.slug;
  }
  return other ?? s.slug;
}

const normal = (t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
const ID_PIECE = /^(?=.*\d)(?:\d{3,}|[0-9a-z]{8,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i; // "98121", "9f8c2a7b", a UUID; not "solo-leveling-2"
const READER = new RegExp(`/(?:chapters?|episodes?|${WORD}|read(?:er)?|view(?:er)?|watch|baca|leer|ler|lector|leitor|lire)(?:[/.]|$)`, 'i'); // (else an id may be a series' own)
// a site's own lists and menus: never a series ("/manga/top-100" is one, "/manga/top-floor-hero" is not)
const MENU_PAGE = /\/(?:genres?|generos?|tags?|categor(?:y|ies)|browse|search|authors?|artists?|users?|groups?|teams?|types?|status|years?|pages?|top|latest|popular|forums?|threads?|news|blog)(?:-\d+)?(?:\/|$)/i;
const MENU_NAME = /^(?:manga|manhwa|manhua|comics?|webtoons?|novels?|home|series|chapters?|latest|popular|all|browse)$/i;
const SERIES_PAGE = /^\/(?:manga|manhwa|manhua|comics?|series?|komik|webtoons?|toons?|titles?|novels?)\/[^/]+(?:\/[^/]+)?\/?$/i;
const STARTS_CHAPTER = new RegExp(`^\\s*(?:${WORD})[\\s.:#-]{0,3}\\d`, 'i');
/** The series path of a chapter address, from what stands before the chapter's number ("/read/x/en/0/" -> "/read/x"), or null where that names none. */
function seriesBefore(pre) {
  const path = pre.replace(new RegExp(`[/_-](?:${WORD}|c)?[-_.]?$`, 'i'), '').replace(VOLUME, '');
  const slug = [path.replace(new RegExp(`/${LANG}(?:/\\d{1,3})?$`, 'i'), ''), path].find((p) => p && !plainPath(p.replace(/^\/#!?/, '')));
  return slug ?? null;
}
const LEARN_PATH = 500; // longer addresses teach nothing: thousands of them froze the background and filled the session's storage
/**
 * Learn from a page of a site Shiori doesn't know which chapter it is, where only its title says so, and which chapters
 * it links ("Chapter 5" at /manga/x/98121): seriesOf and locate know them from then on (shapes.js). `typed`: the chapter
 * you say it is. Only addresses of the page's own site, and of its own series.
 * @param {{titles?: string[], links?: Array<[string, string]>, now?: string[], typed?: number}} page links: [absolute address, its
 * text]; now: what its buttons and lists show, for a reader without a title (atsu.moe: "Chapter 1 / 20")
 * @returns {boolean} whether something was new
 */
export function learnPage(url, { titles = [], links = [], now = [], typed } = {}) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol) || matchUrl(url) || trackerHost(u.hostname) || pageOf(u).length > LEARN_PATH) return false;
  // (5000 and up after "chapter" is an id: no series has as many)
  const sure = (s) => !!s && s.slug !== '/' && isNum(s.chap) && s.chap < 5000;
  const at = pageOf(u), here = seriesOf(url), reader = READER.test(routeOf(u));
  const its = links.slice(0, 3000).flatMap(([href, text]) => { try { const l = new URL(href); return l.hostname === u.hostname && pageOf(l).length <= LEARN_PATH && pageOf(l) !== at ? [{ u: l, text }] : []; } catch { return []; } });
  // the series a reader's page links back to: the one named in its own address too (/read/4UIh/HSrXAc, /manga/4UIh)
  const own = routeOf(u).split('/').slice(2), homes = reader ? its.flatMap((l) => { const s = SERIES_PAGE.test(l.u.pathname) && seriesOf(l.u.href); return s && s.chap === null ? [{ slug: s.slug, text: l.text }] : []; }).sort((a, b) => a.slug.length - b.slug.length) : [];
  const shared = homes.find((h) => h.slug.split('/').slice(2).some((x) => x.length > 2 && own.includes(x)))?.slug ?? null;
  // (the button that begins with it, not "Next Chapter 2"; several: a list of chapters, no telling)
  const shown = shared ? [...new Set(now.filter((t) => STARTS_CHAPTER.test(t)).map(titleChapter).filter(isNum))] : [];
  const n = typed ?? titles.map(titleChapter).find(isNum) ?? (shown.length === 1 ? shown[0] : undefined);
  let learnt = false;
  if (isNum(n) && !(sure(here) && here.chap === n) && !(sure(here) && (shapeOf(at, here.chap) || genericChapter(at) === here.chap || queryChapter(u) !== null))) {
    const shape = shapeOf(at, n), parent = routeOf(u).replace(/\/+$/, '').replace(/\/[^/]*$/, ''), last = routeOf(u).replace(/\/+$/, '').slice(parent.length + 1);
    // (one folder alone may be the site's own, "/baca/98121": a series only where the page links it by the name in its title)
    const names = titles.flatMap(titleNames).map(normal).filter((x) => x && !MENU_NAME.test(x));
    const sole = (s) => (!s || typed !== undefined || s.replace(/^\/#!?/, '').lastIndexOf('/') > 0 || its.some((l) => routeOf(l.u).replace(/\/+$/, '') === s && names.includes(normal(l.text))) ? s : null);
    let slug = shape && !shape.pre.includes('?') ? sole(seriesBefore(shape.pre)) : null;
    if (!slug && typed === undefined) slug = shared;
    if (!slug && typed === undefined) {
      const id = reader && (ID_PIECE.test(last) || (u.search && plainPath(u.pathname) && /=[\w-]*\d/.test(u.search)));
      if (ID_PIECE.test(last)) slug = sole(seriesBefore(`${parent.replace(/\/(?:read|chapters?|episodes?|viewer)$/i, '')}/`));
      // "/chapter/98121": the link with exactly the name in the title is its series ("Solo 2" is not "Solo")
      if (!slug && id) {
        const named = its.map((l) => ({ name: normal(l.text), s: seriesOf(l.u.href) })).filter(({ name, s }) => name && s && s.slug !== '/' && !isNum(s.chap) && !MENU_PAGE.test(s.slug));
        for (const t of names) slug ??= named.find(({ name }) => name === t)?.s.slug ?? null;
        // no name: its only series, where the link says the same chapter (mangadot.net: "Ch. 1")
        if (!slug && homes.every((h) => h.slug === homes[0].slug || h.slug.startsWith(`${homes[0].slug}/`)) && homes.some((h) => titleChapter(h.text) === n)) slug = homes[0].slug;
      }
    }
    if (slug) learnt = teach(u, slug, n);
  }
  // the chapters it links: under the series' own path, or under its name elsewhere (/title/x, /read/x/en/5)
  const s = seriesOf(url);
  if (!s || s.slug === '/' || typed !== undefined) return learnt;
  const name = s.slug.slice(s.slug.lastIndexOf('/') + 1);
  for (const l of its) {
    const chap = titleChapter(l.text), path = pageOf(l.u);
    if (chap === null || sure(seriesOf(l.u.href))) continue;
    if (NO_CHAPTER.test(path.replace(s.slug, ''))) continue;
    const under = path.startsWith(`${s.slug}/`), shape = shapeOf(path, chap);
    if (!under && !(name.length > 2 && !s.slug.startsWith('/?') && path.split('/').includes(name))) continue;
    const slug = under ? s.slug : shape ? seriesBefore(shape.pre) : READER.test(path) ? s.slug : null; // (an id, next to the series' own: /read/4UIh/1QOdT5)
    if (slug && (under || slug.endsWith(`/${name}`))) learnt = teach(l.u, slug, chap) || learnt;
  }
  return learnt;
}
/** Whether a page may teach something: cheap, no page access. */
export const worthLearning = (url, title) => !matchUrl(url) && (titleChapter(title) !== null || genericCandidate(url, title));

/** The page of the series `slug` among a page's links: itself, else one of its name (its chapters may be at /read/x, it at /title/x). */
export function seriesLink(slug, links, siteId) {
  const name = slug.slice(slug.lastIndexOf('/')), all = links.filter((l) => { const s = seriesOf(l); return s && s.siteId === siteId && s.chap === null && !MENU_PAGE.test(s.slug) && (s.slug === slug || s.slug.endsWith(name)); });
  return all.find((l) => seriesOf(l).slug === slug) ?? all.find((l) => SERIES_PAGE.test(new URL(l).pathname)) ?? all[0] ?? null;
}

/**
 * What an address is for the 5-s read: another page of the same chapter (a reader's page number, a #page)
 * is still it; another chapter or series is not. Only what the address itself says: the series and number
 * of a chapter id are learnt meanwhile, and would change the key in the middle of a read.
 */
export function readingKey(url) {
  const bare = dropHash(url);
  const m = matchUrl(bare);
  return m?.kind === 'chapter' ? [m.siteId, m.cid ?? `${m.slug}|${m.chapSlug ?? m.chap}`].join('|') : bare;
}

/** The "episode-1" of "/manga/x-episode-1-the-legend", as words: where the series' name has it too, it is part of its title. Else null. */
export const chapterWords = (path) => /-((?:chapter|chap|ch|episode|ep)[-_]?\d+)(?=[-_/]|$)[^/]*\/?$/i.exec(path)?.[1].replace(/[-_]/g, ' ').toLowerCase() ?? null;

// (.moe: the ending manga and anime sites take, chikari.moe and atsu.moe say it nowhere else)
const MANGA_WORDS = /\.moe\b|manga|mangá|manhwa|manhua|webtoon|comic|komik|scans?\b|toon|漫画|マンガ|만화|웹툰/i;

/**
 * Worth asking the page whether it is a manga series or chapter (genericPage): an address on a site
 * Shiori has no adapter for, below the home page, that has a chapter number or is on a site that
 * names itself a manga site (tab title or host name). Cheap: no page access.
 */
export function genericCandidate(url, title = '') {
  const s = seriesOf(url);
  if (!s || !s.generic || s.slug === '/') return false;
  return typeof s.chap === 'number' || MANGA_WORDS.test(`${title} ${new URL(url).hostname}`);
}

/**
 * Is this page, on a site Shiori has no adapter for, a manga series or chapter page? Its address has
 * the usual shape (a series path, or the series path + "chapter-N"), and the page backs it up:
 * - a chapter page links to its series page or to another chapter of the series (prev / next / list),
 * - a series page links to at least two of its own chapters (not a home or listing page: their
 *   chapter links belong to other series),
 * - and the site calls itself a manga site somewhere (title, description, site name, host name), so a
 *   book or documentation site with chapter-N addresses gets no box.
 * @param {{links: string[], text: string}} page absolute link URLs and the page's title/description text
 */
export function genericPage(url, page) {
  const s = seriesOf(url);
  if (!s || !s.generic || s.slug === '/' || !page) return false;
  if (!MANGA_WORDS.test(`${page.text || ''} ${new URL(url).hostname}`)) return false;
  let series = 0;
  const chaps = new Set();
  for (const l of readable(page.links)) {
    const o = seriesOf(l);
    if (!o || o.siteId !== s.siteId || o.slug !== s.slug) continue;
    if (typeof o.chap === 'number') chaps.add(o.chap); else series++;
  }
  if (typeof s.chap === 'number') { chaps.delete(s.chap); return series > 0 || chaps.size > 0; }
  if (chaps.size >= 2) return true;
  // its chapters, where their links don't say which they are: /series/x/201 under it, or ids elsewhere (/manga/26226 and /chapter/363822;
  // not for /manga/latest, a list of many series)
  const own = SERIES_PAGE.test(s.slug) && !MENU_PAGE.test(s.slug), numbered = /^(?:\d+|(?=.*\d)[0-9a-z]{8,})$/i.test(s.slug.slice(s.slug.lastIndexOf('/') + 1));
  const listed = new Set(!own ? [] : readable(page.links).filter((l) => { try { const u = new URL(l), p = u.pathname.replace(/\/+$/, ''); return u.hostname === s.siteId && (p.startsWith(`${s.slug}/`) ? /^\d+(?:\.\d+)?$/.test(p.slice(s.slug.length + 1)) : numbered && /^\/(?:chapters?|episodes?)\/\d{3,}$/i.test(p)); } catch { return false; } }));
  return listed.size >= 2;
}

export const seenKey = (siteId, slug) => `${siteId}|${slugKey(siteId, slug)}`;

/** The remembered read for a series, unless it has expired. */
export function seenFor(seen, siteId, slug, now = Date.now()) {
  const r = seen && seen[seenKey(siteId, slug)];
  return r && now - r.ts < SEEN_TTL ? r : null;
}

/**
 * Remember the furthest chapter read of a series that is not pinned (synced with the library, so
 * pinning on any device starts there; entries expire after SEEN_TTL).
 * Mutates `seen` ({key: {chap, slug?, ts}}); returns true if it changed.
 */
export function noteSeen(seen, url, now = Date.now()) {
  const s = seriesOf(url);
  if (!s || typeof s.chap !== 'number') return false;
  for (const [x, r] of Object.entries(seen)) if (now - r.ts >= SEEN_TTL) delete seen[x];
  const k = seenKey(s.siteId, s.slug);
  if (seen[k] && seen[k].chap >= s.chap) return false; // forward only
  seen[k] = s.generic || !s.chapSlug ? { chap: s.chap, ts: now } : { chap: s.chap, slug: s.chapSlug, ts: now };
  const keys = Object.keys(seen);
  if (keys.length > SEEN_MAX) {
    keys.sort((a, b) => seen[a].ts - seen[b].ts).slice(0, keys.length - SEEN_MAX).forEach((x) => delete seen[x]);
  }
  return true;
}

// ---- the on-page reading indicator -----------------------------------------------------------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// the stored next chapter was found for the progress at the last release check: after progress moved
// back (Edit, Undo) it can skip chapters, unless it is the very next one. Past the latest chapter: the wrong one you corrected
// (library.setLatest), found again by a device that did not know of it yet
export const freshNext = (e) => !(e.next.chap > e.latest?.chap) && ((e.next.ts || 0) >= (e.progress?.ts || 0) || e.next.chap <= Math.floor(e.progress?.chap) + 1);

/**
 * What the indicator on a manga page shows, or null where it shows nothing (pages that are not a
 * series or chapter of a known site, and unpinned series on sites Shiori doesn't know, unless
 * `generic`: the page itself was found to be one, see genericPage).
 *   pinned: { state:'pinned', read, latest, here, nextChap, nextUrl }  — read = chapter you're at
 *   not pinned: { state:'seen'|'new', read, here }                    — from the read-before-pin memory
 */
export function pageInfo(lib, url, { generic = false } = {}) {
  const { entry, match } = locate(lib, url);
  const here = match && match.kind === 'chapter' && isNum(match.chap) ? match.chap : null;
  if (entry) {
    const read = isNum(entry.progress?.chap) ? entry.progress.chap : null;
    const next = entry.next && isNum(entry.next.chap) && (read === null || entry.next.chap > read) && freshNext(entry) ? entry.next : null;
    let nextUrl = null;
    try { nextUrl = next ? chapterUrl(entry, next) : null; } catch { /* no link for it */ }
    if (nextUrl && !/^https?:\/\//i.test(nextUrl)) nextUrl = null;
    // the last chapter you read: where "Back to ch N" goes when no next chapter is known
    let lastUrl = null;
    try { lastUrl = read !== null ? chapterUrl(entry, entry.progress) : null; } catch { /* no link for it */ }
    if (lastUrl && !/^https?:\/\//i.test(lastUrl)) lastUrl = null;
    return { state: 'pinned', read, latest: isNum(entry.latest?.chap) ? entry.latest.chap : null, here, nextChap: next ? next.chap : null, nextUrl, lastUrl };
  }
  const s = seriesOf(url);
  if (!s || (s.generic && !generic)) return null; // generic: the page was found to be manga (genericPage)
  const seen = seenFor(lib.seen, s.siteId, s.slug);
  if (!seen) return { state: 'new', read: null, here: isNum(s.chap) ? s.chap : null };
  let lastUrl = null;
  try { lastUrl = chapterUrl({ siteId: s.siteId, slug: s.slug }, seen); } catch { /* no link for it */ }
  return { state: 'seen', read: seen.chap, here: isNum(s.chap) ? s.chap : null, ...(lastUrl && /^https?:\/\//i.test(lastUrl) ? { lastUrl } : {}) };
}

/** The chapters of this page's series (pinned or not) among `candidates` (absolute URLs): [{chap, url}]. */
export function seriesChapters(lib, pageUrl, candidates) {
  const find = locator(lib);
  const { entry } = find(pageUrl);
  // a link the page's series alone doesn't claim is no chapter of it in the whole library either:
  // that quick check spares the scan of every series of the site for the other links on the page
  const its = entry && locator({ entries: new Map([[entry.id, entry]]) });
  const page = entry ? null : seriesOf(pageUrl);
  const key = page && `${page.siteId}|${slugKey(page.siteId, page.slug)}`;
  const out = [], asides = [];
  for (const u of readable(candidates)) {
    if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) continue;
    let chap = null, aside = false;
    if (entry) { const l = its(u).entry && find(u); if (l && l.entry === entry && l.match && l.match.kind === 'chapter') ({ chap, aside } = l.match); }
    else if (key) { const s = seriesOf(u); if (s && `${s.siteId}|${slugKey(s.siteId, s.slug)}` === key) chap = s.chap; }
    if (isNum(chap)) (aside ? asides : out).push({ chap, url: dropHash(u) });
  }
  return [...out, ...asides]; // (nextOf takes the first of one number)
}

/**
 * The chapter to read next, from the links on the series' own page (they know addresses Shiori may
 * not): the first chapter after the one you're at, or the first chapter if you haven't started.
 * @param {string[]} candidates absolute URLs found on the page
 * @returns {{chap:number, url:string} | null}
 */
export function readTarget(lib, pageUrl, candidates, read, opts) {
  return nextOf(seriesChapters(lib, pageUrl, candidates), read, opts);
}

/** The same, from a series' chapters already found ([{chap, url}], see seriesChapters). */
export function nextOf(chapters, read, { anyGap = false } = {}) {
  let best = null;
  for (const c of chapters) {
    if (isNum(read) && c.chap <= read) continue;
    if (!best || c.chap < best.chap) best = c;
  }
  // pages often link only the first and newest chapters (comix readers: 1 and 123): a link is only
  // "next" when it is at most one chapter on; a real gap gets no button rather than a wrong one
  if (best && !anyGap && best.chap - (isNum(read) ? Math.floor(read) : 0) > 1) return null;
  return best;
}

/**
 * The box's main button (and the next-chapter shortcut), from pageInfo plus the next/first chapter found:
 * - a chapter page: always the chapter after this one ("next"), also when you read further before;
 * - a series page: "start" (not started), "continue" (the chapter after the one you reached), "done"
 *   (you read the newest chapter Shiori knows), else "resume" (back to the last chapter you read).
 *   On a chapter page with no next chapter address but newer chapters (another group's): "list", the series page.
 * @returns {{kind:'next'|'list'|'start'|'continue'|'resume'|'done', chap:number, url?:string} | null}
 */
export function pageAction(info) {
  if (!info) return null;
  const http = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);
  const next = isNum(info.nextChap) && http(info.nextUrl) ? { chap: info.nextChap, url: info.nextUrl } : null;
  if (isNum(info.here)) {
    if (next && next.chap > info.here) return { kind: 'next', ...next };
    // newer chapters exist but no address for the next one (another group's upload, say): the series page lists them
    return http(info.listUrl) ? { kind: 'list', chap: info.here, url: info.listUrl } : null;
  }
  if (!isNum(info.read)) return next ? { kind: 'start', ...next } : null;
  if (next && next.chap > info.read) return { kind: 'continue', ...next };
  // the newest chapter Shiori knows: from release checks (pinned) or the newest the series' page lists
  // (an unpinned series has no release checks: read to the end, it is still "newest read")
  const newest = Math.max(isNum(info.latest) ? info.latest : -Infinity, isNum(info.listedNewest) ? info.listedNewest : -Infinity);
  if (newest > -Infinity && info.read >= newest) return { kind: 'done', chap: info.read };
  return http(info.lastUrl) ? { kind: 'resume', chap: info.read, url: info.lastUrl } : null;
}
