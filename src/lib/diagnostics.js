// Copy diagnostics (Sync settings → Status): what a bug report needs, and nothing from your library:
// no series names, addresses or slugs, no server, username or app password. Sites Shiori has no
// adapter for are named by their host, so they are only counted.
import { getAdapter } from './adapters.js';
import { siteState } from './sitehealth.js';

const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
const ago = (ts, now) => {
  if (!ts) return 'never';
  const h = Math.max(0, Math.round((now - ts) / 3600e3));
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
};

/** Error text may carry an address, your server or your username: those become placeholders. */
export function scrub(text, cfg = {}) {
  let t = String(text || '').replace(/https?:\/\/[^\s"'<>)]+/gi, '<address>');
  if (hostOf(cfg.davUrl)) t = t.split(hostOf(cfg.davUrl)).join('<server>');
  // (a whole word: "me" in "some" would tell it)
  if (cfg.user) t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${cfg.user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu'), '<user>');
  return t.replace(/\d+-[0-9a-f]{32}\.webp/gi, '<cover>'); // (its fingerprint says which series it is)
}

/**
 * @param {object} d
 * @param {Iterable<{id, siteId}>} d.entries  the library's entries (only their site and id are read)
 * @param {object} d.health                   siteHealth (this device's view of each site)
 * @param {object} d.relerr                   failing release checks by entry id
 * @param {boolean|null} d.allSites           whether the browser granted access to all sites
 * @returns {string}
 */
export function diagnostics({ version, browser, cfg = {}, hasToken = false, sync = {}, entries = [], covers = 0, health = {}, relerr = {}, allSites = null, now = Date.now() }) {
  const bySite = new Map();
  let n = 0, failing = 0;
  for (const e of entries) {
    n++;
    const r = bySite.get(e.siteId) || { series: 0, failing: 0 };
    r.series++;
    if (relerr[e.id]) { r.failing++; failing++; }
    bySite.set(e.siteId, r);
  }
  const builtIn = [...bySite].filter(([id]) => getAdapter(id)).sort((a, b) => b[1].series - a[1].series);
  const other = [...bySite].filter(([id]) => !getAdapter(id));
  const site = ([id, r]) => {
    const h = health[id] || {}, s = siteState(h, now);
    const fail = h.fail && s.state !== 'ok' ? `, last failure: ${h.fail.kind} ${ago(h.fail.at, now)}` : '';
    return `  ${id}: ${r.series} series, ${s.state}${r.failing ? `, ${r.failing} failing` : ''}${fail}`;
  };
  const syncOn = !!(cfg.davUrl && cfg.user && hasToken);
  return [
    `Shiori ${version}`,
    `Browser: ${browser}`,
    `Site access: ${allSites === null ? 'unknown' : allSites ? 'all sites' : 'not granted'}`,
    `Sync: ${syncOn ? `set up (WebDAV), automatic ${cfg.autoSync ? 'on' : 'off'}` : 'not set up'}`,
    syncOn ? `Last sync: ${ago(sync.lastOk, now)}, last attempt ${ago(sync.lastAttempt, now)}${sync.authPaused ? ', paused: password refused' : ''}` : null,
    sync.lastError ? `Last sync error: ${scrub(sync.lastError, cfg)}` : null,
    `Release checks: ${cfg.releaseChecks ? `on, folder ${cfg.releaseFolder}${cfg.unreadMin > 1 ? `, told from ${cfg.unreadMin} chapters` : ''}` : 'off'}`,
    `Reading box: ${cfg.pageIndicator === false ? 'off' : `${cfg.boxMode}, ${cfg.boxSide}`}`,
    `Library: ${n} series, ${covers} covers, ${failing} with a failing check`,
    'Sites:',
    ...builtIn.map(site),
    other.length ? `  other sites: ${other.length}, ${other.reduce((s, [, r]) => s + r.series, 0)} series, ${other.reduce((s, [, r]) => s + r.failing, 0)} failing` : null,
  ].filter((l) => l !== null).join('\n');
}
