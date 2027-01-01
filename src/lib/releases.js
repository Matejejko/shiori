// Release checks: fetch a series' chapter list, update latest/next.

import { withField } from './mangapin.js';
import { getAdapter, listRequest, extractChapters, urlsIn, anchorsIn, chapterUrl, originOf, idIn, MAX_PATH } from './adapters.js';
import { locate, seriesOf, freshNext, learnPage } from './tracker.js';
import { pageOf, NO_CHAPTER } from './shapes.js';
import { privateUrl } from './cover.js';

export const CHECK_INTERVAL_MS = 6 * 3600 * 1000;
export const HIATUS_INTERVAL_MS = 7 * 86400e3; // series in Hiatus: does one go on?

/** Cloudflare (and similar) interstitials served with 200/403 instead of the real page. */
export function isBlockedPage(text) {
  const head = String(text).slice(0, 8000);
  return /<title>\s*(Just a moment\.\.\.|Attention Required!|Access denied)/i.test(head)
    || /cf_chl_opt|cf-chl-widget|cf-error-details/i.test(head); // not "challenge-platform": normal pages load that script too
}

const linkOf = (e, ch) => { try { return chapterUrl(e, ch); } catch { return null; /* no link for it */ } };

/**
 * Apply a fetched chapter list to an entry. Returns the new entry, or null if nothing changed.
 * Only `latest`, `next` and `ts` are touched (never the "rest" fields — see merge.js).
 * @param {Array<{chap:number, slug?:string, id?:string}>} chapters
 * `wrong`: the latest chapter you corrected (library.setLatest). A site may go on listing it: it, and any chapter nearer to
 * it than to the latest you know, are skipped until the site lists a newer one.
 */
export function applyChapters(entry, chapters, now = Date.now(), { complete = true, wrong } = {}) {
  let valid = chapters.filter((c) => typeof c.chap === 'number' && Number.isFinite(c.chap) && c.chap >= 0);
  const known = entry.latest?.chap;
  if (wrong > known && !valid.some((c) => c.chap > wrong)) valid = valid.filter((c) => c.chap - known <= wrong - c.chap);
  if (!valid.length) return null;
  let out = entry;
  let changed = false;
  const max = valid.reduce((a, c) => (c.chap > a.chap ? c : a));
  if (!entry.latest || typeof entry.latest.chap !== 'number' || max.chap > entry.latest.chap) {
    const { slug, id, ...keep } = entry.latest || {}; // the old chapter's link fields don't describe the new one
    out = withField(out, 'latest', { ...keep, chap: max.chap, ts: now });
    changed = true;
  }
  const read = entry.progress && typeof entry.progress.chap === 'number' ? entry.progress.chap : -Infinity;
  let ahead = valid.filter((c) => c.chap > read).sort((a, b) => a.chap - b.chap);
  // From a partial list (e.g. Comix exposes only first + latest) the smallest unread chapter
  // is not necessarily the next one: only accept it if it is directly after the read one.
  if (!complete) ahead = ahead.filter((c) => c.chap <= (Number.isFinite(read) ? Math.floor(read) + 1 : 1));
  if (ahead.length) {
    const n = ahead[0], link = linkOf(entry, n);
    // the same chapter: its address changed on the site (a partial list may only show another upload of it),
    // or you moved back since it was found (see freshNext) and the list says it is still the next one
    const moved = complete && link && link !== linkOf(entry, entry.next);
    if (!entry.next || entry.next.chap !== n.chap || moved || (!freshNext(entry) && now > (entry.progress?.ts || 0))) {
      const next = { chap: n.chap };
      if (n.slug && typeof n.slug === 'string') next.slug = n.slug; // (a site's JSON may say anything: a list nested deep enough stopped every sync)
      if (n.id) next.id = String(n.id);
      next.ts = Math.max(now, (entry.next?.ts || 0) + 1); // (one found while the clock ran ahead would win every sync until then)
      out = withField(out, 'next', next);
      changed = true;
    }
  }
  if (!changed) return null;
  return withField(out, 'ts', Math.max(now, entry.ts || 0, out.next?.ts || 0)); // (never older than what it holds)
}

/** Its own address, where that is a series page outside its path (its chapters live elsewhere: Add series on /manga/x/ of a /x-chapter-3/ site) or names the series after the ? (?title_no=95). */
function listPage(e, slug) {
  let u;
  try { u = new URL(e.url); } catch { return null; }
  const p = u.pathname.replace(/\/+$/, '');
  if (!/^https?:$/.test(u.protocol) || u.hostname !== e.siteId || ((p === slug || p.startsWith(`${slug}/`)) && !idIn(e.url))) return null;
  return typeof seriesOf(u.href)?.chap === 'number' ? null : u.href;
}
/**
 * A site Shiori has no adapter for: the series page, from the stored path (as the site writes it:
 * some answer an added "/" with a redirect to plain http) or address. Null on known sites.
 */
function genericSeriesPage(e) {
  // MangaPin's own reader (my.mangapin.com/read/…) draws everything by script: no chapter links to find
  // (a page after a #, "/#/manga/x", is never sent to its site)
  if (getAdapter(e.siteId) || /^\/#/.test(e.slug) || /^(www\.)?my\.mangapin\.com$/i.test(String(e.siteId))) return null;
  const s = String(e.slug ?? '');
  const url = /^https?:\/\//i.test(s) ? s
    : s.startsWith('/') && s !== '/' && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(String(e.siteId)) ? listPage(e, s) ?? originOf(e) + s
      : typeof e.url === 'string' && /^https?:\/\//i.test(e.url) ? e.url : null;
  // the address comes from a sync or an imported file: never this machine or the home network (as covers)
  return url && !privateUrl(url) ? url : null;
}

/** Whether release checks can look this series up: a known site with a chapter list, or any site's series page. */
export const canCheck = (e) => !!(getAdapter(e.siteId)?.list || genericSeriesPage(e));

/**
 * On a site Shiori has no adapter for: this series' chapter links in its page, found the way reading
 * is tracked there (tracker.locate), with their addresses (they are not built from a template).
 */
export function genericChapterLinks(entry, text, baseUrl) {
  const lib = { entries: new Map([[entry.id, entry]]) };
  const out = new Map(), aside = new Map();
  const links = anchorsIn(text, baseUrl);
  learnPage(baseUrl, { links }); // the chapters whose address doesn't say it, by their text
  for (const u of [...urlsIn(text, baseUrl), ...links.map(([href]) => new URL(href)).filter((l) => l.search)]) { // (urlsIn leaves out what follows a ?)
    const { entry: hit, match } = locate(lib, u.href);
    if (!hit || match?.kind !== 'chapter' || typeof match.chap !== 'number' || match.chap >= 5000 /* (an id) */ || NO_CHAPTER.test(pageOf(u).replace(entry.slug, ''))) continue;
    const to = match.aside ? aside : out; // ("season-2-chapter-5" only where there is no "chapter-5")
    if (!to.has(match.chap)) to.set(match.chap, { chap: match.chap, slug: pageOf(u), url: u.href });
  }
  return [...new Map([...aside, ...out]).values()];
}

/**
 * Fetch + parse one series. `fetchText(req)` performs a request ({url, method, headers}).
 * @returns {Promise<{chapters: Array<{chap:number, slug?:string, id?:string, url?:string}>, complete: boolean, locked: number[], none?: boolean}>}
 *   locked: chapters the site lists but still sells (paid early access): not out for you yet; none: the site says it has no chapters
 */
// what a site says of a chapter goes into the synced library: no number or address of a size no chapter has
const fits = (v) => v === undefined || v === null || typeof v === 'number' || (typeof v === 'string' && v.length <= MAX_PATH);
const sane = (list) => list.filter((c) => !(c.chap >= 1e6) && fits(c.slug) && fits(c.id));
export async function fetchChapters(entry, fetchText) {
  const page = genericSeriesPage(entry);
  // a page may list only some chapters (manganato: the newest 50): never complete (see applyChapters)
  if (page) return { chapters: sane(genericChapterLinks(entry, await fetchText({ url: page }), page)), complete: false, locked: [] };
  const reqs = listRequest(entry);
  if (!reqs) throw new Error(`${entry.siteId}: release checks not supported for this site`);
  const all = new Map();
  let ctx = {};
  let complete = false, locked = [], none = false;
  for (const req of reqs) {
    const r = typeof req === 'function' ? req(ctx) : req;
    if (!r) continue;
    const text = await fetchText(r);
    const res = extractChapters(entry, text, r, ctx);
    if (res.ctx) ctx = { ...ctx, ...res.ctx };
    locked = [...locked, ...res.locked];
    none ||= res.none;
    for (const c of res.chapters) {
      const had = all.get(c.chap); // of several uploads of the next chapter, the one already linked stays
      if (!had || (res.complete && !(entry.next?.chap === c.chap && linkOf(entry, had) === linkOf(entry, entry.next)))) all.set(c.chap, c);
    }
    if (res.complete && res.chapters.length) complete = true;
  }
  return { chapters: sane([...all.values()]), complete, locked, none };
}

/** Which entries are due for a check. `checked` = {id: lastCheckTs}. */
export function dueEntries(lib, { folder = 1, checked = {}, now = Date.now(), interval = CHECK_INTERVAL_MS } = {}) {
  const out = [];
  for (const id of lib.order) {
    const e = lib.entries.get(id);
    if (!e || e.folder !== folder || !canCheck(e)) continue;
    if (Math.abs(now - (checked[id] || 0)) < interval) continue; // (abs: a time noted while the clock ran ahead holds nothing back)
    out.push(e);
  }
  return out;
}
