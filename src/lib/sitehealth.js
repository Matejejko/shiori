// Sites that stop working or move to another domain. What this device knows about each site, where a
// built-in site may have gone, and whether a domain really is that site. Pure: background.js fetches.
//
// health (storage.local 'siteHealth', this device only): { [siteId]: {
//   ok?: ts                       last release check that worked
//   fail?: {at, since, runs, kind, error, to?}  last one that didn't (kind: see failKind), the first since one
//                                 worked, and in how many runs; gone once a check works
//   told?: true                   a notice said so (quiet): not again until a check works
//   visit?: ts                    last time the reading box showed on its pages (it works in your browser)
//   looked?: ts                   last time Shiori looked for its other domains
//   found?: [{host, at, checked, of}]  domains that showed your series (checked of `of`)
//   dismissed?: {host, at}        "Not now" on the notice for that domain
// } }

import { getAdapter, HOST_RE, isSiteDomain, seriesUrl } from './adapters.js';
import { privateUrl } from './cover.js';
import { isBlockedPage } from './releases.js';

const bare = (h) => String(h || '').toLowerCase().replace(/^www\./, '');

/**
 * Why a fetch failed, from the response (or none: not answering).
 * down: no answer (DNS, connection, timeout) · moved: sent to another domain or to a "we moved" page ·
 * blocked: a bot check (works in your browser, and through a tab open there) · busy: too many requests (429) · missing: 404/410 ·
 * error: the site's own error (5xx).
 */
export function failKind({ requested, res, text } = {}) {
  if (!res) return 'down';
  let from = null, to = null;
  try { from = new URL(requested); to = new URL(res.url || requested); } catch { /* keep null */ }
  if (from && to && res.redirected) {
    if (bare(to.hostname) !== bare(from.hostname)) return 'moved';
    // a "we moved" page: a whole part of the address says so (comix: /user/domain-move), not a series name
    if (/(^|\/)(domain[-_]?(move|moved|change)|moved|new[-_]?domains?|domains)(\/|\.|$)/i.test(to.pathname)) return 'moved';
  }
  // Cloudflare's own error page: with a 5xx the site behind it is down (522), with a 429 it asks to slow down (1015): no bot check
  const page = String(text ?? '').slice(0, 8000), cfError = (res.status === 429 || res.status >= 500) && /cf-error-details/i.test(page) && !/cf[_-]chl/i.test(page);
  if (isBlockedPage(page) && !cfError) return 'blocked';
  if (res.status === 429) return 'busy';
  if (res.status === 404 || res.status === 410) return 'missing';
  if (res.status >= 500) return 'error';
  return null; // it answered: anything wrong is the page itself (layout)
}

/** Failure kinds that say the site itself is gone or elsewhere (not one series, not a bot check). */
export const SITE_GONE = new Set(['down', 'moved']);

/** What a site that fails does, after its name (the Sites page, the notice). */
export const FAIL_TEXT = {
  down: 'is not answering', moved: 'sends Shiori elsewhere (a "we moved" page or another site)',
  blocked: 'answers new-chapter checks with a bot check', missing: 'says your series are not there (404)',
  error: 'answers with an error', layout: 'shows no chapter list Shiori can read (its page changed?)',
  busy: 'asks Shiori to slow down (too many requests)',
};

const QUIET_MS = 3 * 86400e3;
/** Checks have failed for days, not only before and after the computer was off for them: "nothing new" may not be true. */
export const quiet = (h = {}, now = Date.now()) => !!h.fail && h.fail.runs >= 3 && now - h.fail.since >= QUIET_MS;

export const isFamily = isSiteDomain; // a domain that is this site (adapters.isSiteDomain)

/** Other domains of a site named in a page (its official domain list, its "we moved" page). */
export function hostsIn(siteId, html) {
  const out = new Set();
  for (const m of String(html).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
    const h = m[1].toLowerCase();
    if (isFamily(siteId, h)) out.add(h);
  }
  return [...out];
}

/** The domains a site may have gone to (6 at most: each is asked), best sources first, without the one in use. */
export function candidates(siteId, { pages = [], listed = [] } = {}) {
  const a = getAdapter(siteId);
  if (!a) return [];
  // sites.json too: only domains of the site's name (a Switch takes no other), or its series would be shown to them
  const all = [...(a.mirrors || []), ...pages.flatMap((p) => hostsIn(siteId, p)), ...listed.filter((h) => isFamily(siteId, String(h).toLowerCase()))];
  const out = [];
  for (const h of all.map((x) => String(x).toLowerCase())) {
    if (out.length >= 6) break; // (a page can name thousands)
    if (bare(h) === bare(a.host) || out.some((o) => bare(o) === bare(h))) continue;
    if (HOST_RE.test(h) && !privateUrl(`https://${h}/`)) out.push(h);
  }
  return out;
}

/** The series' address on another domain of its site. */
export function onHost(url, host) {
  try { const u = new URL(url); u.hostname = host; return u.href; } catch { return null; }
}

/** Does this page show that series? It answered, is no bot check, and names it (not only in the address asked, `url`). */
export function showsSeries(text, entry, url) {
  if (typeof text !== 'string' || isBlockedPage(text)) return false;
  let t = plain(text);
  // a parked domain may echo the address asked ("/title/r0k1-berserk is not here"): that names no series
  const path = (() => { try { return new URL(url).pathname.replace(/\/+$/, '').toLowerCase(); } catch { return ''; } })();
  for (const p of new Set([path, (() => { try { return decodeURIComponent(path); } catch { return path; } })()])) if (p.length > 1) t = t.split(p).join(' ');
  const name = plain(String(entry.name || '')).replace(/\s+/g, ' ').trim().slice(0, 24);
  return name.length >= 3 && t.includes(name);
}
// a page writes "Hell's" as Hell&#x27;s in its HTML and Hell\u0026#039;s in its data (Next.js, React): both read as "hell's"
const plain = (s) => s.toLowerCase().replace(/\\u0026/g, '&').replace(/\\u0027/g, "'").replace(/\\"/g, '"')
  .replace(/&(?:#0*39|#x0*27|apos);/g, "'").replace(/&(?:#0*34|#x0*22|quot);/g, '"').replace(/&(?:#0*38|#x0*26|amp);/g, '&');

/** Verified: at least two of the series checked (or the only one) showed on it. */
export const verified = (checked, of) => of > 0 && checked >= Math.min(2, of);

/**
 * What the Sites page and the notice say about a site, from this device's health and your series there.
 * @returns {{state:'ok'|'blocked'|'gone'|'moved'|'layout'|'unknown', since?:number, to?:string, found?:object}}
 */
export function siteState(h = {}, now = Date.now()) {
  const fail = h.fail && (!h.ok || h.fail.at > h.ok) ? h.fail : null;
  const since = fail?.since || fail?.at; // the first failed check since one worked
  const best = (h.found || []).filter((f) => verified(f.checked, f.of)).sort((x, y) => y.checked - x.checked || y.at - x.at)[0];
  if (fail && SITE_GONE.has(fail.kind)) return { state: best ? 'moved' : 'gone', since, to: best?.host, found: best };
  if (fail && fail.kind === 'blocked') return { state: 'blocked', since };
  if (fail) return { state: 'layout', since };
  if (h.ok || h.visit) return { state: 'ok' };
  return { state: 'unknown' };
}

/** Notice for a site that stopped working where another domain of it works (not one you said "Not now" to this week). */
export function moveNotice(siteId, h = {}, now = Date.now()) {
  const s = siteState(h, now);
  if (s.state !== 'moved') return null;
  if (h.dismissed && h.dismissed.host === s.to && now - h.dismissed.at < 7 * 86400e3) return null;
  const a = getAdapter(siteId);
  return { kind: 'moved', id: siteId, name: a ? a.name : siteId, from: a ? a.host : '', to: s.to, checked: s.found.checked, of: s.found.of, why: h.fail.kind };
}

/**
 * Where a built-in site that seems gone may be now: the domains named in its own pages (`pages`: its
 * domain list, its "we moved" page), its mirrors and `listed` ones, each opened with up to 3 of your
 * series there. `fetchText(req, siteId)` fetches (throws on failure; a failure may carry the page as err.text).
 * @returns {Promise<Array<{host, at, checked, of}>>}
 */
export async function findDomains(siteId, { entries, pages = [], listed = [], fetchText, now = Date.now }) {
  const texts = [];
  for (const url of pages) {
    try { texts.push(await fetchText({ url }, siteId)); } catch (err) { if (typeof err.text === 'string') texts.push(err.text); }
  }
  // the ones you read most recently: alive there, and named as the site names them (an old one may be gone from it)
  const mine = entries.filter((e) => e.siteId === siteId && typeof e.name === 'string')
    .sort((a, b) => (Number(b.progress?.ts) || 0) - (Number(a.progress?.ts) || 0)).slice(0, 3);
  const found = [];
  for (const host of candidates(siteId, { pages: texts, listed })) {
    let checked = 0;
    for (const e of mine) {
      const url = onHost(seriesUrl(e, { link: true }), host);
      if (!url) continue;
      try { if (showsSeries(await fetchText({ url }, siteId), e, url)) checked++; } catch { /* not there */ }
    }
    found.push({ host, at: now(), checked, of: mine.length });
  }
  return found;
}

/**
 * Where a site's icon may be, best first: its page's <link rel="…icon"> addresses (the largest, and
 * apple-touch-icon, first), then /favicon.ico. SVG is left out: a worker can't draw it to a canvas.
 */
export function iconLinks(html, base) {
  const found = [];
  for (const tag of String(html || '').match(/<link\b[^<>]*>/gi) || []) {
    const attr = (n) => (tag.match(new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(1).find((v) => v !== undefined);
    const rel = (attr('rel') || '').toLowerCase();
    if (!/\bicon\b|apple-touch-icon/.test(rel)) continue;
    let url;
    try { url = new URL(attr('href') || '', base); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || /\.svg$/i.test(url.pathname) || /svg/i.test(attr('type') || '')) continue;
    const size = Math.max(0, ...(attr('sizes') || '').split(/\s+/).slice(0, 20).map((s) => parseInt(s, 10) || 0));
    found.push({ href: url.href, size: size || (rel.includes('apple-touch-icon') ? 180 : 16) });
  }
  const fallback = new URL('/favicon.ico', base).href;
  return [...new Set([...found.sort((a, b) => b.size - a.size).slice(0, 4).map((f) => f.href), fallback])]; // (the 4 best: a page can't make Shiori ask hundreds)
}
