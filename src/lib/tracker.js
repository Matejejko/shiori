// Tab URL -> pinned entry + chapter, and forward-only progress updates. Pure functions.

import { MAX_PATH, matchUrl, entrySlug, matchChapterForSeries, slugKey, chapterUrl, seriesUrl, liveUrl, getAdapter, urlsIn, idsDiffer } from './adapters.js';
import { setProgress, isUnread } from './library.js';
import { withField } from './mangapin.js';

// "chapter-10-5", "ch_10", "ep10", also "chapter/10" (a slash only after the whole word)
const CHAP_IN_PATH = /(?:^|[/_-])(?:(?:chapter|chap|ch|episode|ep)[-_ .]?|(?:chapter|episode)\/)(\d{1,5}(?:[.-]\d{1,2})?)(?=$|[/?#_.-])/i;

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
        if (/^https?:\/\//i.test(s)) { try { prefixes.push(decodeURI(new URL(s).pathname)); } catch { /* ignore */ } }
        else if (s.startsWith('/')) { prefixes.push(s); try { prefixes.push(decodeURI(s)); } catch { /* ignore */ } } // ("/caf%C3%A9": paths are compared decoded)
        if (typeof e.url === 'string') { try { prefixes.push(decodeURI(new URL(e.url).pathname)); } catch { /* ignore */ } }
        list.push({ e, s, paths: prefixes.map((p) => p.replace(/\/+$/, '')).filter(Boolean) });
      }
      hosts.set(host, list);
    }
    return hosts.get(host);
  };
  return (url) => {
    let long = false;
    try { long = new URL(url).pathname.length > MAX_PATH; } catch { /* not an address: nothing below matches it */ }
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
    let path = u.pathname;
    try { path = decodeURI(path); } catch { /* keep raw */ }
    let best = null, other = null; // other: only where nothing is under a series' own path; false: more than one could be it
    // shortcut: every link checks each series pinned on its host; index the paths if one host holds thousands
    for (const { e, s, paths } of generic(bareHost(u.hostname))) {
      if (u.search && idsDiffer(url, e.url)) continue; // /list?titleId=2 is not the series /list?titleId=1
      for (const p of paths) {
        const rest = seriesRest(path, p);
        if (rest !== null && (!best || p.length > best.len)) best = { e, rest, len: p.length };
        // its chapters elsewhere: /manga/x at /x-chapter-3/ (the MangaThemesia theme), /x/list at /x/ep-3/viewer (webtoons)
        const name = p.slice(p.lastIndexOf('/')), under = p.replace(/\/list$/, '');
        const there = path.startsWith(`${name}-`) ? seriesRest(path, name) : under !== p && path.startsWith(`${under}/`) ? path.slice(under.length) : null;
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
    return { entry: best.e, match: { siteId: best.e.siteId, slug: best.e.slug, kind: chap === null ? 'series' : 'chapter', chap: chap ?? undefined, chapSlug: chap === null ? undefined : u.pathname, generic: true, ...(chap === null || OWN_CHAPTER.test(best.rest) ? {} : { aside: true }) } };
  };
}

const SIDE_STORY = /^\/(?:side[-_]?stor(?:y|ies)|spin[-_]?offs?|extras?|bonus|specials?|omake)[-_/]/i;
// what follows the series path in the address of one of its own chapters (aside: "/season-2-chapter-5", which may be another 5 than "/chapter-5")
const OWN_CHAPTER = /^[-/](?:vol(?:ume)?[-_.]?\d{1,3}\/|[a-z]{2}\/)?(?:chapter|chap|ch|episode|ep)(?![a-z])/i;

/** If `path` is the series path `p` (or below it), the remainder; else null. */
function seriesRest(path, p) {
  if (path === p || path === p + '/') return '';
  if (path.startsWith(p + '/')) return path.slice(p.length);
  if (path.startsWith(p + '-') && /^-(?:chapter|chap|ch|episode|ep)[-_.]?\d/i.test(path.slice(p.length))) return path.slice(p.length);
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
const LANG = '(?:en|es|pt|fr|de|it|ru|id|vi|th|tr|ar|ja|ko|zh|pl)(?:-[a-z0-9]{2,4})?';
const LIST_PATH = new RegExp(`^/(?:${LANG}|(?:${LANG}/)?(?:manga|manhwa|manhua|comics?|series|webtoons?|titles?|read|novels?))$`, 'i');
// (and what may follow it: a page of the chapter, /2, /p/2, /page-2, /2.html, /all-pages, or its language, /en)
const GENERIC_CHAPTER_TAIL = /(?:\/|-)(?:(?:chapter|chap|ch|episode|ep)[-_ .]?|(?:chapter|episode)\/)\d[^/]*(?:\/(?:p\/|page[-/]?)?\d{1,4}(?:\.html?)?|\/all-pages|\/[a-z]{2})?\/?$/i;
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
  if (u.pathname.length > MAX_PATH) return null; // (see MAX_PATH)
  // generic site: like MangaPin's local sites, the slug is the series path on that host
  const tail = VIEWER_TAIL.exec(u.pathname) || GENERIC_CHAPTER_TAIL.exec(u.pathname);
  const slug = (tail ? u.pathname.slice(0, tail.index).replace(VOLUME, '') : u.pathname).replace(/\/+$/, '') || '/';
  // ("/manga/chapter-2-life": not chapter 2 of the list, but a series with a title like that)
  if (LIST_PATH.test(slug)) return tail && /\/[^/]*\d[-_][a-z][^/]*\/?$/i.test(tail[0]) ? { siteId: u.hostname, slug: u.pathname.replace(/\/+$/, ''), chap: null, chapSlug: undefined, generic: true } : null;
  // the number from that chapter part, where there is one: a series named "ch-3-boys" is not on chapter 3
  const chap = genericChapter(tail ? tail[0] : u.pathname);
  return { siteId: u.hostname, slug, chap, chapSlug: chap === null ? undefined : u.pathname, generic: true };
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

/**
 * What an address is for the 5-s read: another page of the same chapter (a reader's page number, a #page)
 * is still it; another chapter or series is not. Only what the address itself says: the series and number
 * of a chapter id are learnt meanwhile, and would change the key in the middle of a read.
 */
export function readingKey(url) {
  const [bare] = String(url).split('#');
  const m = matchUrl(bare);
  return m?.kind === 'chapter' ? [m.siteId, m.cid ?? `${m.slug}|${m.chapSlug ?? m.chap}`].join('|') : bare;
}

/** The "episode-1" of "/manga/x-episode-1-the-legend", as words: where the series' name has it too, it is part of its title. Else null. */
export const chapterWords = (path) => /-((?:chapter|chap|ch|episode|ep)[-_]?\d+)(?=[-_/]|$)[^/]*\/?$/i.exec(path)?.[1].replace(/[-_]/g, ' ').toLowerCase() ?? null;

const MANGA_WORDS = /manga|manhwa|manhua|webtoon|comic|scans?\b|toon/i;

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
  return chaps.size >= 2;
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
    if (isNum(chap)) (aside ? asides : out).push({ chap, url: u.split('#')[0] });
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
