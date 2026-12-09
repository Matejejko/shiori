// Sites that stop working or move to another domain. What this device knows about each site, where a
// built-in site may have gone, and whether a domain really is that site. Pure: background.js fetches.
//
// health (storage.local 'siteHealth', this device only): { [siteId]: {
//   ok?: ts                       last release check that worked
//   fail?: {at, kind, error, to?} last one that didn't (kind: see failKind)
//   visit?: ts                    last time the reading box showed on its pages (it works in your browser)
//   looked?: ts                   last time Shiori looked for its other domains
//   found?: [{host, at, checked, of}]  domains that showed your series (checked of `of`)
//   dismissed?: {host, at}        "Not now" on the notice for that domain
// } }

import { getAdapter, HOST_RE } from './adapters.js';
import { privateUrl } from './cover.js';

const bare = (h) => String(h || '').toLowerCase().replace(/^www\./, '');

/**
 * Why a fetch failed, from the response (or none: not answering).
 * down: no answer (DNS, connection, timeout) · moved: sent to another domain or to a "we moved" page ·
 * blocked: a bot check (works in your browser) · missing: 404/410 · error: the site's own error (5xx).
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
  if (text !== undefined && isBlocked(text)) return 'blocked';
  if (res.status === 404 || res.status === 410) return 'missing';
  if (res.status >= 500) return 'error';
  return null; // it answered: anything wrong is the page itself (layout)
}
const isBlocked = (text) => /<title>\s*(Just a moment\.\.\.|Attention Required!|Access denied)/i.test(String(text).slice(0, 8000))
  || /cf_chl_opt|cf-chl-widget|cf-error-details/i.test(String(text).slice(0, 8000));

/** Failure kinds that say the site itself is gone or elsewhere (not one series, not a bot check). */
export const SITE_GONE = new Set(['down', 'moved']);

/** Domains that are this site: its own family pattern, else its host's name with any ending (comix.*). */
function familyRe(a) {
  if (a.family) return new RegExp(a.family, 'i');
  const name = bare(a.host).split('.').slice(0, -1).join('\\.');
  return new RegExp(`^(www\\.)?${name}\\.[a-z]{2,}$`, 'i');
}
export function isFamily(siteId, host) {
  const a = getAdapter(siteId);
  return !!a && HOST_RE.test(host) && familyRe(a).test(host) && !privateUrl(`https://${host}/`);
}

/** Other domains of a site named in a page (its official domain list, its "we moved" page). */
export function hostsIn(siteId, html) {
  const out = new Set();
  for (const m of String(html).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
    const h = m[1].toLowerCase();
    if (isFamily(siteId, h)) out.add(h);
  }
  return [...out];
}

/** The domains a site may have gone to, best sources first, without the one in use. */
export function candidates(siteId, { pages = [], listed = [] } = {}) {
  const a = getAdapter(siteId);
  if (!a) return [];
  const all = [...(a.mirrors || []), ...pages.flatMap((p) => hostsIn(siteId, p)), ...listed];
  const out = [];
  for (const h of all.map((x) => String(x).toLowerCase())) {
    if (bare(h) === bare(a.host) || out.some((o) => bare(o) === bare(h))) continue;
    if (HOST_RE.test(h) && !privateUrl(`https://${h}/`)) out.push(h);
  }
  return out;
}

/** The series' address on another domain of its site. */
export function onHost(url, host) {
  try { const u = new URL(url); u.hostname = host; return u.href; } catch { return null; }
}

/** Does this page show that series? It answered, is no bot check, and names it. */
export function showsSeries(text, entry) {
  if (typeof text !== 'string' || isBlocked(text)) return false;
  const t = text.toLowerCase();
  const name = String(entry.name || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 24);
  return name.length >= 3 && t.includes(name);
}

/** Verified: at least two of the series checked (or the only one) showed on it. */
export const verified = (checked, of) => of > 0 && checked >= Math.min(2, of);

/**
 * What the Sites page and the notice say about a site, from this device's health and your series there.
 * @returns {{state:'ok'|'blocked'|'gone'|'moved'|'layout'|'unknown', since?:number, to?:string, found?:object}}
 */
export function siteState(h = {}, now = Date.now()) {
  const fail = h.fail && (!h.ok || h.fail.at > h.ok) ? h.fail : null;
  const best = (h.found || []).filter((f) => verified(f.checked, f.of)).sort((x, y) => y.checked - x.checked || y.at - x.at)[0];
  if (fail && SITE_GONE.has(fail.kind)) return { state: best ? 'moved' : 'gone', since: fail.at, to: best?.host, found: best };
  if (fail && fail.kind === 'blocked') return { state: 'blocked', since: fail.at };
  if (fail) return { state: 'layout', since: fail.at };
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
