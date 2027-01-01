// Adapter engine over the declarative table in sites.js: parse URLs, build URLs, extract
// chapter lists from raw HTML/JSON (no DOMParser in service workers, so text + regex).
//
// MangaPin URL rules (from its web app): a slug starting with http(s):// is used as-is
// (host swapped to the site's current host when it is not one of the site's hosts); a slug
// starting with "/" is resolved against the host; otherwise the site's template applies.
// For raw-hostname siteIds (generic sites) MangaPin stores the full path as slug.

import { SITES } from './sites.js';
import { privateUrl } from './cover.js';
import { withoutChapter } from './shapes.js';

const bare = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
const isAbs = (s) => /^https?:\/\//i.test(s);

const cache = new Map();
function compiled(id) {
  if (cache.has(id)) return cache.get(id);
  const s = getAdapter(id);
  const c = {
    seriesRe: (s.seriesRe || []).map((r) => new RegExp(r, 'i')),
    chapterRe: (s.chapterRe || []).map((r) => new RegExp(r, 'i')),
    hosts: [s.host, ...(s.mirrors || []), ...(s.legacyHosts || [])].map(bare),
  };
  cache.set(id, c);
  return c;
}

// The domain a built-in site is used on, where you switched it (library.sites, synced; the background
// keeps this current). Its own domain then counts as an old one: addresses there are rebuilt on the new.
export const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
let moved = {};
/**
 * A domain that is this built-in site: one of its own, or its name pattern (`family`, else its host's name
 * with any ending: comix.*), never this machine or the home network. Synced choices and found domains must be.
 */
export function isSiteDomain(siteId, host) {
  const s = Object.prototype.hasOwnProperty.call(SITES, siteId) ? SITES[siteId] : null;
  const h = String(host || '').toLowerCase();
  if (!s || !HOST_RE.test(h) || privateUrl(`https://${h}/`)) return false;
  if ([s.host, ...(s.mirrors || []), ...(s.legacyHosts || [])].map(bare).includes(bare(h))) return true;
  const family = s.family || `^(www\\.)?${bare(s.host).split('.').slice(0, -1).join('\\.')}\\.[a-z]{2,}$`;
  return new RegExp(family, 'i').test(h);
}

export function setSiteHosts(sites) {
  const next = {};
  for (const [id, v] of Object.entries(sites && typeof sites === 'object' ? sites : {})) {
    const h = v && typeof v.host === 'string' ? v.host.toLowerCase() : '';
    // a synced or imported choice is only ever one of the site's own domains (a crafted file can't send you elsewhere)
    if (isSiteDomain(id, h) && bare(h) !== bare(SITES[id].host)) next[id] = h;
  }
  if (JSON.stringify(next) !== JSON.stringify(moved)) { moved = next; cache.clear(); }
}

export function getAdapter(siteId) {
  if (typeof siteId !== 'string' || !Object.prototype.hasOwnProperty.call(SITES, siteId)) return null;
  const s = SITES[siteId], h = moved[siteId];
  if (!h) return { id: siteId, ...s };
  return { id: siteId, ...s, host: h, mirrors: (s.mirrors || []).filter((m) => bare(m) !== bare(h)), legacyHosts: [s.host, ...(s.legacyHosts || [])].filter((m) => bare(m) !== bare(h)) };
}

/**
 * A stored address of a built-in site on the domain in use (an old domain's address rebuilt there). Null when it is no page of a
 * series there: an imported file may name any address (a look-alike, or one that does something when opened).
 */
export function liveUrl(siteId, url) {
  const a = getAdapter(siteId);
  if (!a || typeof url !== 'string') return url;
  const m = matchUrl(url);
  if (m?.siteId !== siteId || !m.kind) return null;
  const u = new URL(url);
  if (!(a.legacyHosts || []).map(bare).includes(bare(u.hostname))) return url;
  u.hostname = a.host;
  return u.href;
}
export function siteName(siteId) { const a = getAdapter(siteId); return a ? a.name : siteId; }

export function adapterForHost(hostname) {
  const h = bare(hostname);
  // (only domains Shiori lists, and the one you switched to: anyone can register another of a site's name)
  for (const id of Object.keys(SITES)) if (compiled(id).hosts.includes(h)) return getAdapter(id);
  return null;
}

export function parseChapNumber(s) {
  if (s === undefined || s === null) return null;
  const m = /(\d{1,5})(?:[.-](\d{1,3}))?/.exec(String(s));
  if (!m) return null;
  const n = Number(m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1]);
  return Number.isFinite(n) ? n : null;
}
export function chapToString(chap, sep = '-') {
  const s = Number.isInteger(chap) ? String(chap) : String(Math.round(chap * 1000) / 1000);
  return s.replace('.', sep);
}

// no manga address has a path this long: a page sets its own (replaceState), and a megabyte of "-ch1"
// froze the background (the chapter-tail pattern takes the square of the length, and a site's address is
// parsed again for each of its pinned series), or filled the reading history that syncs
export const MAX_PATH = 2048;

/**
 * Parse a URL. Returns null for unknown hosts, otherwise
 * {siteId, slug, kind:'series'|'chapter'|null, chap?, chapSlug?, cid?}.
 * chap is null on sites whose chapter URLs carry no number (kagane).
 */
export function matchUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.pathname.length > MAX_PATH) return null;
  const a = adapterForHost(u.hostname);
  if (!a) return null;
  const c = compiled(a.id);
  let path = u.pathname;
  try { path = decodeURI(path); } catch { /* keep raw */ }
  for (const re of c.chapterRe) {
    const m = re.exec(path);
    if (!m || !m.groups || !(m.groups.slug || m.groups.cid)) continue;
    const g = m.groups;
    const k = g.cid ? idChapters.get(`${a.id}|${g.cid}`) : null; // an address that doesn't say it all (see learnChapters)
    const out = { siteId: a.id, slug: g.slug || (k && k.slug) || null, kind: 'chapter', chap: g.chap !== undefined ? parseChapNumber(g.chap) : k ? k.chap : null };
    if (g.cslug) out.chapSlug = g.cslug;
    if (g.cid) out.cid = g.cid;
    return out;
  }
  for (const re of c.seriesRe) {
    const m = re.exec(path);
    if (m && m.groups && m.groups.slug) return { siteId: a.id, slug: m.groups.slug, kind: 'series' };
  }
  return { siteId: a.id, slug: null, kind: null };
}

// Chapters whose address doesn't say what they are (Weeb Central, MangaDex: /chapters/<id>, no series and
// no number; MangaFire: no number): learnt from their own pages and from chapter lists, kept by the
// background. `${siteId}|${id}` -> {slug, chap}; the newest 5000.
const idChapters = new Map();
export function learnChapters(siteId, list) {
  let n = 0;
  for (const c of list || []) {
    if (!c || typeof c.id !== 'string' || typeof c.chap !== 'number' || !Number.isFinite(c.chap)) continue;
    const k = `${siteId}|${c.id}`, old = idChapters.get(k);
    const v = { slug: typeof c.slug === 'string' && c.slug ? c.slug : old?.slug, chap: c.chap };
    if (old && old.slug === v.slug && old.chap === v.chap) continue;
    idChapters.delete(k); idChapters.set(k, v); n++;
  }
  while (idChapters.size > 5000) idChapters.delete(idChapters.keys().next().value);
  return n; // how many were new
}
export const learntChapters = () => [...idChapters]; // a list: the browser's storage sorts an object's keys, and the oldest is the first to go
export function setLearntChapters(o) {
  idChapters.clear();
  const list = Array.isArray(o) ? o.filter(Array.isArray) : Object.entries(o && typeof o === 'object' ? o : {}); // (an object: up to 0.7.0)
  for (const [k, v] of list) if (v && typeof v.chap === 'number') idChapters.set(k, { slug: typeof v.slug === 'string' ? v.slug : undefined, chap: v.chap });
}

/**
 * What a page of such a site says about its chapters: a chapter page its own number (in its title) and
 * series (its address, else its link to the series page); any page the chapter links it shows with
 * their number ("Chapter 12"). Only for the series this page belongs to: a home page or a list of the latest
 * chapters belongs to none.
 * @param {{title:string, links:Array<[string,string]>, sure?:boolean}} page  links: [href, text]; sure: the title has
 *   stood for a while. (A reader that changes the address inside the page still shows the title of the chapter before.)
 * @returns {Array<{id:string, slug:string, chap:number}>}
 */
export function chaptersOnPage(url, page) {
  const here = matchUrl(url);
  const a = here && getAdapter(here.siteId);
  if (!a || !a.fromPage || !page) return [];
  const re = new RegExp(a.fromPage, 'i');
  const num = (t) => { const m = re.exec(String(t || '')); const n = m ? Number(m[1]) : NaN; return Number.isFinite(n) ? n : null; };
  const links = (Array.isArray(page.links) ? page.links : []).filter((l) => Array.isArray(l) && typeof l[0] === 'string').map(([h, t]) => [matchUrl(h), t]);
  let slug = here.slug;
  const idOnly = !a.chapterRe.some((re) => re.includes('?<slug>'));
  // a chapter address without its series: the page's own link says which. What was learnt before (here.slug) may come from another page, wrongly
  if (here.kind === 'chapter' && idOnly) {
    const series = links.filter(([m]) => m && m.siteId === a.id && m.kind === 'series' && m.slug).map(([m]) => m.slug);
    if (!series.includes(slug)) slug = series[0] ?? slug;
  }
  if (!slug) return [];
  const out = [];
  if (here.kind === 'chapter' && here.cid) {
    const chap = num(page.title), taken = () => [...idChapters].some(([k, v]) => v.chap === chap && v.slug === slug && k.startsWith(`${a.id}|`) && k !== `${a.id}|${here.cid}`);
    if (chap !== null && (page.sure || !taken())) out.push({ id: here.cid, slug, chap });
  }
  // the series named last before each chapter link: chapters after two or more others are a list of many series (also one
  // the site has not replaced yet, after a change of address inside the page)
  let last = null;
  const after = links.map(([m]) => { if (m?.siteId === a.id && m.kind === 'series' && m.slug) last = m.slug; return last; });
  const many = new Set(after.filter((s, i) => s && s !== slug && links[i][0]?.kind === 'chapter')).size > 1;
  for (const [i, [m, text]] of links.entries()) {
    if (!m || m.siteId !== a.id || m.kind !== 'chapter' || !m.cid || (many && after[i] !== slug)) continue;
    if (m.slug && m.slug !== slug && !(idOnly && after[i] === slug)) continue;
    const chap = num(text);
    if (chap !== null) out.push({ id: m.cid, slug, chap });
  }
  return out;
}

// shortcut: one regex per series slug asked about, kept until the worker sleeps; bound it if libraries reach 50,000
const slugRes = new Map();
/**
 * Parse a chapter URL *for a known series* (sites whose chapter paths do not delimit the slug,
 * e.g. MangaThemesia "/{title}-{N}/"). Returns a matchUrl-shaped chapter match or null.
 */
export function matchChapterForSeries(url, siteId, slug) {
  const a = getAdapter(siteId);
  if (!a || !a.chapterForSlug || !slug) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!compiled(a.id).hosts.includes(bare(u.hostname))) return null;
  let path = u.pathname;
  try { path = decodeURI(path); } catch { /* keep raw */ }
  const key = `${a.id}\n${slug}`; // a page's links are tried against every series of the site: build each once
  if (!slugRes.has(key)) slugRes.set(key, new RegExp(a.chapterForSlug(String(slug).toLowerCase()), 'i'));
  const m = slugRes.get(key).exec(path);
  if (!m) return null;
  const chap = parseChapNumber(m.groups.chap);
  return chap === null ? null : { siteId: a.id, slug, kind: 'chapter', chap, chapSlug: m.groups.cslug };
}

/** The series slug of an entry, resolving MangaPin's URL-or-path slugs for known sites. */
export function entrySlug(entry) {
  const s = String(entry.slug ?? '');
  const a = getAdapter(entry.siteId);
  if (!a || (!isAbs(s) && !s.startsWith('/'))) return s;
  const m = matchUrl(isAbs(s) ? s.replace(/^https?:\/\/[^/]+/i, `https://${a.host}`) : `https://${a.host}${s}`);
  return m && m.slug ? m.slug : s;
}

/** Normalised slug for comparing series (volatile prefixes/suffixes removed). */
export function slugKey(siteId, slug) {
  const a = getAdapter(siteId);
  const s = String(entrySlug({ siteId, slug }) || '');
  if (!a) return s; // (atsu.moe: ids of capitals and small letters, "4UIh" may not be "4uih")
  return a.slugKey ? a.slugKey(s.toLowerCase()) : s.toLowerCase();
}
export function sameSeries(siteId, slugA, slugB) {
  return slugA === slugB || slugKey(siteId, slugA) === slugKey(siteId, slugB);
}

function fill(template, vals) {
  return template.replace(/\{([a-zA-Z]+)\}/g, (_, n) => {
    const v = vals[n];
    if (v === undefined || v === null || v === '') throw new Error('missing ' + n);
    return n === 'chap' || n === 'cid' ? String(v) : String(v).split('/').map(encodeURIComponent).join('/');
  });
}

function resolveMangaPinUrl(a, s, kind) {
  // Absolute: used as-is on the current host or a live mirror. On a legacy host (which may
  // redirect to the homepage, like asuracomic.net) it is re-parsed and rebuilt on the current
  // template; failing that, the host is swapped (MangaPin's rule).
  let u;
  try { u = new URL(s); } catch { return null; }
  const live = [a.host, ...(a.mirrors || [])].map(bare), m = matchUrl(u.href);
  if (live.includes(bare(u.hostname))) return kind === 'series' && !m?.slug ? null : u.href; // (see liveUrl)
  if (m && m.slug && kind === 'series' && m.kind === 'series') return seriesUrl({ siteId: a.id, slug: m.slug });
  if (m && m.slug && kind === 'chapter' && m.kind === 'chapter') return chapterUrl({ siteId: a.id, slug: m.slug }, { chap: m.chap, slug: m.chapSlug, id: m.cid });
  u.hostname = a.host;
  return u.href;
}

/**
 * Series URL from siteId + slug (MangaPin rules). `link: true` gives the user-facing variant
 * (e.g. Thunderscans without its rotating id, which redirects to the current URL).
 * Generic sites: only when the slug is a path or URL (MangaPin's local-site behaviour).
 */
export function seriesUrl(entry, { link = false } = {}) {
  const s = String(entry.slug ?? '');
  if (!s) return null;
  const a = getAdapter(entry.siteId);
  if (!a) {
    const host = String(entry.siteId || '');
    if (isAbs(s)) return s;
    if (s.startsWith('/') && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) return `${originOf(entry)}${s}${/\/$|[?#]/.test(s) ? '' : '/'}`;
    return null;
  }
  if (isAbs(s)) return resolveMangaPinUrl(a, s, 'series');
  if (s.startsWith('/')) return matchUrl(`https://${a.host}${s}`)?.slug ? `https://${a.host}${s}` : null; // (see liveUrl)
  const slug = link && a.linkSlug === 'base' && a.slugBase ? a.slugBase(s) : s;
  try { return `https://${a.host}${fill(a.seriesUrl, { slug })}`; } catch { return null; }
}

/** Where a series of a site without an adapter is: its own address says it for a site on http only, or on a port of its own. */
export function originOf(entry) {
  let u = null;
  try { u = new URL(entry.url); } catch { /* none */ }
  return u && u.hostname === entry.siteId && /^https?:$/.test(u.protocol) ? u.origin : `https://${entry.siteId}`;
}

/**
 * Chapter URL for an entry and a MangaPin chapter object ({chap, slug?, id?}).
 * Tries the site's templates in order; null when no template can be filled (e.g. Comix
 * needs the chapter id, which only the site knows).
 */
export function chapterUrl(entry, ch) {
  if (!ch) return null;
  const a = getAdapter(entry.siteId);
  const cs = ch.slug !== undefined && ch.slug !== null ? String(ch.slug) : '';
  if (!a) {
    if (isAbs(cs)) return cs;
    return cs.startsWith('/') && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(String(entry.siteId)) ? originOf(entry) + cs : null;
  }
  if (isAbs(cs)) return resolveMangaPinUrl(a, cs, 'chapter');
  if (cs.startsWith('/')) return `https://${a.host}${cs}`;
  const slug = entrySlug(entry);
  const vals = {
    slug, slugBase: a.slugBase ? a.slugBase(slug) : slug, cslug: cs || undefined, cid: ch.id,
    chap: typeof ch.chap === 'number' && Number.isFinite(ch.chap) ? chapToString(ch.chap, a.chapSep || '-') : undefined,
  };
  for (const t of a.chapterUrl || []) {
    try { return `https://${a.host}${fill(t, vals)}`; } catch { /* next template */ }
  }
  return null;
}

/** Requests (or ctx => request functions) that fetch the chapter list; null if unsupported. */
export function listRequest(entry) {
  const a = getAdapter(entry.siteId);
  if (!a || !a.list) return null;
  const e = { ...entry, slug: entrySlug(entry) };
  if (a.list.requests) return a.list.requests(e, a).filter((r) => r !== null);
  const url = seriesUrl(e);
  return url ? [{ url }] : null;
}

// Every URL-ish string in the text (HTML attributes, JSON strings with escaped slashes).
const URLISH = /(?:(?:https?:)?\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d{1,5})?)?(?:\/[A-Za-z0-9._~%!$&'()*+,;=:@\u00a1-\u1fff\u3001-\uffff-]+)+\/?/gi;
const unescapeText = (t) => t.replace(/\\u([0-9a-f]{4})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))).replace(/\\\//g, '/').replace(/&#x2[fF];|&#47;/g, '/').replace(/&amp;/g, '&');

/** A page's links, as [absolute address, its text]: what tracker learnPage reads. */
export function anchorsIn(html, base) {
  const out = [];
  for (const [, attrs, inner] of String(html).matchAll(/<a\s([^<>]{1,2000})>((?:(?!<\/a>)[^]){0,400})/gi)) {
    const m = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (m) { try { out.push([new URL(decodeHtml(m[1] ?? m[2]), base).href, decodeHtml(inner.replace(/<[^<>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 80)]); } catch { /* not an address */ } }
    if (out.length >= 3000) break;
  }
  return out;
}

/** Every URL-ish string in a page/JSON body, made absolute against `base`. */
export function urlsIn(text, base) {
  const out = [];
  for (const m of unescapeText(String(text)).matchAll(URLISH)) { try { out.push(new URL(m[0], base)); } catch { /* not a URL */ } }
  return out;
}

/** Chapter links of *this* series found anywhere in a page/JSON body, deduplicated by number. */
export function extractChapterLinks(entry, text, baseUrl) {
  const a = getAdapter(entry.siteId);
  if (!a) return [];
  const hosts = compiled(a.id).hosts;
  const want = slugKey(entry.siteId, entry.slug);
  const out = new Map();
  for (const u of urlsIn(text, baseUrl || `https://${a.host}/`)) {
    if (!hosts.includes(bare(u.hostname))) continue;
    let hit = matchUrl(u.href);
    if (!hit || hit.kind !== 'chapter' || hit.chap === null || slugKey(a.id, hit.slug) !== want) hit = matchChapterForSeries(u.href, a.id, entry.slug);
    if (!hit || hit.kind !== 'chapter' || hit.chap === null) continue;
    if (!out.has(hit.chap)) out.set(hit.chap, { chap: hit.chap, slug: hit.chapSlug, id: hit.cid, url: u.href });
  }
  return [...out.values()];
}

const helpers = { extractChapterLinks, parseChapNumber };

/** Parse one fetched response. Returns {chapters, complete, locked, none, ctx?} (locked, none: see fetchChapters). */
export function extractChapters(entry, text, req, ctx = {}) {
  const a = getAdapter(entry.siteId);
  if (!a || !a.list) return { chapters: [], complete: false, locked: [], none: false };
  const e = { ...entry, slug: entrySlug(entry) };
  const r = a.list.parse ? a.list.parse(e, text, req, ctx, helpers) || {} : { chapters: extractChapterLinks(e, text, req.url) };
  return { chapters: r.chapters || [], complete: r.complete ?? a.list.complete !== false, locked: r.locked || [], none: r.none === true, ctx: r.ctx };
}

/** Which series an address names after the ? (?titleId=183559): a site Shiori doesn't know may tell its series apart only there. */
export const idIn = (url) => [...String(url || '').matchAll(/[?&]((?!chap|ch_?id|ep|page|user|session|ref)(?:[a-z_]*id|title_no)=\d+)/gi)].map((m) => m[1]).join('&');
/** Do two addresses name different series there (?titleId=1, ?titleId=2)? Not where only one of them has such an id. */
export function idsDiffer(a, b) {
  const ids = (u) => new Map(idIn(u).toLowerCase().split('&').filter(Boolean).map((p) => p.split('=')));
  const x = ids(a);
  return [...ids(b)].some(([k, v]) => x.has(k) && x.get(k) !== v);
}
/** The series address to keep: the page itself, except on sites whose addresses rotate (their stable form). */
export const keepUrl = (siteId, slug, match, href) => (!getAdapter(siteId) && String(slug).includes('?') ? withoutChapter(href) : !getAdapter(siteId) && String(slug).startsWith('/') ? new URL(href).origin + slug + (idIn(href) && `?${idIn(href)}`) // the series path as the site writes it (an added "/" can redirect to plain http)
  : match && match.kind === 'series' && getAdapter(siteId)?.linkSlug !== 'base' ? href.split('#')[0] : seriesUrl({ siteId, slug }, { link: true }) || undefined);

// ---- covers for series that have none ----------------------------------------------------

/** The page or API that shows this series' cover (site-specific, else the series page). */
export function coverSource(entry) {
  const a = getAdapter(entry.siteId);
  return a?.cover ? a.cover.url(entry, a) : liveUrl(entry.siteId, entry.url) || seriesUrl(entry, { link: true }) || null;
}

/** The cover image URL in that page/API response, absolute and http(s), or null. */
export function coverFromResponse(entry, text, base) {
  const a = getAdapter(entry.siteId);
  const u = a?.cover ? a.cover.pick(text, entry) : metaImage(text) || itemImage(text);
  if (typeof u !== 'string' || !u) return null;
  try { const r = new URL(u, base); return /^https?:$/.test(r.protocol) ? r.href : null; } catch { return null; }
}

/** The page's own image (schema.org itemprop="image": MangaThemesia's series cover) when it has no link preview. */
function itemImage(html) {
  for (const [tag] of String(html).matchAll(/<img\b[^<>]*>/gi)) {
    if (!/\bitemprop\s*=\s*["']image["']/i.test(tag)) continue;
    const c = /\ssrc\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (c) return c[1].replace(/&amp;/g, '&');
  }
  return null;
}

// in a name, from a page, a file or typed: control characters show as boxes, and U+202E turns the text after it around
export const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g; // (\t…\r: spaces)

/** Page title -> series name: drop "Read … Online", "- Arenascans"-style site suffixes. */
export function cleanName(s, hostname = '', chapterPage = false) {
  let n = String(s || '').replace(CONTROLS, '').replace(/\s+/g, ' ').trim();
  n = n.replace(/^read\s+(?!or\b)/i, '').replace(/(?:\s*[|–—]|\s+-)\s*(read|manga|manhwa|manhua|comic|webtoon|scans?)\b.*$/i, '');
  n = n.replace(/\s+(manga|manhwa|manhua)\s*(\[latest chapters\]|online)?$/i, '').replace(/\s*\[latest chapters\]$/i, '');
  const label = hostname.toLowerCase().replace(/^www\./, '').split('.')[0].replace(/[^a-z0-9]/g, '');
  const m = /^(.*\S)\s+[|–—-]\s+([^|–—-]+)$/.exec(n);
  if (m && label.length >= 4) {
    const suffix = m[2].toLowerCase().replace(/[^a-z0-9]/g, '');
    if (suffix && (suffix.startsWith(label) || label.startsWith(suffix))) n = m[1];
  }
  // pinned from a chapter page: "Title Chapter 12" is the series "Title", also with the chapter's name or the site after it
  if (chapterPage) n = n.replace(/\s*(?:[-–—|·:]\s*)?(?:\b(?:chapter|ch\.?|episode|ep\.?|cap[ií]tulo|cap\.?|chapitre|kapitel|capitolo|bab|b[oö]l[uü]m|ch[uư][oơ]ng|rozdzia[lł])\s*\d+(?:\.\d+)?|(?<!\d)\d+\s?(?:화|話|话))(?:\s*[|:·–—].*|\s+-\s.*)?\s*$/i, '');
  return n.trim().slice(0, 300);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };
const decodeHtml = (t) => t.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, k) => {
  if (k[0] !== '#') return ENTITIES[k.toLowerCase()] ?? m;
  const n = k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : Number(k.slice(1));
  return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
});
/** The text of the first <tag>…</tag>, its inner tags dropped; looked for within 2,000 characters (a title is short). */
function firstText(html, tag) {
  const open = new RegExp(`<${tag}\\b[^<>]*>`, 'i').exec(html);
  if (!open) return '';
  const rest = html.slice(open.index + open[0].length, open.index + open[0].length + 2000);
  const end = new RegExp(`</${tag}\\s*>`, 'i').exec(rest);
  return end ? decodeHtml(rest.slice(0, end.index).replace(/<[^<>]*>/g, ' ')).replace(/\s+/g, ' ').trim() : '';
}
// what a browser doesn't show: an <h1> in a comment, a script's string or a template is not the page's
const HIDDEN = /<!--[\s\S]*?(?:-->|$)|<(script|style|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
/** A page's candidates for the series name, read from its HTML as text (no DOM in the background): its first <h1>, link-preview title and <title>. */
export function htmlTitles(html) {
  const s = String(html).replace(HIDDEN, ' ');
  let ogTitle = '';
  for (const [tag] of s.matchAll(/<meta\b[^<>]*>/gi)) {
    if (!/(?:property|name)\s*=\s*["'](?:og:title|twitter:title)["']/i.test(tag)) continue;
    const c = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (c) { ogTitle = decodeHtml((c[1] ?? c[2]).slice(0, 2000)).replace(/\s+/g, ' ').trim(); break; } // (a title is short, as in firstText)
  }
  return { h1: firstText(s, 'h1'), ogTitle, title: firstText(s, 'title') };
}

/** The link-preview image a page declares (og:image / twitter:image), in either attribute order. */
function metaImage(html) {
  for (const [tag] of String(html).matchAll(/<meta\b[^<>]*>/gi)) {
    if (!/(?:property|name)\s*=\s*["'](?:og:image(?::secure_url|:url)?|twitter:image)["']/i.test(tag)) continue;
    const c = /content\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (c) return c[1].replace(/&amp;/g, '&');
  }
  return null;
}
