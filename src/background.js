// Shiori background: the only place that does network I/O or writes the library.
// Chrome: MV3 service worker. Firefox 128+: event page (background.scripts). Both ES modules.

import { Store } from './lib/store.js';
import { WebDav, findDavRoot } from './lib/webdav.js';
import { normalizeTag, normalizeTags, tagKey, folderChoices, HIATUS, PLANNED, COMPLETED } from './lib/labels.js';
import { syncOnce, listBackups, readBackup } from './lib/sync.js';
import { planImport, exportBackup, editEntry, setProgress, setLatest, trashEntry, trashEntries, keepOne, titleKey, restoreEntry, takeSeen, purgeTrash, addEntry, newId, findBySeries, isUnread, cameBack, moveEntry, countRead, surprises, adoptKnown, folderDates, GONE } from './lib/library.js';
import { exportFileName, ENTRY_FIELD_ORDER } from './lib/mangapin.js';
import { planCsv, libraryCsv } from './lib/csv.js';
import { makeCover, fetchImage, privateUrl, guardRules, GUARD_IDS } from './lib/cover.js';
import { locate, trackVisit, seriesOf, trackerHost, chapterSeries, seenFor, noteSeen, pageInfo, readTarget, nextOf, seriesChapters, farRead, nextUp, pageAction, genericCandidate, genericPage, readingKey, freshNext, learnPage, worthLearning, seriesLink } from './lib/tracker.js';
import { dropHash, pageOf, plainPath, shapeOf, taughtAll, setTaught, titleChapter } from './lib/shapes.js';
import { renderPageIndicator, ACCENTS, DEFAULT_ACCENT, accentOf } from './lib/page-indicator.js';
import { applyChapters, fetchChapters, dueEntries, canCheck, isBlockedPage, CHECK_INTERVAL_MS, HIATUS_INTERVAL_MS } from './lib/releases.js';
import { seriesUrl, chapterUrl, getAdapter, siteName, matchUrl, coverSource, coverFromResponse, setSiteHosts, liveUrl, idsDiffer, learnChapters, learntChapters, setLearntChapters, chaptersOnPage, HOST_RE, htmlTitles, anchorsIn, keepUrl, CONTROLS, cleanName } from './lib/adapters.js';
import { b64ToBytes } from './lib/base64.js';
import { titleIn, likeAddresses, ID_SITES } from './lib/move-all.js';
import { failKind, isFamily, findDomains, verified, moveNotice, siteState, quiet, SITE_GONE, iconLinks } from './lib/sitehealth.js';
import { SITES } from './lib/sites.js';
import { seriesKey } from './lib/merge.js';
import { diagnostics } from './lib/diagnostics.js';

const api = globalThis.browser ?? globalThis.chrome;
// the token and the library are for Shiori's own pages and this worker, not for code injected into web
// pages (the reading box never reads storage): a compromised page renderer can't read them (Chrome)
api.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch?.(() => {});
const VERSION = '1.0.0'; // as in manifest.json, but of this file: Chrome can go on running an older one (finishUpdate, ui/dom.js)
const store = new Store(api.storage.local);
// Shiori's own requests never reach this machine or the home network, not even by a redirect, but those to the sync
// server: browser rules (cover.js guardRules), set before anything is asked.
const guarding = !!api.declarativeNetRequest?.updateSessionRules;
const own = new URL(api.runtime.getURL('/')).hostname; // who asks, to the browser: Chromium's extension id, Firefox's internal one
let guard = Promise.resolve();
const setGuard = (...syncUrls) => (guarding ? (guard = guard
  .then(() => api.declarativeNetRequest.updateSessionRules({ removeRuleIds: GUARD_IDS, addRules: guardRules(own, syncUrls) }))
  .catch((e) => console.warn('[shiori guard]', e))) : guard);
// another sync server, by Save or anything else that writes the settings: it is the one let through
api.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.cfg && ch.cfg.newValue?.davUrl !== ch.cfg.oldValue?.davUrl) setGuard(ch.cfg.newValue?.davUrl); });
// the domain each built-in site is used on (synced, Settings → Sites): every address Shiori builds or
// recognises follows it, so page and tracking work waits for it after the worker wakes
const sitesReady = Promise.all([
  store.loadLibrary().then((l) => setSiteHosts(l.sites), () => {}),
  api.storage.local.get('chapterIds').then((o) => setLearntChapters(o.chapterIds), () => {}), // see learnFromPage
  api.storage.session.get('taught').then((o) => setTaught(o.taught), () => {}),
  store.getConfig().then((c) => setGuard(c.davUrl), () => setGuard()), // and all work waits for the rules above
]);
// series pinned on a site before it was built in (stored by host name) move to the built-in site:
// on start, and after a sync or import brings such series in
const adopt = () => store.withLock(async () => { const lib = await store.loadLibrary(); if (adoptKnown(lib)) await store.saveLibrary(lib); }).catch(() => {});
sitesReady.then(adopt);

const SYNC_DEBOUNCE_MS = 5000;
const SYNC_PERIOD_MIN = 15;
const RELEASE_TICK_MIN = 30; // due entries (last checked > 6h ago) are checked on each tick
const HOST_GAP_MS = 1500;    // politeness delay between requests to the same site

// ---------------------------------------------------------------------------------------
// alarms + lifecycle

async function ensureAlarms() {
  const want = { sync: SYNC_PERIOD_MIN, releases: RELEASE_TICK_MIN };
  for (const [name, period] of Object.entries(want)) {
    const a = await api.alarms.get(name);
    // (set while the clock ran ahead, it would stay that far away)
    if (!a || a.periodInMinutes !== period || a.scheduledTime > Date.now() + period * 60e3) api.alarms.create(name, { periodInMinutes: period, delayInMinutes: 1 });
  }
}
api.runtime.onInstalled.addListener(({ reason }) => { ensureAlarms(); updateBadge(); if (reason === 'update') openChapters().catch(() => {}); });
api.runtime.onStartup.addListener(() => { ensureAlarms(); updateBadge(); scheduleSync(SYNC_DEBOUNCE_MS); });
ensureAlarms();
// a worker killed mid-sync must not leave "Syncing…" forever: not in storage, not on a page open meanwhile
const wasSyncing = store.getSyncState().then((s) => s.running, () => false); // (read before the reset below)
store.setSyncState({ running: false });
wasSyncing.then((was) => { if (was) broadcast({ type: 'sync', running: false }); });

api.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sync') runSync('alarm');
  else if (a.name === 'releases') {
    remindBackup().catch((e) => console.warn('[shiori backup]', e));
    checkUpdate().catch((e) => console.warn('[shiori update]', e));
    if (navigator.onLine === false) return; // woken up before its Wi-Fi: every series would "fail", the next tick is soon enough
    remindSync().catch((e) => console.warn('[shiori sync]', e));
    Promise.resolve(runReleaseChecks({})).finally(() => fillMissingCovers().catch((e) => console.warn('[shiori covers]', e)));
  }
  else if (a.name === 'sync-debounce') runSync('debounce');
});

// ---------------------------------------------------------------------------------------
// change notifications -> debounced sync + badge

let debounceTimer = null;
function scheduleSync(ms = SYNC_DEBOUNCE_MS) {
  // a release run saves a series every few seconds: one sync a minute then, not one per new chapter
  if (runsGoing) { if (debounceTimer) return; ms = 60e3; }
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { debounceTimer = null; runSync('change'); }, ms);
  // backstop in case the worker is suspended before the timer fires (alarms have a 30s floor)
  api.alarms.create('sync-debounce', { delayInMinutes: Math.max(0.5, ms / 60e3) });
}
// the reading box on open manga pages follows changes made elsewhere (a correction, a release
// check, a pin from the popup, a sync, your settings)
let boxRefresh = null;
function refreshBoxes() {
  clearTimeout(boxRefresh);
  boxRefresh = setTimeout(async () => {
    await boxTabsReady;
    if (!boxTabs.size) return;
    // one library load for all the boxes: one each made 10 manga tabs cost 10 loads per save (~1 s at 5,000 series)
    const got = await boxData().catch(() => undefined);
    for (const tabId of boxTabs) api.tabs.get(tabId).then((t) => showIndicator(tabId, t.url, false, got), () => { boxTabs.delete(tabId); saveBoxTabs(); });
  }, 500);
}
store.onChange = (what, lib) => {
  if (lib) setSiteHosts(lib.sites);
  updateBadge(lib);
  if (what === 'library') scheduleSync();
  broadcast({ type: 'changed', what });
  refreshBoxes();
};

// To every open Shiori page. Pages also get each other's requests (send() reaches all of them), so a
// broadcast's type is never a handler's name: a 'notices' broadcast had two open pages asking each other forever.
function broadcast(msg) {
  try { api.runtime.sendMessage(msg).catch(() => {}); } catch { /* no listeners */ }
}

// Notices (ui/notices.js): what a sync or import changed that you may not expect. This device
// only; each stays until you dismiss it or apply its fix. The newest 20.
async function addNotices(list) {
  if (!list.length) return;
  const now = Date.now();
  await editNotices((notices) => newest20([...notices.filter((n) => !list.some((x) => x.kind === n.kind && x.id === n.id)), ...list.map((n, i) => ({ ...n, nid: `${now}-${i}`, at: now }))]));
}
// the newest 20, skips going first: there is one per series, and new chapters looked at with the box off make many
function newest20(list) {
  const out = [...list];
  // (then what an import or sync brought back; sync, a quiet site and an update are told only once)
  const first = (...kinds) => out.findIndex((n) => kinds.includes(n.kind));
  while (out.length > 20) { const i = first('skipped'); out.splice(i < 0 ? Math.max(0, first('progress', 'restored')) : i, 1); }
  return out;
}
// one change at a time: two at once (a sync's and the daily checks') each wrote back the list it read, losing the other's
let noticesChain = Promise.resolve();
function editNotices(fn) {
  const run = noticesChain.then(async () => {
    const { notices = [] } = await api.storage.local.get('notices');
    const next = fn(notices);
    if (next.length === notices.length && next.every((n, i) => n === notices[i])) return;
    await api.storage.local.set({ notices: next });
    broadcast({ type: 'noticesChanged' });
  });
  noticesChain = run.catch(() => {});
  return run;
}

// Without sync the library lives only in this browser, and removing Shiori deletes it: a notice
// asks for a backup a week after the first series, then 30 days after each export or reminder.
const BACKUP_FIRST_MS = 7 * 86400e3, BACKUP_EVERY_MS = 30 * 86400e3;
async function remindBackup(now = Date.now()) {
  const { backupDue } = await api.storage.local.get('backupDue');
  if ((backupDue > now && backupDue <= now + BACKUP_EVERY_MS) || (await davFromSettings()) || !(await store.loadLibrary()).entries.size) return;
  await api.storage.local.set({ backupDue: now + (backupDue ? BACKUP_EVERY_MS : BACKUP_FIRST_MS) });
  if (backupDue) await addNotices([{ kind: 'backup' }]);
}

// Automatic sync that has failed for a day: your computers drift apart, and only a pill says so. Told once, until it works again.
const SYNC_QUIET_MS = 86400e3;
async function remindSync(now = Date.now()) {
  const cfg = await store.getConfig(), st = await store.getSyncState();
  // (not for a day the computer was off: 4 tries at least, unless Shiori stopped trying because the password was refused)
  if (!cfg.autoSync || !st.failSince || now - st.failSince < SYNC_QUIET_MS || !(st.authPaused || st.fails >= 4)) return dropNotice('sync');
  if (st.failTold) return;
  await store.setSyncState({ failTold: true });
  await addNotices([{ kind: 'sync', since: st.failSince, error: st.lastError }]);
}
const dropNotice = (kind) => editNotices((list) => list.filter((n) => n.kind !== kind));

/** Series in Hiatus with a new chapter (library.cameBack): one notice for all of them. */
async function tellHiatus(ids) {
  if (!ids.length) return;
  const now = Date.now(), mine = (n) => n.kind === 'hiatus';
  await editNotices((list) => newest20([...list.filter((n) => !mine(n)), { kind: 'hiatus', ids: [...new Set([...(list.find(mine)?.ids || []), ...ids])], nid: `${now}-h`, at: now }]));
}
/** Those of them that are still news: still in Hiatus, not read since. */
const waiting = (lib, n) => n.ids.map((id) => lib.entries.get(id)).filter((e) => e?.folder === HIATUS && isUnread(e));

async function updateBadge(saved) {
  try {
    const lib = saved || await store.loadLibrary(); // a save hands its library: no second read of it
    const cfg = await store.getConfig();
    let n = 0;
    for (const e of lib.entries.values()) if (e.folder === cfg.releaseFolder && isUnread(e, cfg.unreadMin)) n++;
    await api.action.setBadgeText({ text: n ? String(n) : '' });
    await api.action.setBadgeBackgroundColor({ color: accentOf(cfg) || DEFAULT_ACCENT.light });
  } catch { /* badge is cosmetic */ }
}

// ---------------------------------------------------------------------------------------
// sync

let syncRunning = null;
async function needDav() {
  const dav = await davFromSettings();
  if (!dav) throw new Error('Sync is not set up.');
  return dav;
}
async function davFromSettings() {
  const cfg = await store.getConfig();
  const { secret } = await api.storage.local.get('secret');
  if (secret && secret.token && !secret.origin && cfg.davUrl) await store.setToken(secret.token, cfg.davUrl); // bind a save from before 0.3.2
  const token = await store.getTokenFor(cfg.davUrl); // '' if it was saved for another server (e.g. mid-Save)
  if (!cfg.davUrl || !cfg.user || !token) return null;
  return new WebDav({ url: cfg.davUrl, user: cfg.user, token });
}

// Chrome and Firefox stop a background that has called no extension API for 30 s, and waiting on a fetch doesn't count: long
// network work calls one every 20 s
function keepingAlive(work) {
  const t = setInterval(() => api.runtime.getPlatformInfo().catch(() => {}), 20e3);
  return work().finally(() => clearInterval(t));
}

/** Another password or server was saved while this one was being asked: its answer, or what it now holds, says nothing about the new one. */
async function settingsChanged(dav) {
  const now = dav && await davFromSettings().catch(() => null);
  if (!now || (now.root === dav.root && now.auth === dav.auth)) return null;
  await store.setSyncState({ running: false, dirsOk: false, etag: null, coversOk: false, snapDay: null, docPut: false }); // (as Save sets it)
  scheduleSync();
  return { ok: false, error: 'The sync settings changed meanwhile: sync again.' };
}
const SYNC_WORKS = { failSince: 0, fails: 0, failTold: false };
async function syncFailed(err, dav) {
  const changed = await settingsChanged(dav);
  if (changed) return changed;
  const error = String(err && err.message || err), st = await store.getSyncState();
  if (err?.synced) await dropNotice('sync'); // only a cover: what you read does reach your other computers
  await store.setSyncState({ lastError: error, running: false, ...(err?.synced ? SYNC_WORKS : { failSince: st.failSince || Date.now(), fails: (st.fails || 0) + (navigator.onLine === false ? 0 : 1) }), ...(err && err.kind === 'auth' ? { authPaused: true } : {}) });
  console.warn('[shiori sync] failed:', error);
  return { ok: false, error };
}

function runSync(reason) {
  if (syncRunning) return syncRunning;
  Promise.resolve(api.alarms.clear('sync-debounce')).catch(() => {}); // the 5-s timer got here first: no second round
  syncRunning = (async () => {
    const cfg = await store.getConfig();
    if (reason !== 'manual' && !cfg.autoSync) return { skipped: 'auto sync off' };
    // the server refused the password: no more automatic tries until you Save or press Sync now, because
    // servers lock out the whole address after repeated failed logins (Nextcloud: your phone app too)
    const was = await store.getSyncState();
    if (reason !== 'manual' && was.authPaused) {
      if (!was.failSince) await store.setSyncState({ failSince: Date.now() }); // refused before 0.8.1, which began to note it: remindSync waits for it
      return { skipped: 'password refused' };
    }
    let dav;
    try { dav = await davFromSettings(); } catch (err) { // e.g. an http:// address: say so, don't just not sync
      await store.setSyncState({ lastAttempt: Date.now() });
      return syncFailed(err);
    }
    if (!dav) return { skipped: 'not configured' };
    await store.setSyncState({ lastAttempt: Date.now(), running: true });
    broadcast({ type: 'sync', running: true });
    let told = Promise.resolve();
    try {
      // (a new device's covers at 0.6 s each, or one big upload on a slow link, would be cut off every time)
      const stats = await keepingAlive(() => syncOnce({ store, dav, log: (s) => console.info('[shiori sync]', s), onMerge: (local, m) => {
        // per merge, inside the lock: an import or edit while the sync ran is not a surprise. Told at once: the merge is saved, and the worker may stop during the covers
        const found = surprises(local, m), back = [...m.entries.values()].filter((e) => cameBack(local.entries.get(e.id), e)).map((e) => e.id); // (your other computer's check found it)
        told = told.then(() => addNotices(found)).then(() => tellHiatus(back)).catch((e) => console.warn('[shiori notices]', e));
      } }));
      const changed = await settingsChanged(dav);
      if (changed) return changed;
      await store.setSyncState({ running: false, authPaused: false, ...SYNC_WORKS });
      await dropNotice('sync');
      await adopt();
      return { ok: true, stats };
    } catch (err) {
      return await syncFailed(err, dav);
    } finally {
      // a merge is saved as it happens: its notices stand even when a later step of this sync failed
      await told;
      broadcast({ type: 'sync', running: false });
      updateBadge();
    }
  })().then(async (r) => {
    syncRunning = null;
    // edits made while a successful sync ran were not in it: don't leave them for the 15-min alarm.
    // A failed or skipped sync does not retry by itself (a wrong token would knock every 5 s, and
    // servers lock out IPs for that); the alarm and your next change try again.
    if (r && r.ok && (await store.getSyncState()).dirty && (await davFromSettings())) scheduleSync();
    return r;
  }, (err) => { syncRunning = null; throw err; });
  return syncRunning;
}

// ---------------------------------------------------------------------------------------
// tracking

/** Runs inside the page: chapter-link candidates (links, and URLs in the page's embedded data). */
function pageLinks() {
  const out = new Set();
  for (const a of document.querySelectorAll('a[href]')) out.add(a.href);
  for (const s of document.querySelectorAll('script#initial-data, script#__NEXT_DATA__, script[type="application/json"]')) {
    for (const m of s.textContent.matchAll(/"((?:https?:\/\/|\/)[^"\s\\]{2,300})"/g)) { try { out.add(new URL(m[1], location.href).href); } catch { /* not a URL */ } }
  }
  const meta = (sel) => document.querySelector(sel)?.getAttribute('content') || '';
  // the words a site uses about itself: on a site Shiori has no adapter for, they tell a manga page from a book
  const text = [document.title, meta('meta[name="description"]'), meta('meta[property="og:site_name"]')].join(' ').slice(0, 2000);
  // the page's own "next chapter" (rel=next, or MAL-Sync's page data as comix ships it): trusted even
  // where a chapter number is skipped (ch 63 -> 65), which plain links are not
  let next = document.querySelector('link[rel="next"][href], a[rel="next"][href]')?.href || '';
  for (const s of document.querySelectorAll('script[type="application/json"]')) {
    const m = /"next_chapter_url"\s*:\s*"([^"]+)"/.exec(s.textContent);
    if (m) { try { next = new URL(m[1].replace(/\\\//g, '/'), location.href).href; } catch { /* not a URL */ } }
  }
  return { links: [...out].slice(0, 5000), text, next, href: location.href };
}
const scanPage = async (tabId) => ((await api.scripting.executeScript({ target: { tabId }, func: pageLinks }))[0] || {}).result || { links: [], text: '', next: '' };

/**
 * What the box shows on this page (tracker pageInfo). On a site Shiori has no adapter for, the page
 * itself is asked whether it is a manga series or chapter (tracker genericPage); what it read of the
 * page comes along for the next chapter. retry: it may still be loading its chapter list.
 */
async function boxInfo(tabId, url, lib) {
  const info = pageInfo(lib, url);
  if (info) return { info };
  const tab = await api.tabs.get(tabId).catch(() => null);
  if (!genericCandidate(url, tab?.title)) return { info: null };
  const page = await scanPage(tabId);
  return genericPage(url, page) ? { info: pageInfo(lib, url, { generic: true }), page } : { info: null, retry: true };
}

/**
 * The reading indicator on this tab's page (after any tracking queued before it). Without a known
 * next chapter it looks for one among the page's own links; sites that render their chapter list
 * after loading get one more look a moment later.
 */
const boxTabs = new Set(); // tabs showing the box: an in-page navigation to a page without one removes it
// kept in session storage: the worker sleeps after ~30 s idle and would forget the boxes it must update
const boxTabsReady = api.storage.session.get('boxTabs').then(({ boxTabs: ids = [] }) => { for (const id of ids) boxTabs.add(id); }, () => {});
const saveBoxTabs = () => api.storage.session.set({ boxTabs: [...boxTabs] }).catch(() => {});
// what a box is drawn from (null: boxes are off); the library read whole, under the lock
const boxData = () => store.withLock(async () => {
  const cfg = await store.getConfig();
  return cfg.pageIndicator ? { cfg, lib: await store.loadLibrary() } : null;
});

async function showIndicator(tabId, url, again = true, loaded = undefined) {
  try {
    await sitesReady;
    await learnFromPage(tabId, url);
    const got = loaded !== undefined ? loaded : await boxData(); // (refreshBoxes loads it once for every tab)
    const { info, page, retry } = got ? await boxInfo(tabId, url, got.lib) : {};
    await boxTabsReady;
    if (!info) {
      if (boxTabs.delete(tabId)) { saveBoxTabs(); await api.scripting.executeScript({ target: { tabId }, func: renderPageIndicator, args: [{ url, hide: true }] }); }
      if ((retry || unresolved(url)) && again) setTimeout(() => api.tabs.get(tabId).then((t) => { if (t.url === url) showIndicator(tabId, url, false); }, () => {}), 2000);
      return;
    }
    await findNext(tabId, url, got.lib, info, page);
    info.theme = got.cfg.theme;
    info.accent = accentOf(got.cfg);
    info.defaultAccent = DEFAULT_ACCENT;
    info.url = url;
    // for the box's Pin and Edit forms
    info.folders = folderChoices(got.lib.labels, [...got.lib.entries.values()]);
    info.pinFolder = got.cfg.releaseFolder;
    if (info.state === 'pinned') info.folder = locate(got.lib, url).entry?.folder;
    const h = await getHeld(tabId);
    const he = h && sameRead(h.url, url) && info.state === 'pinned' ? locate(got.lib, url).entry : null; // (not after a delete)
    if (he && he.id === h.id && !(he.progress?.chap >= h.chap)) {
      // waits for your answer, also when it became the next chapter meanwhile (you read the ones before it in
      // another tab): no answer is a No. The sync right after the read, or 5 s back on its tab, count it (trackTab)
      info.held = { chap: h.chap, known: typeof he.progress?.chap === 'number' ? he.progress.chap : null, declined: !!h.declined };
    }
    info.key = pageSeries(got.lib, url); // the box keeps an open form while you stay on this series
    info.boxMode = got.cfg.boxMode;
    info.boxSide = got.cfg.boxSide;
    info.boxHover = got.cfg.boxHover;
    if (info.state === 'pinned') {
      const e = locate(got.lib, url).entry;
      const fname = (n) => (info.folders.find(([k]) => k === n) || [])[1] || `Folder ${n}`;
      info.folderName = fname(e.folder);
      // already finished once: moving it to Completed again asks whether to keep that date
      if (typeof e.endTs === 'number' && e.endTs && e.folder !== COMPLETED) info.finish = { folder: COMPLETED, ts: e.endTs };
      info.name = String(e.name || e.slug).slice(0, 300); // which series Shiori matched (mirrors, renamed slugs)
      // Undo of the automatic save on this page; after Undo, the chapter waits for Save ch N
      const u = await getUndo(tabId);
      if (u && sameRead(u.url, url) && u.id === e.id) {
        if (u.undone && !(info.read >= u.chap)) info.held = { chap: u.chap, known: typeof info.read === 'number' ? info.read : null, undone: true };
        else if (!u.undone && info.read === u.chap) info.undo = { chap: u.prev };
      }
      const num = (v) => typeof v === 'number';
      const saved = num(info.here) && num(info.read) && info.read >= info.here;
      // a new chapter of a series outside the release-check folder: release checks only look there
      if (saved && info.read === info.here && e.folder !== got.cfg.releaseFolder) info.moveTo = { folder: got.cfg.releaseFolder, name: fname(got.cfg.releaseFolder) };
      // the newest chapter, read: caught up (and, if you want it, the next series with new chapters)
      // only when a release check has confirmed the newest chapter (else "newest" is just the last one you read)
      const { relchk = {}, relerr = {} } = await api.storage.local.get(['relchk', 'relerr']);
      // (a check from before the newest chapter was raised by your own read does not confirm it)
      if (saved && num(info.latest) && info.here >= info.latest && !info.go && relchk[e.id] >= (e.latest?.ts || 0) && !relerr[e.id]) {
        info.caughtUp = true;
        if (got.cfg.boxNextUp) info.nextUp = nextUp(got.lib, got.cfg.releaseFolder, e.id, got.cfg.unreadMin);
      }
    }
    await api.scripting.executeScript({ target: { tabId }, func: renderPageIndicator, args: [info] });
    if (!boxTabs.has(tabId)) { boxTabs.add(tabId); saveBoxTabs(); }
    const m = matchUrl(url);
    if (m) noteVisit(m.siteId); // the site works in your browser (Settings → Sites)
    if ((!info.go || info.go.kind === 'list') && again) setTimeout(() => api.tabs.get(tabId).then((t) => { if (t.url === url) showIndicator(tabId, url, false); }, () => {}), 2000);
    return true; // drawn
  } catch { /* pages the extension may not touch (store, other extensions, not loaded yet; a site you didn't let Shiori run on) */ }
}
// Chapters the box saw on a series' pages ([{chap, url}]: every group's uploads, every list page you
// opened), pinned or not, for this browser session. A chapter page may know only its own group's next
// chapter (comix: none at the end of one group's run, even when another group has it); Next comes from
// here then. The newest LISTED_MAX series are kept, and 4 MB in all (some 20,000 chapters): session storage
// holds 10 MB, and Undo and the background tabs keep theirs there too. A list of [key, chapters], newest
// last: storage keeps a list's order, but Chromium hands an object back with its keys sorted.
const LISTED_MAX = 30;
// this list and the gaps below are read, changed and written back whole: one change at a time, or tabs loading together
// write over each other's
let seenWrites = Promise.resolve();
const inTurn = (fn) => (seenWrites = seenWrites.then(fn, fn));
const listedAll = async () => { const l = (await api.storage.session.get('listed').catch(() => ({}))).listed; return new Map(Array.isArray(l) ? l : []); };
const listedKey = (url) => { const s = seriesOf(url); return s && s.slug !== '/' ? seriesKey(s) : null; }; // the same before and after pinning
/** Add this page's chapters of the series to what is remembered (`had`); no write when nothing is new. */
async function rememberListed(key, mine, had) {
  const known = new Set(had.map((c) => c.url));
  const add = [...new Map(mine.filter((c) => !known.has(c.url) && c.url.length <= 1000 /* (longer: a page made to fill it) */).map((c) => [c.url, c])).values()];
  if (!key || !add.length) return;
  await inTurn(async () => {
    const all = await listedAll(), now = new Set(add.map((c) => c.url)); // (another tab of the series may have added them since)
    const merged = [...add, ...(Array.isArray(all.get(key)) ? all.get(key) : []).filter((c) => !now.has(c.url))].slice(0, 3000);
    all.delete(key); all.set(key, merged);
    const keep = [];
    let room = 4e6; // bytes, as Chrome counts them: each chapter its address and 168
    for (const [k, list] of [...all].reverse()) { if (keep.length >= LISTED_MAX || room <= 0) break; keep.unshift([k, list]); room -= list.reduce((n, c) => n + c.url.length + 168, 0); }
    await api.storage.session.set({ listed: keep }).catch(() => {});
  });
}
/** The series page of this page's series (where its whole chapter list is). */
function seriesPageOf(lib, url) {
  const e = locate(lib, url).entry || seriesOf(url);
  if (!e) return null;
  try { return (typeof e.url === 'string' && /^https?:\/\//i.test(e.url) ? liveUrl(e.siteId, e.url) : null) || seriesUrl(e, { link: true }) || (e.generic && e.slug !== '/' ? new URL(url).origin + e.slug : null); } catch { return null; }
}

/**
 * The chapter the box's main button goes to, into info.nextChap / nextUrl, and the button itself
 * (info.go, see tracker pageAction). Known from the library, else from the page's own links, else
 * (another group's upload) from the series page's list.
 */
async function findNext(tabId, url, lib, info, page = null) {
  const num = (v) => typeof v === 'number';
  const http = (u) => /^https?:\/\//i.test(u || '');
  const scan = async () => (page || (page = await scanPage(tabId))).links;
  // this series' chapters among the page's links, worked out once: each link is checked against the library
  let found = null;
  const paid = await lockedOf(locate(lib, url).entry); // no way to a paywall: some pages link the locked chapter too
  const mine = async () => found || (found = seriesChapters(lib, url, await scan()).filter((c) => !paid.includes(c.chap)));
  const key = listedKey(url);
  const listed = key ? ((await listedAll()).get(key) || []).filter((c) => c && num(c.chap) && http(c.url) && !paid.includes(c.chap)) : [];
  const use = (t) => { if (t && !paid.includes(t.chap)) { info.nextUrl = t.url; info.nextChap = t.chap; } };
  if (num(info.here)) {
    // a chapter page: the chapter after this one, also when you read further before (re-reading ch 8
    // of 14 gives ch 9). The stored next chapter is the one after your progress: only if you are there
    if (!(info.read === info.here && num(info.nextChap) && info.nextChap > info.here && http(info.nextUrl))) {
      info.nextUrl = null; info.nextChap = null;
      use(nextOf(await mine(), info.here));
      if (!info.nextUrl) use(nextOf(listed, info.here));
      // the page's own next chapter, also across a skipped number (63 -> 65: there is no 64)
      if (!info.nextUrl && page.next) use(readTarget(lib, url, [page.next], info.here, { anyGap: true }));
      // at this chapter: going on to that one is no skip, also before this visit's 5 s are up (after a restart)
      if (info.read === info.here && info.nextChap >= Math.floor(info.here) + 2) await rememberGap(url, info.here, info.nextChap);
      // no address for it, but newer chapters exist (another group's): the box points to the series page
      if (!info.nextUrl && (info.latest > info.here || [...(await mine()), ...listed].some((c) => c.chap > info.here))) info.listUrl = seriesPageOf(lib, url);
      if (info.listUrl) info.readerList = getAdapter(matchUrl(url)?.siteId)?.readerList; // its reader can go there itself (comix)
    }
  } else if (num(info.read)) {
    if (!http(info.nextUrl)) use(nextOf(await mine(), info.read));
    // the newest chapter this page lists (or lists seen earlier): read that far = newest read, also unpinned
    const chaps = [...(await mine()), ...listed].map((c) => c.chap);
    if (chaps.length) info.listedNewest = Math.max(...chaps);
  } else if (!http(info.nextUrl)) {
    // not started: the first chapter — linked on the page, else the site's chapter address, else the
    // lowest chapter the page links to
    let t = nextOf(await mine(), null);
    const e = locate(lib, url).entry || seriesOf(url);
    const known = !!(e && getAdapter(e.siteId));
    if (!t && known) {
      try { const u = chapterUrl(e, { chap: 1 }); if (http(u)) t = { chap: 1, url: u }; } catch { /* no address pattern */ }
    }
    // a site Shiori has no adapter for may list only some chapters (manganato: 99 down to 50, more on
    // demand): its lowest link is no first chapter, so no Start button rather than a wrong one
    use(t || (known ? nextOf(await mine(), null, { anyGap: true }) : null));
  }
  await rememberListed(key, await mine(), listed);
  info.go = pageAction(info);
}

// The keyboard shortcut for "next chapter" (no keys set by default: you choose them, Settings →
// Reading indicator). It goes where the box's main button would: on a chapter page the chapter
// after this one (also when re-reading), on a series page Start / Continue.
api.commands?.onCommand.addListener((name, tab) => { if (name === 'next-chapter') goNext(tab).catch(() => {}); });
async function goNext(tab) {
  if (!tab) [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/.test(tab.url || '')) return;
  await sitesReady;
  const lib = await store.loadLibrary();
  const { info, page } = await boxInfo(tab.id, tab.url, lib);
  if (!info) return;
  await findNext(tab.id, tab.url, lib, info, page);
  if (info.go && info.go.url) await api.tabs.update(tab.id, { url: info.go.url }); // same as the box's button
}

const lastSeen = new Map(); // tabId -> url (skip duplicate onUpdated events)
// A page counts as read once it has been the tab in front for DWELL_MS: a page's script flicking the
// address through chapters (or other series) counts nothing, nor do chapters opened in background tabs.
// Another page of the same chapter (a reader that puts its page number or #page in the address) is the same
// read: it neither starts the 5 s again nor ends them (readingKey).
const DWELL_MS = 5000;
const dwell = new Map(); // tabId -> {timer, key}
const stopDwell = (tabId) => { clearTimeout(dwell.get(tabId)?.timer); dwell.delete(tabId); };
// a skip not saved (tracker farRead): {url, id, chap, known, declined?} (declined: you said No), in session
// storage (the worker sleeps after ~30 s idle: a box redrawn after that lost its Save button)
const heldKey = (tabId) => `held:${tabId}`;
const getHeld = async (tabId) => (await api.storage.session.get(heldKey(tabId)).catch(() => ({})))[heldKey(tabId)] || null;
const setHeld = (tabId, v) => (v ? api.storage.session.set({ [heldKey(tabId)]: v }) : api.storage.session.remove(heldKey(tabId))).catch(() => {});
const sameRead = (a, b) => typeof a === 'string' && typeof b === 'string' && readingKey(a) === readingKey(b); // another page of the chapter is it
// A series' next chapter across a skipped number (63 -> 65: the site has no 64), as the box offers it or the page
// links it, in session storage: reading on to it is no skip (tracker farRead). [[series, {from, chap}]], the newest
// 300 last (storage keeps a list's order; an object comes back with its keys sorted).
const gapsAll = async () => { const l = (await api.storage.session.get('gaps').catch(() => ({}))).gaps; return new Map(Array.isArray(l) ? l : []); };
const gapFor = async (url) => { const k = listedKey(url); return k ? (await gapsAll()).get(k) || null : null; };
async function rememberGap(url, from, chap) {
  if (!(chap <= Math.floor(from) + 3)) return; // a missing number or two (63 -> 65): a next link further on (broken, or a page's script) still asks
  const k = listedKey(url);
  if (!k) return;
  await inTurn(async () => {
    const all = await gapsAll(), had = all.get(k);
    if (had && had.from === from && had.chap === chap) return; // (the box is drawn again and again)
    all.delete(k); all.set(k, { from, chap });
    await api.storage.session.set({ gaps: [...all].slice(-300) }).catch(() => {});
  });
}
/** The page's own next chapter, read once you are at its chapter (the box may offer another: the release check's next). */
async function noteGap(tabId, url, lib, chap) {
  const p = listedKey(url) && (await scanPage(tabId).catch(() => null));
  if (!p || !p.next || !sameRead(p.href, url)) return; // (the tab went on to another page meanwhile: not this chapter's link)
  const t = readTarget(lib, url, [p.next], chap, { anyGap: true });
  if (t && t.chap >= Math.floor(chap) + 2) await rememberGap(url, chap, t.chap);
}
// The page a tab shows that has not been read in front yet, in session storage: a background tab can
// wait far longer than the worker stays awake (~30 s idle). One key per tab: no read-modify-write races.
const waitKey = (tabId) => `waiting:${tabId}`;
const setWaiting = (tabId, url) => (url ? api.storage.session.set({ [waitKey(tabId)]: url }) : api.storage.session.remove(waitKey(tabId))).catch(() => {});
function startDwell(tabId, url, tries = 0) {
  stopDwell(tabId);
  const key = readingKey(url);
  dwell.set(tabId, { key, timer: setTimeout(() => {
    dwell.delete(tabId);
    api.tabs.get(tabId).then(async (t) => {
      // not in front (any more): it waits for tabs.onActivated
      // shortcut: "in front" is the active tab of its window, so another window's front tab (even unfocused or
      // minimized, or restored with the session) counts too; check windows.get(t.windowId) if that matters
      if (!sameRead(t.url, url) || !t.active) return; // (both read now: the sites may not have been loaded when the 5 s began)
      await setWaiting(tabId, null);
      await trackTab(tabId, t.url);
      // its title says which chapter it is, and may come later (a slow site, a bot check first): looked at again, for a minute
      if (tries < 11 && unresolved(t.url) && !dwell.has(tabId) && (await api.tabs.get(tabId)).url === t.url) { await setWaiting(tabId, t.url); startDwell(tabId, t.url, tries + 1); }
    }, () => {}).catch((e) => console.warn('[shiori track]', e));
  }, DWELL_MS) });
}
api.tabs.onUpdated.addListener((tabId, change, tab) => {
  const url = change.url || (change.status === 'complete' ? tab.url : null);
  if (url && !/^https?:/.test(url)) { lastSeen.delete(tabId); stopDwell(tabId); setWaiting(tabId, null); return; } // left the web: coming back is a new visit
  if (!url || lastSeen.get(tabId) === url) return;
  lastSeen.set(tabId, url);
  setWaiting(tabId, url);
  if (!tab.active) stopDwell(tabId);
  else if (dwell.get(tabId)?.key !== readingKey(url)) startDwell(tabId, url);
});
api.tabs.onActivated.addListener(({ tabId }) => {
  api.storage.session.get(waitKey(tabId)).then((r) => { if (r[waitKey(tabId)]) startDwell(tabId, r[waitKey(tabId)]); }, () => {});
});

/** After an update: the chapters already open count and get their box like any other. Their pages don't load again. */
async function openChapters() {
  const got = await boxData().catch(() => undefined);
  for (const t of await api.tabs.query({})) {
    if (t.discarded || t.status !== 'complete' || !/^https?:/.test(t.url || '') || lastSeen.has(t.id)) continue;
    lastSeen.set(t.id, t.url);
    setWaiting(t.id, t.url);
    if (t.active) startDwell(t.id, t.url);
    showIndicator(t.id, t.url, true, got);
  }
}

/** Save the read on this page (pinned: progress; not pinned: the read-before-pin memory). */
// Undo of an automatic save, one key per tab: {url, id, prev, prevSlug, chap, undone?} in session storage
// (the worker sleeps after ~30 s idle; an in-memory map would be gone by the time you press Undo)
const undoKey = (tabId) => `undo:${tabId}`;
const getUndo = async (tabId) => (await api.storage.session.get(undoKey(tabId)).catch(() => ({})))[undoKey(tabId)];
const setUndo = (tabId, v) => (v ? api.storage.session.set({ [undoKey(tabId)]: v }) : api.storage.session.remove(undoKey(tabId))).catch(() => {});

/** Runs inside the page: how the site answered its address (an in-page navigation keeps the first page's). */
function loadedPage() { const n = performance.getEntriesByType('navigation')[0]; return { url: n?.name, status: n?.responseStatus }; }
/** 'none': the browser's own error page is there; 'error': the site answered 404, 503…; null: the page loaded, or no telling (a site Shiori may not run on). */
async function notLoaded(tabId, url) {
  try {
    const v = (await api.scripting.executeScript({ target: { tabId }, func: loadedPage }))[0]?.result;
    return v && v.status >= 400 && sameRead(v.url, url) ? 'error' : null;
  } catch (e) { return /error page/i.test(e?.message) ? 'none' : null; }
}
/** This series' chapters the last release check found locked (paid early access). */
const lockedOf = async (e) => (e && (await api.storage.local.get('locked')).locked?.[e.id]) || [];

async function trackTab(tabId, url, { confirmed = false, synced = false } = {}) {
  await sitesReady;
  const failed = confirmed ? null : await notLoaded(tabId, url);
  if (failed) lastSeen.delete(tabId); // the same address loaded again is a new visit
  if (failed === 'none') return;
  await learnFromPage(tabId, url);
  let saved = null, keep = null, atRead = null;
  const u = await getUndo(tabId), h = await getHeld(tabId), gap = await gapFor(url);
  const far = await store.withLock(async () => {
    const lib = await store.loadLibrary();
    const { entry, match } = locate(lib, url);
    const locked = await lockedOf(entry);
    // still the chapter of this tab's Undo (a reload, an in-page address change): the Undo stays; a chapter
    // you took back is not read again by that (only Save ch N saves it), and its first save was counted already
    const same = u && entry?.id === u.id && match?.chap === u.chap;
    if (same) keep = { ...u, url };
    const undone = same && u.undone;
    if (undone && !confirmed) return null;
    // you said No to this chapter in this tab: not saved while it is a skip, nor by the sync right after (your other
    // computer's reading doesn't overrule a No). 5 s back on its tab once you read the ones before it, it counts:
    // that is reading on in order. Read past it meanwhile, it is a chapter you read again
    const read = typeof entry?.progress?.chap === 'number' ? entry.progress.chap : null;
    // you may not have seen it: its page did not load, or it is locked. Only you say whether you read it, as for a skip
    const unsure = entry && match?.chap > (read ?? -1) && (failed || locked.includes(match.chap)) ? { id: entry.id, chap: match.chap, known: read, unsure: true } : null;
    if (!confirmed && h?.declined && entry?.id === h.id && match?.chap === h.chap && !(read >= h.chap) && (synced || unsure || farRead(lib, url, gap))) return { id: h.id, chap: h.chap, known: read, declined: true };
    const far = confirmed ? null : unsure || farRead(lib, url, gap);
    if (far) return far;
    const prevP = entry?.progress, prev = prevP?.chap;
    const id = trackVisit(lib, url, Date.now(), { bumpLatest: !confirmed }); // a chapter only you vouch for is not the site's newest (latest never goes back: an Undo could not take it back)
    if (id) {
      if (!undone) countRead(lib, await store.deviceId());
      await store.saveLibrary(lib);
      const chap = lib.entries.get(id).progress.chap;
      if (chap !== (prev ?? 0)) saved = { url, id, prev: prev ?? 0, prevSlug: prevP?.slug, chap }; // (not started: back to 0)
    } else if (!locate(lib, url).entry) {
      // not pinned (yet): remember how far you read, so pinning later starts there
      // known manga sites only: on any other site a "chapter-4" or "ep-12" path is not manga
      // (a handbook, a podcast), and this memory is synced and counted in your stats
      const s = seriesOf(url);
      if (s && !s.generic && !failed && noteSeen(lib.seen, url)) {
        countRead(lib, await store.deviceId());
        await store.saveLibrary(lib);
      }
    }
    const e = entry && lib.entries.get(entry.id);
    if (e && match?.kind === 'chapter' && e.progress?.chap === match.chap) atRead = { lib, chap: match.chap }; // the chapter you are at
    return null;
  });
  // a skip waits; coming back to its tab later counts it if it is the next chapter by then (tabs opened ahead, read in
  // order). On another chapter now: a No was for that one visit
  if (far) {
    await setHeld(tabId, { url, ...far });
    const t = await api.tabs.get(tabId).catch(() => null);
    if (sameRead(t?.url, url)) await setWaiting(tabId, t.url); // (not over the page the tab went on to meanwhile)
  } else if (h) await setHeld(tabId, null);
  if (saved || keep || u) await setUndo(tabId, saved || keep); // a new save replaces (or a page clears) the old undo
  const drawn = await showIndicator(tabId, url);
  if (atRead) await noteGap(tabId, url, atRead.lib, atRead.chap);
  // a skip: only you say whether you read it (the site's chapter list can't tell a peek from a read). Your other
  // computer may have read up to here: one sync first, and then it is the next chapter and counts (once: not again
  // when you come back to its tab)
  if (!far || far.declined || synced || (h && !h.declined && sameRead(h.url, url))) return;
  if (!far.unsure) await runSync('skip').catch(() => {});
  const still = far.unsure ? far : farRead(await store.loadLibrary(), url, await gapFor(url));
  if (!still) {
    // still on it, and not saved or answered meanwhile: it counts now
    if (sameRead((await api.tabs.get(tabId).catch(() => null))?.url, url) && sameRead((await getHeld(tabId))?.url, url)) return trackTab(tabId, url, { synced: true });
    return;
  }
  // no box asked you (it is off, or this site doesn't let Shiori run on its pages): the question waits in Shiori's
  // popup and library
  if (!drawn) await noteSkip(still, url);
}
/**
 * A skip the reading box could not ask about (it is off, or not allowed on that site), or a chapter further on that Shiori
 * remembers from before a Move or Restore (`why`): a notice (popup, library) with Save ch N; the furthest per series.
 */
async function noteSkip(far, url, why) {
  const e = await store.getEntry(far.id);
  if (!e) return;
  const now = Date.now();
  await editNotices((list) => {
    const had = list.find((n) => n.kind === 'skipped' && n.id === far.id);
    if (had && had.chap >= far.chap) return list;
    return newest20([...list.filter((n) => n !== had), { kind: 'skipped', id: far.id, name: String(e.name || e.slug).slice(0, 300), chap: far.chap, url: dropHash(url), nid: `${now}-s-${far.id}`, at: now, ...(why ? { why } : {}) }]);
  });
}
api.tabs.onRemoved.addListener((tabId) => { lastSeen.delete(tabId); since.delete(tabId); if (boxTabs.delete(tabId)) saveBoxTabs(); setUndo(tabId, null); setWaiting(tabId, null); setHeld(tabId, null); stopDwell(tabId); });
// Chrome gives a tab it puts to sleep another id: its Undo and its question go along, or a chapter you took back counts again
api.tabs.onReplaced?.addListener(async (now, was) => {
  const [undo, held] = [await getUndo(was), await getHeld(was)];
  setUndo(now, undo); setHeld(now, held); setUndo(was, null); setHeld(was, null);
});
// a page that keeps changing its address gets its box drawn every 300 ms, not each time: each drawing reads the library and the page
const drawing = new Map(); // tabId -> the address to draw next
function showSoon(tabId, url) {
  if (drawing.has(tabId)) { drawing.set(tabId, url); return; }
  drawing.set(tabId, null);
  showIndicator(tabId, url);
  setTimeout(() => { const next = drawing.get(tabId); drawing.delete(tabId); if (next) showSoon(tabId, next); }, 300);
}
// after the tracking listener (listeners run in order): the indicator shows the chapter just saved
api.tabs.onUpdated.addListener((tabId, change, tab) => {
  // page loaded, or a site's in-page navigation changed the address
  if (/^https?:/.test(tab.url || '') && (change.status === 'complete' || (change.url && tab.status === 'complete'))) showSoon(tabId, tab.url);
  if (change.status === 'complete' && /^https?:/.test(tab.url || '')) checkWhileOpen(tab.url).catch((e) => console.warn('[shiori releases]', e));
});

// ---------------------------------------------------------------------------------------
// release checks

let releasesForced = false; // (Check releases)
let releasesRunning = null, runsGoing = 0;
let upload = { id: null, parts: [] }, exported = { id: null, text: '' }; // files on their way in and out, in parts (handlers importPart, exportPart)
const lastHit = new Map(); // host -> its next turn (performance.now)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// what a site sends is read up to 10 MB: a series page is well under one, and reading and parsing a 100 MB
// page took 20 s of the worker per series. A page that stalls or is cut off counts as not answering.
const PAGE_MAX = 10 * 1024 * 1024;
async function readPage(res, host) {
  const fail = (msg, kind) => Object.assign(new Error(msg), { kind });
  const tooBig = () => fail(`${host} sent a page of over 10 MB, which is no series page`, 'error');
  if (Number(res.headers.get('content-length')) > PAGE_MAX) throw tooBig();
  if (!res.body) return '';
  const reader = res.body.getReader(), dec = new TextDecoder(); // UTF-8, as res.text()
  let text = '', size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + dec.decode();
      if ((size += value.length) > PAGE_MAX) { reader.cancel().catch(() => {}); throw tooBig(); }
      text += dec.decode(value, { stream: true });
    }
  } catch (err) {
    if (err.kind) throw err;
    throw fail(`${host} is not answering (${err && err.name === 'AbortError' ? 'it timed out' : 'the connection dropped'})`, 'down');
  }
}

/**
 * Fetch a site's page or API for a release check or a lookup. A failure says why (err.kind, see
 * sitehealth.failKind). A site that sends Shiori on to another of its own domains just works there
 * (and that domain is noted for it); one that sends it anywhere else, or to a "we moved" page, failed.
 */
const movedTo = new Map(); // siteId -> a domain of its own it redirected to during this run
const byTab = new Set(); // hosts that answered through a tab: asked that way first
const bareHost = (h) => h.replace(/^www\./, '');
/** Is this host the site, for asking through a tab? Only its domains Shiori knows and the one in use: anyone can own another of its name (comix.click), and would be told your series and believed. */
const onSite = (siteId, host) => [...ownHosts(siteId), getAdapter(siteId)?.host || siteId].some((h) => bareHost(h) === bareHost(host));
/** Can a tab of the site ask for this address? Only for the site's own: a page may not read another host (api.…), and a page you pin must not make another site you are signed in to answer (its cover's address). */
const tabCanAsk = (url, siteId) => !siteId || onSite(siteId, new URL(url).hostname);
/**
 * A page (or with `image` a picture, as base64) of a site whose bot check stops Shiori, asked for by a tab you have open there: with your browser's own pass, got
 * when you opened the site (it counts in that site's tabs only). Null without such a tab; { silent: why } when it gave no answer.
 */
async function throughTab(url, siteId, image = false) {
  if (!tabCanAsk(url, siteId)) return null;
  const u = new URL(url), at = (t) => { try { return new URL(t.url).hostname; } catch { return ''; } };
  let silent = null;
  for (let i = 0; i < 2; i++) { // (twice: the tab may be going on to its next page)
    // the one you used last first: an old one may be asleep, and never answer
    const tabs = (await api.tabs.query({}).catch(() => [])).filter((t) => (t.url || '').startsWith(`${u.protocol}//`) /* http: anyone on the way can answer */ && !t.discarded && !t.incognito).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    let there = tabs.filter((t) => at(t) === u.hostname);
    if (!there.length && siteId) there = tabs.filter((t) => onSite(siteId, at(t))); // you may read on another of the site's domains: that one is asked
    const tab = there[i] ?? there[0];
    if (!tab) return silent && { silent };
    const asked = new URL(tab.url).origin + u.pathname + u.search;
    const r = await Promise.race([sleep(25000), api.scripting.executeScript({ target: { tabId: tab.id }, injectImmediately: true, args: [asked, PAGE_MAX, image], func: async (url, max, image) => {
      try {
        const r = await fetch(url, { mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20000) });
        const got = { url: r.url, status: r.status, ok: r.ok, redirected: r.redirected };
        if (!image) return { ...got, text: (await r.text()).slice(0, max) };
        const blob = await r.blob();
        if (!r.ok || blob.size > max) return got;
        return { ...got, text: await new Promise((done, fail) => { const f = new FileReader(); f.onload = () => done(f.result); f.onerror = fail; f.readAsDataURL(blob); }) };
      } catch (e) { return { silent: String(e?.message || e) }; }
    } }).then((x) => x?.[0]?.result, (e) => ({ silent: String(e?.message || e) }))]);
    if (r && !r.silent) return { ...r, asked };
    silent = (r?.silent || 'it took too long').slice(0, 100);
    await sleep(1500);
  }
  return { silent };
}

async function fetchText(req, siteId = null, got = {}) { // got.url: the address that answered
  const host = new URL(req.url).host;
  // whatever built the address (a synced site domain, an imported series): never this machine or the home network
  if (privateUrl(req.url)) throw Object.assign(new Error(`${host} is on this machine or the home network: Shiori doesn't ask it`), { kind: 'error' });
  // its turn is taken before the wait: a check asked for during a run takes the next one, not the same moment.
  // On the monotonic clock: a wall clock set back an hour (NTP, by hand) put the site's next turn an hour away
  const now = performance.now(), at = Math.max(now, (lastHit.get(host) ?? -Infinity) + HOST_GAP_MS); // (that clock starts with the worker)
  lastHit.set(host, at);
  if (at > now) await sleep(at - now);
  const ctrl = new AbortController();
  let t;
  const fail = (msg, kind, extra) => Object.assign(new Error(msg), { kind, ...extra });
  const get = (req.method || 'GET') === 'GET', open = () => (get ? throughTab(req.url, siteId) : null);
  try {
    let own = byTab.has(host) ? await open() : null, res = own?.asked ? own : null, text = res?.text;
    // no-store: pages Shiori only reads as text (a site's domain list, a series page) never land in the
    // browser's disk cache, where a virus scanner may flag a page it never showed you
    if (!res) try { t = setTimeout(() => ctrl.abort(), 25000); res = await fetch(req.url, { method: req.method || 'GET', headers: req.headers, body: req.body, credentials: 'omit', cache: 'no-store', signal: ctrl.signal }); }
    catch (err) { throw fail(`${host} is not answering (${err && err.name === 'AbortError' ? 'it timed out' : 'no connection'})`, 'down'); }
    // sent on to this machine or the home network: what answered there is not read (a page there is no series)
    if (res.url && privateUrl(res.url)) {
      res.body?.cancel().catch(() => {});
      throw fail(`${host} sends Shiori to this machine or the home network (${new URL(res.url).host}): Shiori doesn't read it`, 'error');
    }
    text ??= await readPage(res, host);
    if (!res.asked && failKind({ requested: req.url, res, text }) === 'blocked') {
      own ??= await open();
      if (own?.asked) { res = own; text = own.text; }
    }
    if (res.asked) { if (isBlockedPage(text)) byTab.delete(host); else byTab.add(host); }
    const to = (() => { try { return new URL(res.url || req.url); } catch { return null; } })();
    // another domain of the site itself is no move by itself, only noted; what it answered there is read like
    // any answer (a bot check, a 429 or a "we moved" page on it stop the run as they would here)
    const family = !!(to && res.redirected && to.host !== host && siteId && isFamily(siteId, to.hostname));
    if (family) movedTo.set(siteId, to.hostname);
    const kind = failKind({ requested: res.asked || (family ? to.href : req.url), res, text });
    if (kind === 'moved') throw fail(`${host} sends Shiori to ${to ? to.host + to.pathname : 'another page'}: the site may have moved`, 'moved', { to: to && to.href, text });
    if (kind === 'blocked') throw fail(`${host} answered with a bot check (Cloudflare), ${!own ? `which Shiori can't pass${get && tabCanAsk(req.url, siteId) ? '. Open the site in a tab: Shiori then checks through it' : ''}` : own.silent ? `and your tab there gave Shiori no answer (${own.silent}). Reload that tab, then check again` : `also through your tab there (HTTP ${own.status}). Reload that tab, then check again`}`, 'blocked');
    if (kind === 'busy') throw fail(`${host} asks Shiori to slow down (HTTP 429): its other series wait for the next check`, 'busy');
    if (!res.ok) throw fail(`HTTP ${res.status} from ${host}`, kind || 'error');
    got.url = res.url || req.url;
    return text;
  } finally { clearTimeout(t); }
}

async function checkOne(entry) {
  const { chapters, complete, locked, none } = await fetchChapters(entry, (r) => fetchText(r, entry.siteId));
  if (getAdapter(entry.siteId)?.fromPage && learnChapters(entry.siteId, chapters.map((c) => ({ id: c.id, slug: entry.slug, chap: c.chap })))) await saveLearnt();
  if (!chapters.length && (none || locked.length)) return { id: entry.id, changed: false, locked }; // none out for you yet: the check worked
  if (!chapters.length) {
    // sent to another domain of the site: the chapters there have that domain's addresses, which count as this site only once you Switch
    const to = movedTo.get(entry.siteId), host = getAdapter(entry.siteId)?.host;
    if (to && host && bareHost(to) !== bareHost(host)) throw Object.assign(new Error(`${host} sends Shiori to ${to}: the site may have moved`), { kind: 'moved' });
    throw Object.assign(new Error('no chapters found (site layout changed or page blocked?)'), { kind: 'layout' });
  }
  return store.withLock(async () => {
    const lib = await store.loadLibrary();
    const cur = lib.entries.get(entry.id);
    if (!cur) return { id: entry.id, changed: false, locked };
    const next = applyChapters(cur, chapters, Date.now(), { complete, wrong: lib.meta.get(entry.id)?.lw });
    if (next) { lib.entries.set(entry.id, next); await store.saveLibrary(lib); }
    return { id: entry.id, changed: !!next, chapters: chapters.length, locked, back: cameBack(cur, next) };
  });
}

// check times and errors: a run and a check asked for meanwhile write them, one change at a time
let relWrites = Promise.resolve();
function noteChecks(change) {
  const run = relWrites.then(async () => {
    const { relchk = {}, relerr = {}, locked = {} } = await api.storage.local.get(['relchk', 'relerr', 'locked']);
    change(relchk, relerr, locked);
    await api.storage.local.set({ relchk, relerr, locked });
  });
  relWrites = run.catch(() => {});
  return run;
}

function runReleaseChecks({ ids = null, force = false }) {
  // series asked for by name (a pin's first check, Add series, the series window, Sites → Check): at once,
  // beside a run, which can take an hour after a big import (1.5 s between two requests to a site)
  if (ids) return releaseRun({ ids, force });
  // Check releases while the timer's run goes on: that one asks only what is due, Hiatus too. Its own run, after it
  if (!releasesRunning || (force && !releasesForced)) {
    const before = releasesRunning;
    releasesForced = force;
    const run = releasesRunning = Promise.resolve(before).catch(() => {}).then(() => releaseRun({ force })).finally(() => { if (releasesRunning === run) releasesRunning = null; });
  }
  return releasesRunning;
}

function releaseRun({ ids = null, force = false }) {
  runsGoing++;
  return keepingAlive(async () => { // (a check of two slow requests would be cut off between them)
    await sitesReady;
    const cfg = await store.getConfig();
    if (!cfg.releaseChecks && !force) return { skipped: true };
    const { relchk = {} } = await api.storage.local.get('relchk');
    const lib = await store.loadLibrary();
    // the release-check folder; Hiatus once a week, not with Check releases (force: "now", for that folder)
    const weekly = (e) => e.folder === HIATUS && cfg.releaseFolder !== HIATUS, watched = (e) => e.folder === cfg.releaseFolder || weekly(e);
    const due = ids
      ? ids.map((id) => lib.entries.get(id)).filter((e) => e && canCheck(e))
      : [...dueEntries(lib, { folder: cfg.releaseFolder, checked: relchk, interval: force ? 0 : undefined }),
        ...(force ? [] : dueEntries(lib, { folder: HIATUS, checked: relchk, interval: HIATUS_INTERVAL_MS }).filter(weekly))];
    // longest not asked first: a site you have open only for minutes a day comes round to all of them
    due.sort((a, b) => (relchk[a.id] || 0) - (relchk[b.id] || 0));
    const results = [], waiting = [];
    const sites = new Map(); // siteId -> {ok: when it last worked, gone, fail} in this run: whether the site itself works
    if (!ids) movedTo.clear();
    const off = async () => !ids && !force && !(await store.getConfig()).releaseChecks; // switched off in mid run
    for (const e of due) {
      if (await off()) break;
      const st = sites.get(e.siteId) || { ok: 0, gone: 0, fail: null, inRow: 0, stop: false };
      // its series wait for the next run: no check time, so they stay due. Why they have no news is said of each
      // (not after a 429: the site works)
      if (st.stop) { if (st.fail.kind !== 'busy') waiting.push(e.id); continue; }
      // asked by another run since this one began (the timer's, while you open the site)
      if (!force && (await api.storage.local.get('relchk')).relchk?.[e.id] !== relchk[e.id]) continue;
      // its check time goes first: a series whose check kills the worker must not come first in every later run
      await noteChecks((chk) => { chk[e.id] = Date.now(); });
      let r;
      try { r = await checkOne(e); } catch (err) { r = { id: e.id, error: String(err.message || err), kind: err.kind || 'layout', to: err.to }; }
      results.push(r);
      if (r.error) { st.fail = { at: Date.now(), kind: r.kind, error: r.error, ...(r.to ? { to: r.to } : {}) }; if (SITE_GONE.has(r.kind)) st.gone++; } else st.ok = Date.now();
      st.inRow = r.error && (SITE_GONE.has(r.kind) || r.kind === 'error') ? st.inRow + 1 : 0;
      // a site that refuses Shiori (429, a bot check), has stopped answering or fails (5xx) 3 times in a row is
      // not asked again this run: a dead site costs 25 s per series, and every other site's series wait behind it
      if (r.kind === 'busy' || r.kind === 'blocked' || st.inRow >= 3) st.stop = true;
      sites.set(e.siteId, st);
      // and again after: the check confirms the newest chapter it found ("caught up"). Per entry: a killed worker resumes next tick
      // no answer: again in an hour, not six (it may well be this computer's connection). In Hiatus a site's bad moment
      // (an error, too many requests) costs six hours too, not a week
      await noteChecks((chk, errs, locked) => {
        const every = weekly(e) ? HIATUS_INTERVAL_MS : CHECK_INTERVAL_MS, again = { down: 3600e3, error: CHECK_INTERVAL_MS, busy: CHECK_INTERVAL_MS }[r.kind] ?? every;
        chk[e.id] = Date.now() - (every - again);
        if (r.error) { errs[e.id] = { at: Date.now(), error: r.error }; return; }
        delete errs[e.id];
        if (r.locked.length) locked[e.id] = r.locked; else delete locked[e.id];
      });
      if (r.back) await tellHiatus([e.id]);
      if (!ids) broadcast({ type: 'releases', done: results.length, total: due.length }); // (the library page's Check all)
    }
    // how each site did (this device), and where a site that seems gone went
    const goneBefore = new Set(); // sites whose last check before this run had failed that way too
    await updateHealth((all) => {
      for (const [siteId, st] of sites) {
        const h = all[siteId] || (all[siteId] = {});
        if (SITE_GONE.has(h.fail?.kind)) goneBefore.add(siteId);
        if (h.fail && Date.now() - h.fail.at > FORGET_FAIL_MS) delete h.fail; // nothing there was asked since: this is a new failure
        if (st.ok) { h.ok = st.ok; delete h.fail; delete h.told; }
        // (a bot check that came back in the middle of a run: opening the site must go on with the rest)
        if (st.fail && (!st.ok || (st.stop && st.fail.kind === 'blocked'))) h.fail = { ...st.fail, since: h.fail?.since || h.fail?.at || st.fail.at, runs: (h.fail?.runs || 0) + (ids ? 0 : 1) };
      }
    });
    if (waiting.length) await noteChecks((chk, errs) => {
      for (const id of waiting) if (chk[id] === relchk[id]) { const { at, error } = sites.get(lib.entries.get(id).siteId).fail; errs[id] = { at, error }; }
    });
    // a site that answers again has not moved; one failure is no move (a single series' check, or the only one due, timed
    // out): looked for elsewhere after 3 in a row, or when it failed the run before too
    await editNotices((list) => list.filter((n) => !(n.kind === 'moved' && sites.get(n.id)?.ok)));
    for (const [siteId, st] of sites) if (getAdapter(siteId) && !st.ok && st.gone && (st.stop || goneBefore.has(siteId))) await lookAround(siteId).catch((e) => console.warn('[shiori sites]', e));
    // forget check times and errors of series that are gone, and errors of those no run looks at any more
    const live = (await store.loadLibrary()).entries;
    await noteChecks((chk, errs, locked) => {
      for (const m of [chk, errs, locked]) for (const id of Object.keys(m)) if (!live.has(id)) delete m[id];
      if (!ids) for (const id of Object.keys(errs)) if (!watched(live.get(id))) delete errs[id];
    });
    if (!(await off())) await tellQuiet(sites, [...live.values()].filter((e) => watched(e) && canCheck(e)), !!ids);
    updateBadge();
    return { checked: results.length, changed: results.filter((r) => r.changed).length, errors: results.filter((r) => r.error) };
  }).finally(() => { runsGoing--; });
}

const FORGET_FAIL_MS = 14 * 86400e3; // (Hiatus is asked weekly)
/** Sites whose checks have failed for days (sitehealth.quiet): "nothing new" may not be true there. One notice each, until one works again. */
async function tellQuiet(sites, checked, asked) {
  const on = (siteId) => checked.filter((e) => e.siteId === siteId).length;
  let moved = []; // (that notice says more)
  await editNotices((list) => {
    moved = list.filter((n) => n.kind === 'moved').map((n) => n.id);
    return list.filter((n) => !(n.kind === 'quiet' && (sites.get(n.id)?.ok || !on(n.id) || moved.includes(n.id))));
  });
  // asked: only a run of its own counts. No site at all answered: that is this computer's connection
  if (asked || (sites.size > 1 && [...sites.values()].every((st) => !st.ok && st.fail.kind === 'down'))) return;
  const { relerr = {} } = await api.storage.local.get('relerr'), tell = [];
  // a series the site took down, or one odd page: not the site, while the last check of another series there worked
  const oneOnly = (siteId, kind) => ['missing', 'layout', 'error'].includes(kind) && checked.some((e) => e.siteId === siteId && !relerr[e.id]);
  await updateHealth((all) => {
    for (const siteId of sites.keys()) {
      const h = all[siteId];
      if (h.told || !quiet(h) || moved.includes(siteId) || oneOnly(siteId, h.fail.kind)) continue;
      h.told = true;
      tell.push({ kind: 'quiet', id: siteId, name: getAdapter(siteId)?.name || siteId, why: h.fail.kind, tab: /\btab\b/.test(h.fail.error) /* a tab there helps */, since: h.fail.since, series: on(siteId) });
    }
  });
  await addNotices(tell);
}

// ---------------------------------------------------------------------------------------
// chapter addresses that don't say what they are (Weeb Central, MangaDex: an id only; MangaFire: no
// number): learnt from their pages (title, chapter links) and chapter lists (adapters.learnChapters)

const saveLearnt = () => api.storage.local.set({ chapterIds: learntChapters() }).catch(() => {});
const saveTaught = () => api.storage.session.set({ taught: taughtAll() }).catch(() => {});
const since = new Map(); // tabId -> { url, at }: when its address was first looked at (chaptersOnPage: sure)
/** Read what the open page says about its chapters, before it is tracked or gets the box. */
async function learnFromPage(tabId, url, asked = false) {
  const m = matchUrl(url);
  // a site Shiori doesn't know: for this browser session (what you read there keeps its address in the library)
  const unknown = !m && /^https?:/.test(url || '') && (asked || worthLearning(url, (await api.tabs.get(tabId).catch(() => null))?.title));
  if (!unknown && !getAdapter(m?.siteId)?.fromPage) return;
  const [r] = await api.scripting.executeScript({ target: { tabId }, args: [unknown], func: (unknown) => ({
    href: location.href,
    title: document.title,
    titles: [document.title, document.querySelector('h1')?.textContent, document.querySelector('meta[property="og:title"]')?.getAttribute('content')].map((t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 500)),
    links: [...document.querySelectorAll('a[href]')].slice(0, 3000).map((x) => [x.href, unknown ? String(x.innerText ?? '').trim().slice(0, 200) /* as shown: "Chapter 20" and "9 minutes ago" are two lines */ : x.textContent.replace(/\s+/g, ' ').trim().slice(0, 80)]),
    now: unknown ? [...document.querySelectorAll('button, [role="combobox"], option:checked')].slice(0, 300).map((x) => String(x.innerText ?? '').trim().slice(0, 60)) : [],
  }) }).catch(() => []);
  if (unknown) { if (!r?.result || dropHash(r.result.href) !== dropHash(url)) return; if (learnPage(url, r.result)) await saveTaught(); return r.result; } // (else the tab went on meanwhile)
  if (since.get(tabId)?.url !== url) since.set(tabId, { url, at: Date.now() });
  if (r && r.result && learnChapters(m.siteId, chaptersOnPage(url, { ...r.result, sure: Date.now() - since.get(tabId).at > 20e3 }))) await saveLearnt();
}
/** A chapter page whose chapter is not known yet (its page may still be loading its title). */
const unresolved = (url) => { const m = matchUrl(url); return !!(m && m.kind === 'chapter' && getAdapter(m.siteId)?.fromPage && (!m.slug || typeof m.chap !== 'number')); };

// ---------------------------------------------------------------------------------------
// sites that stop working or move (lib/sitehealth.js); this device's view, in storage.local

const ownHosts = (siteId) => (SITES[siteId] ? [SITES[siteId].host, ...(SITES[siteId].mirrors || [])] : []); // its built-in domains
const healthAll = async () => (await api.storage.local.get('siteHealth')).siteHealth || {};
let healthChain = Promise.resolve();
/** Change the site health record (one change at a time). */
function updateHealth(fn) {
  const run = healthChain.then(async () => { const all = await healthAll(); fn(all); await api.storage.local.set({ siteHealth: all }); });
  healthChain = run.catch(() => {});
  return run;
}
const visited = new Map(); // siteId -> last time this worker noted the box working there
function noteVisit(siteId) {
  if (!getAdapter(siteId) || Date.now() - (visited.get(siteId) || 0) < 10 * 60e3) return;
  visited.set(siteId, Date.now());
  updateHealth((all) => { (all[siteId] ||= {}).visit = Date.now(); }).catch(() => {});
}
const openChecks = new Map(); // siteId -> did a page of it load since its check began? One check at a time
/** A page of a site whose bot check stops Shiori has loaded: its series that wait for a check are checked through that tab (throughTab). */
async function checkWhileOpen(url) {
  const cfg = await store.getConfig(), host = new URL(url).hostname, health = await healthAll();
  const siteId = Object.keys(health).find((id) => health[id].fail?.kind === 'blocked' && onSite(id, host));
  if (!cfg.releaseChecks || !siteId) return;
  if (openChecks.has(siteId)) { openChecks.set(siteId, true); return; }
  openChecks.set(siteId, false);
  let more;
  try {
    const { relchk = {}, relerr = {} } = await api.storage.local.get(['relchk', 'relerr']), lib = await store.loadLibrary();
    const due = (folder, interval) => dueEntries(lib, { folder, checked: relchk, interval });
    const failed = [...lib.entries.values()].filter((e) => relerr[e.id] && canCheck(e));
    const ids = [...failed, ...due(cfg.releaseFolder), ...(cfg.releaseFolder === HIATUS ? [] : due(HIATUS, HIATUS_INTERVAL_MS))].filter((e) => e.siteId === siteId).map((e) => e.id);
    if (ids.length) await runReleaseChecks({ ids: [...new Set(ids)] });
  } finally { more = openChecks.get(siteId); openChecks.delete(siteId); }
  // the page that began it may have been the bot check itself; the one you got to then is the one that counts
  if (more) await checkWhileOpen(url);
}

// Settings → Sites shows each site's own icon: fetched once (no cookies), kept a month, in storage.local.
// A site behind a bot check may give none: the page draws a letter instead, and asks again after a day.
const ICON_KEEP_MS = 30 * 86400e3, ICON_RETRY_MS = 86400e3;
let iconRun = null;
function fetchIcons(list) {
  iconRun ||= keepingAlive(async () => { // (a site that doesn't answer takes 35 s: no icon after it, ever, without)
    if (!(await store.getConfig()).releaseChecks) return; // the switch that keeps Shiori off the sites
    const { siteIcons = {} } = await api.storage.local.get('siteIcons');
    for (const { siteId, host, link: home } of list) {
      const had = siteIcons[siteId];
      if (!home || (had && had.host === host && Math.abs(Date.now() - had.at) < (had.img ? ICON_KEEP_MS : ICON_RETRY_MS))) continue;
      let img = null;
      for (const url of iconLinks(await fetchText({ url: home }).catch(() => ''), home)) {
        try { img = (await makeCover(await fetchImage(url, { timeoutMs: 10000 }), 64)).b64; break; } catch { /* the next one */ }
      }
      siteIcons[siteId] = { host, at: Date.now(), img: img || (had && had.img) || null };
      await api.storage.local.set({ siteIcons });
      if (img) broadcast({ type: 'siteIcon', siteId, img });
    }
  }).finally(() => { iconRun = null; });
  return iconRun;
}

// sites.json in Shiori's own repository, read at most daily: domains you can add without a new Shiori
// (only candidates: a domain from it is used only after it shows your series, and you say Switch), and
// the newest version of Shiori (an unpacked install never updates itself: a notice says so).
const SITE_LIST_URL = 'https://raw.githubusercontent.com/Matejejko/shiori/main/sites.json';
const RELEASES_URL = 'https://github.com/Matejejko/shiori/releases'; // releases/latest skips pre-releases
async function siteList() {
  const { siteList: had } = await api.storage.local.get('siteList');
  if (had && Math.abs(Date.now() - had.at) < 86400e3) return had; // (abs, here and below: a time noted while the clock ran ahead is no reason to wait)
  let l;
  try {
    const d = JSON.parse(await fetchText({ url: SITE_LIST_URL }));
    l = {
      at: Date.now(),
      sites: d && d.sites && typeof d.sites === 'object' ? d.sites : {},
      latest: d && typeof d.latest === 'string' && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(d.latest) ? d.latest : null,
    };
  } catch { l = { sites: {}, latest: null, ...had, at: Date.now() - 23 * 3600e3 }; } // not reachable: keep what it said, ask again in an hour
  await api.storage.local.set({ siteList: l });
  return l;
}
async function listedHosts(siteId) {
  const v = (await siteList()).sites[siteId];
  return Array.isArray(v) ? v.filter((h) => typeof h === 'string') : [];
}
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0; // dotted versions: 0.6.10 > 0.6.9
// One notice per new version (dismissed: not again for that version).
// shortcut: no installType check, since every install is unpacked today; once Shiori is in a store, skip this when management.getSelf() says 'normal'.
async function checkUpdate() {
  const { latest } = await siteList();
  const { updateSeen } = await api.storage.local.get('updateSeen');
  if (!latest || latest === updateSeen || !newer(latest, api.runtime.getManifest().version)) return;
  await api.storage.local.set({ updateSeen: latest });
  await addNotices([{ kind: 'update', version: latest }]);
}

/**
 * A built-in site seems gone: gather the domains it may have gone to (its mirrors, its own domain list
 * and "we moved" page, Shiori's sites.json), check each with up to 3 of your series there, and if one
 * works while the site doesn't, say so (a notice with Switch). Not more than twice a day per site.
 */
async function lookAround(siteId, { manual = false } = {}) {
  const a = getAdapter(siteId);
  if (!a) return null;
  const h0 = (await healthAll())[siteId] || {};
  if (!manual && h0.looked && Math.abs(Date.now() - h0.looked) < 12 * 3600e3) return null;
  await updateHealth((all) => { (all[siteId] ||= {}).looked = Date.now(); });
  const lib = await store.loadLibrary();
  let found = await keepingAlive(async () => findDomains(siteId, { // (a few domains that hang take minutes)
    entries: [...lib.entries.values()],
    pages: [...(a.domainPages || []), ...(h0.fail?.to ? [h0.fail.to] : [])],
    listed: [...(movedTo.has(siteId) ? [movedTo.get(siteId)] : []), ...(await listedHosts(siteId))],
    fetchText,
  }));
  // it didn't answer before: does it now (this computer's connection was away, or only the site's chapter list is
  // down)? Then it has not moved
  if (!manual && h0.fail?.kind === 'down' && found.some((f) => f.checked)
    && await fetchText({ url: `https://${a.host}/` }, siteId).then(() => true, (e) => !SITE_GONE.has(e.kind))) found = [];
  let notice = null;
  await updateHealth((all) => { const h = all[siteId] ||= {}; h.found = found; notice = moveNotice(siteId, h); });
  if (notice) await addNotices([notice]);
  return found;
}

/** Use a built-in site on another of its domains (synced: every device follows). */
async function switchSite(siteId, host) {
  const a = getAdapter(siteId);
  const h = (await healthAll())[siteId] || {};
  const own = ownHosts(siteId);
  const ok = (h.found || []).some((f) => f.host === host && verified(f.checked, f.of)) || own.includes(host);
  if (!a || !ok) throw new Error('Shiori has not seen your series on that domain: use Check now first.');
  await store.withLock(async () => {
    const lib = await store.loadLibrary();
    lib.sites = { ...(lib.sites || {}), [siteId]: { host, ts: Math.max(Date.now(), (lib.sites?.[siteId]?.ts || 0) + 1) } }; // yours, now: it wins
    await store.saveLibrary(lib);
  });
  await updateHealth((all) => { const x = all[siteId] ||= {}; delete x.fail; delete x.told; delete x.dismissed; });
  if ((await store.getConfig()).releaseChecks) {
    const ids = [...(await store.loadLibrary()).entries.values()].filter((e) => e.siteId === siteId).map((e) => e.id);
    runReleaseChecks({ ids, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------
// pinning

// ---------------------------------------------------------------------------------------
// covers for series that have none (MangaPin lost some; some CDNs refused at pin time)

/** Store a new cover and point the series at it (a normal field edit, so it syncs). */
function setCover(id, cover, { ifMissing = false } = {}) {
  return store.withLock(async () => {
    const lib = await store.loadLibrary();
    if (!lib.entries.has(id)) throw new Error(GONE);
    // the automatic lookup decided "no cover" before its site fetches: one synced meanwhile (e.g. uploaded on the other PC) wins
    if (ifMissing && lib.entries.get(id).img) return { key: lib.entries.get(id).img };
    await store.putCovers([[cover.key, cover.b64]]); // before the entry that uses it (see Store cover cleanup)
    editEntry(lib, id, { img: cover.key });
    await store.saveLibrary(lib);
    return { key: cover.key };
  });
}

/** A cover's image; one the site refuses Shiori (a bot check guards its images too) is asked for through a tab open there. */
async function coverImage(url, siteId) {
  try { return await fetchImage(url); } catch (e) {
    if ((e.status !== 403 && e.status !== 503) || !siteId || !tabCanAsk(url, siteId)) throw e;
    const r = await throughTab(url, siteId, true);
    if (r?.text) return new Blob([b64ToBytes(r.text)]);
    throw new Error(`${new URL(url).hostname} refused Shiori the cover (${r?.silent || `HTTP ${r?.status ?? e.status}`}). ${r ? 'Reload' : 'Open'} the site in a tab and try again.`);
  }
}

/** Look the cover up where the site shows it (see adapters.coverSource) and use it. */
async function findCover(id, { ifMissing = false } = {}) {
  const e = (await store.loadLibrary()).entries.get(id);
  if (!e) throw new Error(GONE);
  const src = coverSource(e);
  if (!src) throw new Error('No page to look for this series on.');
  // its address comes from a sync or an imported file: never look on this machine or the home network
  if (privateUrl(src)) throw new Error('This series\' page is on this machine or the home network: no cover lookup there.');
  const img = coverFromResponse(e, await fetchText({ url: src }, e.siteId), src);
  if (!img) throw new Error('The site shows no cover for this series.');
  return setCover(id, await makeCover(await coverImage(img, e.siteId)), { ifMissing });
}

const COVER_RETRY_MS = 7 * 86400e3; // a site that had no cover for a series is asked again after a week
const COVERS_PER_RUN = 5;
/** After release checks: a few series without any cover (here or on the server) get one looked up. */
// one run at a time: two alarm ticks during one long release run would look the same series up twice
let coversRunning = Promise.resolve();
function fillMissingCovers(opts) {
  const run = coversRunning.then(() => keepingAlive(() => fillCovers(opts)));
  coversRunning = run.catch(() => {});
  return run;
}
async function fillCovers({ manual = false } = {}) {
  if (!manual && !(await store.getConfig()).releaseChecks) return 0; // the same switch keeps Shiori off the sites
  const lib = await store.loadLibrary();
  const { coverTry = {} } = await api.storage.local.get('coverTry');
  const now = Date.now();
  // only series with no cover at all: a cover key whose file hasn't arrived yet may be one another
  // device just uploaded (or is about to) — replacing it would lose it everywhere. Find cover does those.
  const missing = (e) => !e.img;
  const todo = [...lib.entries.values()].filter((e) => missing(e) && (manual || !(Math.abs(now - (coverTry[e.id] || 0)) < COVER_RETRY_MS))).slice(0, manual ? 25 : COVERS_PER_RUN);
  let found = 0;
  for (const e of todo) {
    coverTry[e.id] = now;
    await api.storage.local.set({ coverTry }); // first: a lookup that kills the worker must not come first in every later run
    broadcast({ type: 'coverProgress', done: found, total: todo.length });
    try { await findCover(e.id, { ifMissing: true }); delete coverTry[e.id]; found++; } catch (err) { console.info('[shiori covers]', e.name, err.message); }
  }
  for (const id of Object.keys(coverTry)) if (!lib.entries.has(id)) delete coverTry[id];
  await api.storage.local.set({ coverTry });
  return found;
}

/** Runs inside the page: read title + cover candidates. Returns plain strings only. */
function scrapePage() {
  const meta = (sel) => document.querySelector(sel)?.getAttribute('content') || '';
  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return ''; } };
  const h1 = document.querySelector('h1')?.textContent?.trim() || '';
  const imgs = [];
  const og = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]');
  if (og) imgs.push(abs(og));
  for (const sel of ['.poster img', '.thumb img', '.summary_image img', 'img.wp-post-image', '[class*="cover"] img', 'main img']) {
    const el = document.querySelector(sel);
    const src = el && (el.getAttribute('data-src') || el.getAttribute('src'));
    if (src && !src.startsWith('data:')) imgs.push(abs(src));
  }
  // genre links, with MangaPin's per-site selectors; menus/headers excluded (site-wide genre lists)
  const genreSel = '.mgen a, .genres-content a, .genre-tag, a[href*="?genres_in="], a[href*="/browse?genres="], a[href*="?tag="], a[href*="/tag/"], a[href*="search?genres="], a[href*="/genres/"]';
  let genres = [...document.querySelectorAll(genreSel)]
    .filter((el) => !el.closest('nav, header, footer, [role="navigation"], .menu'))
    .map((el) => el.textContent.trim()).filter((t) => t && t.length < 40);
  if (genres.length > 80) genres = []; // a site-wide genre list slipped through
  // embedded data: Comix ships genres/formats/tags as JSON (no links); many sites carry schema.org "genre"
  const json = (el) => { try { return el ? JSON.parse(el.textContent) : null; } catch { return null; } };
  const init = json(document.querySelector('script#initial-data'));
  for (const [k, q] of Object.entries(init?.queries || {})) {
    if (!k.includes('"detail"')) continue; // only this series, not recommendations
    // the site's own split: genres/demographics/formats are the generic ones; its `tags` are fine-grained
    // descriptors ("Glasses-Wearing Female Lead", "2020s") that would flood the tag filter
    for (const f of ['genres', 'demographics', 'formats']) for (const g of Array.isArray(q?.[f]) ? q[f] : []) if (g && g.title && String(g.title).length < 40) genres.push(String(g.title));
  }
  const ld = [];
  for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
    const d = json(el);
    for (const o of [d, ...(Array.isArray(d?.['@graph']) ? d['@graph'] : [])].flat()) {
      if (o && o.genre) ld.push(...[o.genre].flat().map(String).filter((t) => t.length < 40));
    }
  }
  if (ld.length <= 30) genres.push(...ld); // more is a list of series (recommendations), not this one
  return { h1, ogTitle: meta('meta[property="og:title"]'), title: document.title, imgs: [...new Set(imgs)].slice(0, 6), genres: [...new Set(genres)].slice(0, 80) }; // a page can't flood your tags
}

/** The series' name from the page: its heading, link preview or title, whichever is not just the site's own name (MangaFire's preview title is "MangaFire"). */
function pageName(scraped, siteId, url, chapterPage) {
  const host = new URL(url).hostname;
  const own = [getAdapter(siteId)?.name, host.replace(/^www\./, '').split('.')[0]].filter(Boolean).map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, ''));
  return [scraped.h1, scraped.ogTitle, scraped.title].map((t) => cleanName(t, host, chapterPage)).find((n) => n && !own.includes(n.toLowerCase().replace(/[^a-z0-9]/g, ''))) || '';
}

/** Which series a page is: the pinned entry it belongs to, else its site + slug (one key per series). */
function pageSeries(lib, url) {
  const e = locate(lib, url).entry;
  if (e) return 'id:' + e.id;
  const s = seriesOf(url);
  return s && s.slug !== '/' ? seriesKey(s) : null;
}

/** The box's Edit form: folder and chapter of the series of this page (never another one). */
function editPage(url, { folder, chap, replaceEnd = false }) {
  return store.withLock(async () => {
    const lib = await store.loadLibrary();
    const { entry } = locate(lib, url);
    if (!entry) throw new Error('This series is not pinned.');
    let changed = false;
    if (folder !== undefined && folder !== entry.folder) { editEntry(lib, entry.id, folderDates(entry, { folder }, Date.now(), { replaceEnd })); changed = true; }
    if (typeof chap === 'number' && chap !== entry.progress?.chap) changed = setProgress(lib, entry.id, chap, { manual: true }) || changed;
    if (changed) await store.saveLibrary(lib);
    return true;
  });
}

/** chap: where progress starts — undefined: the chapter on the page or read before pinning; null: not started. */
async function pinTab(tabId, { name: nameOverride, folder = 1, chap, url } = {}) {
  const tab = await api.tabs.get(tabId);
  const read0 = await learnFromPage(tabId, tab.url, true);
  if (typeof chap === 'number' && learnPage(tab.url, { typed: chap })) await saveTaught(); // the chapter you say it is, where its address has that number
  const lib0 = await store.loadLibrary();
  if (url && pageSeries(lib0, url) !== pageSeries(lib0, tab.url)) throw new Error('The page changed: open Pin again.');
  const { entry, match } = locate(lib0, tab.url);
  if (entry) return { already: true, id: entry.id };
  let siteId, slug, elsewhere = null;
  if (match && match.siteId && !match.slug) throw new Error('This page is not a series or chapter page.');
  if (match && match.siteId) { siteId = match.siteId; slug = match.slug; }
  else {
    const s = seriesOf(tab.url); // generic site: the series path on that host
    const u = new URL(tab.url), at = pageOf(u).replace(/\/+$/, '');
    if (trackerHost(u.hostname)) throw new Error(`${u.hostname} is a tracker, not a site you read on: pin the series on the site you read it on.`);
    if (!s || s.slug === '/') {
      // by hand: the page itself is the series. Not a site's list of series: every one under it would count as this one
      if (typeof chap !== 'number' || plainPath(at)) throw new Error(typeof chap === 'number' ? 'This page is the site\'s start page or a list: open the series or a chapter of it.' : 'Shiori can\'t tell the series from this page: type the chapter you read, or open the series page.');
      siteId = u.hostname; slug = at;
    } else ({ siteId, slug } = s);
    // a series page whose chapters are elsewhere under its name (/x-chapter-3/): that is the series, as in Add series (and
    // a title with "Episode 1" in it is no chapter)
    const links = (await scanPage(tabId).catch(() => null))?.links || [];
    if (slug === s?.slug) slug = chapterSeries(s, links.join('\n'), tab.url);
    // from a chapter page: the series page it links, which may be elsewhere too
    if (s && slug !== s.slug) elsewhere = dropHash(tab.url); else if (typeof s?.chap === 'number') elsewhere = seriesLink(slug, links, siteId);
  }
  let scraped = { h1: '', ogTitle: '', title: tab.title || '', imgs: [] };
  try {
    const [res] = await api.scripting.executeScript({ target: { tabId }, func: scrapePage });
    if (res && res.result) scraped = res.result;
  } catch (e) { console.warn('[shiori pin] scrape failed', e && e.message); }

  let cover = null;
  for (const src of scraped.imgs || []) {
    // shortcut: CDNs that require the page as Referer give no cover (the background cannot send one); pin then has no cover
    try { cover = await makeCover(await coverImage(src, siteId)); break; } catch { /* try next */ }
  }
  const { read, chapterPage } = startAt(lib0, tab.url, siteId, slug, chap);
  if (read && !read.slug && !getAdapter(siteId)) read.slug = addressAs(tab.url, read.chap);
  // a name you typed is kept as typed; the page's title gets the site suffixes cleaned off
  const name = (nameOverride ? typedName(nameOverride) : pageName(scraped, siteId, tab.url, chapterPage)) || linkName(read0?.links, slug, siteId) || slug;
  return addSeries({ siteId, slug, url: elsewhere ? dropHash(elsewhere) : keepUrl(siteId, slug, match, tab.url), name, cover, read, folder, tags: scraped.genres /* every genre the site lists */ });
}

/** The page's address, where it has that chapter's number: it says how a site Shiori doesn't know numbers its chapters (tracker locator). */
const addressAs = (url, chap) => { const at = pageOf(new URL(url)); return shapeOf(at, chap) ? at : undefined; };
/** The series' name from a page's link to it, its last line, where the page has no title (atsu.moe: "Manhwa Info", then the name). */
const linkName = (links, slug, siteId) => { const t = (links || []).find(([h]) => { const s = seriesOf(h); return s?.slug === slug && s.siteId === siteId && s.chap === null; })?.[1].split('\n').pop() ?? ''; return titleChapter(t) === null ? typedName(t) : ''; };
const typedName = (s) => String(s).replace(CONTROLS, '').replace(/\s+/g, ' ').trim().slice(0, 300);

/** Where progress starts: chap undefined, the furthest of the chapter in the address and the chapters read before; null, not started; a number, that chapter. */
function startAt(lib, url, siteId, slug, chap) {
  const here = seriesOf(url);
  const page = here && typeof here.chap === 'number' && here.slug === slug /* (else its title has a number: chapterSeries) */ ? { chap: here.chap, slug: here.chapSlug } : null;
  let read = [page, seenFor(lib.seen, siteId, slug)].filter(Boolean).sort((a, b) => b.chap - a.chap)[0] || null;
  if (chap === null) read = null;
  else if (typeof chap === 'number' && Number.isFinite(chap) && chap >= 0 && chap < 1e6 && chap !== read?.chap) read = { chap };
  return { read, chapterPage: !!page };
}

/** A new series in the library (Pin, Add series), unless it is in it already: then that one's id. */
function addSeries({ siteId, slug, url, name, cover, read, folder, tags }) {
  return store.withLock(async () => {
    const lib = await store.loadLibrary();
    const dup = findBySeries(lib, siteId, slug);
    // (/list?titleId=1 and ?titleId=2: their chapters would go to one another)
    if (dup && !getAdapter(siteId) && idsDiffer(url, dup.url)) throw new Error(`This address differs from “${String(dup.name).slice(0, 80)}” in your library only after the ?, and Shiori can't tell such series apart.`);
    if (dup) return { already: true, id: dup.id };
    const now = Date.now(), into = Number(folder) || 1;
    const fields = {
      siteId, slug, url, name,
      img: cover ? cover.key : undefined,
      progress: read ? (read.slug ? { chap: read.chap, slug: read.slug, ts: now } : { chap: read.chap, ts: now }) : undefined,
      cLang: 'en', folder: into, tags: normalizeTags(tags || []),
      // Started: the day you pin (not in Planned: not started yet); Finished too when pinned straight into Completed
      startTs: into !== PLANNED ? now : undefined, endTs: into === COMPLETED ? now : undefined, ts: now, createTs: now, id: newId(new Set([...lib.entries.keys(), ...lib.tombs.keys()])) /* a deleted id stays deleted */,
    };
    const e = {};
    for (const k of ENTRY_FIELD_ORDER) if (fields[k] !== undefined) e[k] = fields[k];
    if (cover) await store.putCovers([[cover.key, cover.b64]]);
    addEntry(lib, e, now);
    await store.saveLibrary(lib);
    // look up its chapters right away instead of waiting for the 6-hourly check
    if (canCheck(e) && (await store.getConfig()).releaseChecks) setTimeout(() => runReleaseChecks({ ids: [e.id], force: true }).catch(() => {}), 0);
    return { pinned: true, id: e.id, cover: !!cover };
  });
}

/** Add series (library page): a series by its address, like Pin without its page open. Its name comes from the page's HTML. */
async function addByUrl({ url, name: typed, folder, chap, again = false }) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { throw new Error('Paste the full address of the series page (https://…).'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('The address must start with http:// or https://');
  if (privateUrl(u.href)) throw new Error('That address is on this machine or the home network: Shiori doesn\'t ask it.');
  if (trackerHost(u.hostname)) throw new Error(`${u.hostname} is a tracker, not a site you read on: paste the series' address on the site you read it on.`);
  const lib0 = await store.loadLibrary();
  const { entry, match } = locate(lib0, u.href);
  if (entry) return { already: true, id: entry.id };
  let s = seriesOf(u.href);
  if (!s || s.slug === '/') throw new Error(match?.kind === 'chapter' ? 'Shiori can\'t tell the series from this chapter\'s address: paste the address of its series page.' : 'That address is not a series or chapter page.');
  const { siteId } = s;
  let name = typed ? typedName(typed) : '';
  // read also with a name typed: a page that doesn't exist is no series, and on a site Shiori doesn't know a series page says where its chapters are
  let html = null, why = '';
  const got = {};
  try { html = await fetchText({ url: u.href }, getAdapter(siteId) ? siteId : null, got); } catch (e) { why = e.message; if (e.kind === 'missing') throw new Error(`That page doesn't exist (${why}): check the address.`); }
  s = learnFrom(html, u.href) ?? s;
  // the site sends it on to another series address of its own (a renamed series, an old link): that one is the series
  const to = got.url ? seriesOf(got.url) : null;
  if (!again && to && to.siteId === siteId && to.slug !== '/' && to.slug !== s.slug) {
    // a chapter's address sent on to the series page: that chapter still, or one you read further on there (as startAt)
    const at = typeof s.chap === 'number' ? Math.max(s.chap, seenFor(lib0.seen, siteId, to.slug)?.chap ?? 0) : undefined;
    return addByUrl({ url: got.url, name: typed, folder, chap: chap !== undefined ? chap : at, again: true });
  }
  const slug = html && !getAdapter(siteId) ? chapterSeries(s, html, u.href) : s.slug;
  const { read, chapterPage } = startAt(lib0, u.href, siteId, slug, chap);
  if (!name) {
    try { if (html) name = pageName(htmlTitles(html), siteId, u.href, chapterPage); } catch (e) { why = e.message; }
    if (!name) throw new Error(`Shiori couldn't read the series name from that page${why ? ` (${why})` : ''}. Type its name and add it again.`);
  }
  // its chapters elsewhere: the page you pasted stays its address (and is known as it)
  return addSeries({ siteId, slug, url: slug === s.slug ? keepUrl(siteId, slug, match, u.href) : u.href.split('#')[0], name, cover: null, read, folder });
}

/** On a site Shiori doesn't know: what the page says its address is, a series or one of its chapters ("/manga/x/5"). */
function learnFrom(html, href) {
  if (!html || matchUrl(href)) return null;
  const t = htmlTitles(html);
  if (learnPage(href, { titles: [t.title, t.h1, t.ogTitle], links: anchorsIn(html, href) })) saveTaught();
  return seriesOf(href);
}

/**
 * Before a series' id goes for good (Move, Keep this one): what your other computers did is taken in first, or a chapter
 * read there, or the copy kept there, would go with it. A server that is slow or away doesn't hold it up.
 */
const syncFirst = () => Promise.race([runSync('before').catch(() => {}), sleep(5000)]);

/**
 * Where an address on a series' new site leads (Move, Move all), by the rules of pinning: a known site's series or chapter
 * page, else the path on that host. A page that doesn't exist is no new home; one that can't be read says why (err).
 */
async function newHome(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { throw new Error('Paste the full address of the series on the new site.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('The address must start with http(s)://');
  if (privateUrl(u.href)) throw new Error('That address is on this machine or the home network: Shiori doesn\'t ask it.');
  if (trackerHost(u.hostname)) throw new Error(`${u.hostname} is a tracker, not a site you read on: paste the series' address on the site you read it on.`);
  let s = seriesOf(u.href);
  if (!s || s.slug === '/') throw new Error('That page is not a series or chapter page.');
  let html = '', err = null;
  const got = {};
  try { html = await fetchText({ url: u.href }, getAdapter(s.siteId) ? s.siteId : null, got); } catch (e) {
    if (e.kind === 'missing') throw Object.assign(new Error(`That page doesn't exist (${e.message}): check the address.`), { kind: e.kind });
    err = e.kind === 'busy' ? Object.assign(new Error(`${u.host} asks Shiori to slow down (HTTP 429)`), { kind: e.kind }) : e; // (its own words are for release checks)
  }
  s = learnFrom(html, u.href) ?? s;
  const home = homeAt(u.href, s, html);
  return { ...home, chapter: typeof s.chap === 'number' && home.slug === s.slug, html, err, sentTo: got.url };
}
/** The series of the page `html` at `href`: on a site Shiori doesn't know, where the page links its chapters says it. */
function homeAt(href, s, html) {
  const slug = !getAdapter(s.siteId) ? chapterSeries(s, html, href) : s.slug;
  return { siteId: s.siteId, slug, url: slug === s.slug ? keepUrl(s.siteId, slug, matchUrl(href), href) : href.split('#')[0] };
}
/** The names a page gives itself (heading, link preview, title), cleaned as Pin does. */
const pageNames = (html, url) => { const t = htmlTitles(html), host = new URL(url).hostname; return [t.h1, t.ogTitle, t.title].map((x) => cleanName(x, host)).filter(Boolean); };
const namedAs = (names, name) => { const k = titleKey(name); return !!k && names.some((n) => { const x = titleKey(n); return x === k || x.replace(/(manga|manhwa|manhua)$/, '') === k; }); }; // ("Berserk Manga")

// ---------------------------------------------------------------------------------------
// messages from popup / app page

/** The series pinned on the site of an address, where Shiori doesn't know that site. */
const onHost = (lib, url) => { const h = (x) => String(x).toLowerCase().replace(/^www\./, ''), host = h(new URL(url).hostname); return [...lib.entries.values()].filter((e) => !getAdapter(e.siteId) && h(e.siteId) === host); };

const handlers = {
  async state() {
    const [cfg, token, sync, lib, coverKeys] = await Promise.all([store.getConfig(), store.getToken(), store.getSyncState(), store.loadLibrary(), store.coverKeys()]);
    return { version: VERSION, cfg, hasToken: !!token, sync, count: lib.entries.size, covers: coverKeys.length };
  },
  async currentTab({ tabId }) {
    const tab = await api.tabs.get(tabId);
    await Promise.race([learnFromPage(tabId, tab.url, true), sleep(1500)]); // (it waits for the page to load, and the popup for this)
    const lib = await store.loadLibrary();
    const { entry, match } = locate(lib, tab.url || '');
    let seen = null, here = null, others = [];
    if (!entry) {
      const s = seriesOf(tab.url || '');
      if (s) seen = seenFor(lib.seen, s.siteId, s.slug);
      here = s?.chap ?? null;
      // a page Shiori can't tell the series of: you can say which of that site's it is
      if (!match && /^https?:/.test(tab.url || '')) others = onHost(lib, tab.url).map((e) => ({ id: e.id, name: String(e.name || e.slug), read: e.progress?.chap ?? null }));
    }
    return { url: tab.url, title: tab.title, entry, match, seen, here, others, site: match ? siteName(match.siteId) : null };
  },
  async pin({ tabId, name, folder, url, chap }) {
    // its cover can take two minutes (20 s per image that hangs), and the popup that asked is gone at your first click
    const r = await keepingAlive(() => pinTab(tabId, { name, folder, chap: chap === null || (Number.isFinite(chap) && chap >= 0 && chap < 1e6) ? chap : undefined, url: typeof url === 'string' ? url : undefined })); // (the page it showed: still the series?)
    api.tabs.get(tabId).then((t) => showIndicator(tabId, t.url), () => {});
    return r;
  },
  async addByUrl(req) {
    const r = await keepingAlive(() => addByUrl(req || {}));
    // its cover after it is in your library: a slow image doesn't hold the dialog up
    if (r.pinned) keepingAlive(() => findCover(r.id, { ifMissing: true })).catch((e) => console.info('[shiori covers]', e.message));
    return r;
  },
  /** url: the open page you set it on (popup). */
  async setProgress({ id, chap, manual = true, url }) {
    return store.withLock(async () => {
      const lib = await store.loadLibrary();
      if (!lib.entries.has(id)) throw new Error(GONE); // else the window closes as if it were saved
      const its = typeof url === 'string' && onHost(lib, url).some((e) => e.id === id);
      const ok = setProgress(lib, id, Number(chap), { manual, slug: its ? addressAs(url, Number(chap)) : undefined });
      if (ok) await store.saveLibrary(lib);
      return { ok };
    });
  },
  /** The latest chapter was wrong (a site's mistake): yours counts, on every device. */
  async setLatest({ id, chap }) {
    const ok = await store.withLock(async () => {
      const lib = await store.loadLibrary();
      if (!lib.entries.has(id)) throw new Error(GONE);
      const ok = setLatest(lib, id, chap);
      if (ok) await store.saveLibrary(lib);
      return ok && canCheck(lib.entries.get(id));
    });
    // its next chapter may be another one now
    if (ok && (await store.getConfig()).releaseChecks) runReleaseChecks({ ids: [id], force: true }).catch(() => {});
    return {};
  },
  async edit({ id, patch }) {
    return store.withLock(async () => {
      const lib = await store.loadLibrary();
      const clean = {};
      for (const [k, v] of Object.entries(patch || {})) {
        if (k === 'name' && typeof v === 'string') clean.name = v.slice(0, 300);
        else if (k === 'url') clean.url = v ? String(v) : undefined;
        else if (k === 'folder' || k === 'type' || k === 'score') clean[k] = v === '' || v === null || v === undefined ? undefined : Number(v);
        else if (k === 'tags' && Array.isArray(v)) clean.tags = normalizeTags(v);
        else if (k === 'startTs' || k === 'endTs') clean[k] = v ? Number(v) : undefined;
      }
      if (clean.folder === undefined && 'folder' in clean) delete clean.folder; // folder is required by MangaPin
      if ('url' in clean && clean.url !== undefined && !/^https?:\/\//i.test(clean.url)) throw new Error('URL must be http(s)');
      const cur = lib.entries.get(id);
      if (!cur) throw new Error(GONE);
      // only real changes: an untouched "Save" must not bump ts or alter the entry's bytes
      for (const k of Object.keys(clean)) if (JSON.stringify(cur[k]) === JSON.stringify(clean[k])) delete clean[k];
      if (!Object.keys(clean).length) return { ok: true, unchanged: true };
      editEntry(lib, id, folderDates(cur, clean, Date.now()));
      await store.saveLibrary(lib);
      return { ok: true };
    });
  },
  async move({ id, url }) {
    const [{ siteId, slug, url: pageUrl }] = await Promise.all([newHome(url), syncFirst()]); // a site that is down or checks for bots: moved all the same
    let left = null;
    const newId = await store.withLock(async () => {
      const lib = await store.loadLibrary();
      const nid = moveEntry(lib, id, { siteId, slug, url: pageUrl });
      left = takeSeen(lib, nid); // read there before moving: the next chapter is taken; one further on may be a look, asked
      await store.saveLibrary(lib);
      return nid;
    });
    if (left?.url) await noteSkip(left, left.url, 'move');
    if (canCheck({ siteId, slug, url: pageUrl }) && (await store.getConfig()).releaseChecks) runReleaseChecks({ ids: [newId], force: true }).catch(() => {});
    return { id: newId, siteId };
  },
  // Move all (lib/move-all.js): one of a site's series is at `url` on the new one. The page then asks for the others one by
  // one (moveAllFind), so closing it stops the search, and moves the ones you leave ticked (moveMany)
  async moveAllStart({ siteId, url }) {
    const oneByOne = 'so Shiori can\'t work out the others from it. Move them one by one: open a series → Edit details → Move to another site.';
    const there = matchUrl(String(url).trim())?.siteId;
    if (there !== siteId && ID_SITES.has(there)) throw new Error(`On ${siteName(there)}, every series has its own id in its address, ${oneByOne}`);
    const hasId = `That address has a number or an id in it, and every series there has its own, ${oneByOne}`;
    if (/[?&](?!p(age)?=)[^=&#]+=\d+(?=[&#]|$)/i.test(url)) throw new Error(hasId); // ?title_no=95
    const from = siteName(siteId), bare = (s) => s.replace(/^www\./, ''), home = await keepingAlive(() => newHome(String(url).trim().replace(/[?#].*$/, '')));
    if (bare(home.siteId) === bare(siteId)) throw new Error(`That is on ${from} itself: paste an address on the new site.`);
    if (home.chapter) throw new Error('That is a chapter: paste the address of the series\' own page.');
    if (home.err) throw new Error(`Shiori has to read the pages there, to check the titles, and can't: ${home.err.message}`);
    const mine = [...(await store.loadLibrary()).entries.values()].filter((e) => e.siteId === siteId), names = pageNames(home.html, home.url);
    const e = mine.find((x) => namedAs(names, x.name));
    if (!e) throw new Error(`That page is ${names.length ? `“${names[0]}”` : 'without a title'}: you have no series of that title on ${from}. Paste the address of another one.`);
    // where the site sent it on to (https, www., its full address there): the address your visits will have
    const at = home.sentTo.replace(/[?#].*$/, ''), to = seriesOf(at)?.siteId ?? home.siteId, where = titleIn(at, e);
    if (!where) throw new Error(`That address doesn't have the title in it, ${oneByOne}`);
    if (where.id) throw new Error(hasId);
    // a site that answers any address with a page of that title: nothing it says about the others counts
    const [none] = likeAddresses(at, where, { siteId: '', slug: '', name: 'Qzxv Jwkp Vfbq' });
    const fake = await keepingAlive(() => newHome(none)).catch(() => null);
    if (fake && namedAs(pageNames(fake.html, none), 'Qzxv Jwkp Vfbq')) throw new Error(`${siteName(to)} shows a page for any title, also for one that doesn't exist, ${oneByOne}`);
    return { siteId: to, name: siteName(to), like: { url: at, where }, series: [e, ...mine.filter((x) => x !== e)].map((x) => ({ id: x.id, name: x.name })) };
  },
  /** One of them: { to } its new home, or { why } it has none; miss: it was looked for there; bad: the site didn't answer as it should; stop: no use asking on. */
  async moveAllFind({ id, siteId, like }) {
    const lib = await store.loadLibrary(), e = lib.entries.get(id);
    if (!e) return { why: 'no longer in your library' };
    const have = { why: `you already have it on ${siteName(siteId)}` };
    if ([...lib.entries.values()].some((x) => x.siteId === siteId && titleKey(x.name) === titleKey(e.name))) return have;
    let why = 'no page for it there', bad = false;
    const before = (u) => new URL(u).pathname.split('/').slice(0, like.where.part).join('/');
    for (const url of likeAddresses(like.url, like.where, e)) {
      let home;
      try { home = await keepingAlive(() => newHome(url)); if (home.err) throw home.err; } catch (err) {
        if (err.kind === 'blocked' || err.kind === 'busy') return { why: err.message, stop: true };
        bad = ['down', 'moved', 'error'].includes(err.kind);
        if (err.kind !== 'missing') why = err.message;
        continue;
      }
      bad = false;
      // sent to a search, or to an address of another kind: that is not how the others stand there
      if (new URL(home.sentTo).search || before(home.sentTo) !== before(url)) { why = `the site sends Shiori to another kind of page (${home.sentTo.slice(0, 120)})`; continue; }
      const names = pageNames(home.html, url);
      if (!namedAs(names, e.name)) { why = names.length ? `the page there is “${names[0].slice(0, 80)}”` : 'the page there has no title'; continue; }
      // sent on to its current address there: that one is the series
      const s = home.sentTo === url ? null : seriesOf(home.sentTo);
      if (s?.siteId === home.siteId && s.slug !== '/') home = homeAt(home.sentTo, s, home.html);
      if (findBySeries(lib, home.siteId, home.slug)) return have;
      return { to: { siteId: home.siteId, slug: home.slug, url: home.url } };
    }
    return { why, miss: true, bad };
  },
  /** notes: [id before, what to look at], for those not moved, and those whose question has no room among the notices. */
  async moveMany({ items }) {
    await syncFirst();
    const ids = [], left = [], notes = [];
    await store.withLock(async () => {
      const lib = await store.loadLibrary();
      for (const { id, to } of items) {
        if (!lib.entries.has(id)) { notes.push([id, 'no longer in your library']); continue; } // deleted meanwhile
        try { ids.push(moveEntry(lib, id, to)); } catch (e) { notes.push([id, `not moved: ${e.message}`]); continue; }
        const l = takeSeen(lib, ids.at(-1)); // (see move)
        if (l?.url) { if (left.push(l) > 20) notes.push([id, `moved. You read ch ${l.chap} there before: set it in its window if that is where you are`]); } // (newest20)
      }
      if (ids.length) await store.saveLibrary(lib);
    });
    for (const l of left.slice(0, 20)) await noteSkip(l, l.url, 'move');
    if (ids.length && (await store.getConfig()).releaseChecks) runReleaseChecks({ ids, force: true }).catch(() => {});
    return { moved: ids.length, notes };
  },
  async savePrefs({ prefs }) {
    // only these, only valid values (they reach every manga page's indicator)
    const p = prefs || {}, out = {};
    if (typeof p.pageIndicator === 'boolean') out.pageIndicator = p.pageIndicator;
    if (typeof p.boxNextUp === 'boolean') out.boxNextUp = p.boxNextUp;
    if (typeof p.boxHover === 'boolean') out.boxHover = p.boxHover;
    if (['compact', 'full'].includes(p.boxMode)) out.boxMode = p.boxMode;
    if (['right', 'left'].includes(p.boxSide)) out.boxSide = p.boxSide;
    if (['auto', 'light', 'dark'].includes(p.theme)) out.theme = p.theme;
    if (ACCENTS.some(([, hex]) => hex === p.accent)) out.accent = p.accent;
    if (Number.isInteger(p.unreadMin) && p.unreadMin >= 1 && p.unreadMin <= 999) out.unreadMin = p.unreadMin;
    const cfg = await store.setConfig(out);
    updateBadge(); // the toolbar badge takes the accent too, and counts from unreadMin
    refreshBoxes(); // and the reading box on open manga pages
    return { cfg };
  },
  async findCover({ id }) { return findCover(id); },
  async uploadCover({ id, b64 }) {
    const bytes = b64ToBytes(String(b64 || ''));
    if (!bytes.length || bytes.length > 15 * 1024 * 1024) throw new Error('Choose an image up to 15 MB.');
    let cover;
    try { cover = await makeCover(new Blob([bytes])); } catch { throw new Error('That file is not an image Shiori can read.'); }
    return setCover(id, cover);
  },
  async remove({ id }) {
    return store.withLock(async () => {
      const lib = await store.loadLibrary();
      if (!trashEntry(lib, id)) throw new Error(GONE);
      await store.saveLibrary(lib);
      return { ok: true };
    });
  },
  // many series at once (the library's Select): one save, so all of them or none
  async editMany({ ids, folder, addTag, removeTag }) {
    const off = removeTag === undefined ? [] : [removeTag, normalizeTag(removeTag) || removeTag].map(tagKey); // as typed, and by its usual name ("sci-fi")
    const into = folder === undefined ? null : Number(folder), tag = addTag === undefined ? null : normalizeTag(addTag);
    if (into !== null && !(Number.isInteger(into) && into > 0)) throw new Error('Choose a folder.');
    if (addTag !== undefined && !tag) throw new Error('That is not a tag name: it needs a letter.');
    return store.withLock(async () => {
      const lib = await store.loadLibrary(), now = Date.now();
      let changed = 0;
      for (const id of new Set(ids)) {
        const e = lib.entries.get(id), patch = {};
        if (!e) continue; // deleted meanwhile
        const tags = Array.isArray(e.tags) ? e.tags : [], has = (t) => tags.some((x) => tagKey(x) === tagKey(t));
        if (into !== null && into !== e.folder) patch.folder = into;
        if (tag && !has(tag)) patch.tags = [...tags, tag];
        if (tags.some((x) => off.includes(tagKey(x)))) patch.tags = tags.filter((x) => !off.includes(tagKey(x)));
        if (!Object.keys(patch).length) continue;
        editEntry(lib, id, folderDates(e, patch, now), now); // (a Finished date from before stays)
        changed++;
      }
      if (changed) await store.saveLibrary(lib);
      return { changed };
    });
  },
  async removeMany({ ids }) {
    return store.withLock(async () => {
      const lib = await store.loadLibrary(), removed = trashEntries(lib, ids);
      if (removed) await store.saveLibrary(lib);
      return { removed };
    });
  },
  // Duplicates: this one stays, the others go to the trash
  async keepOne({ id, shown }) {
    await syncFirst(); // kept on your other computer already: with another one kept here, both would be in the trash
    const moved = await store.withLock(async () => {
      const lib = await store.loadLibrary(), was = lib.entries.get(id)?.progress?.chap;
      keepOne(lib, id, shown);
      await store.saveLibrary(lib);
      return lib.entries.get(id).progress?.chap !== was && canCheck(lib.entries.get(id));
    });
    // its next chapter is another one now
    if (moved && (await store.getConfig()).releaseChecks) runReleaseChecks({ ids: [id], force: true }).catch(() => {});
    return {};
  },
  async trash() {
    const lib = await store.loadLibrary();
    return Object.entries(lib.trash).filter(([, t]) => t.e).map(([id, { at, e }]) => ({ id, at, name: e.name, siteId: e.siteId, chap: e.progress?.chap, folder: e.folder }))
      .sort((a, b) => b.at - a.at);
  },
  async restore({ id }) {
    let left = null;
    const r = await store.withLock(async () => {
      const lib = await store.loadLibrary();
      const since = lib.trash?.[id]?.at;
      const fresh = restoreEntry(lib, id);
      left = takeSeen(lib, fresh, since); // a chapter further on, opened while it was in the trash: maybe a look, asked
      await store.saveLibrary(lib);
      return { id: fresh };
    });
    if (left?.url) await noteSkip(left, left.url, 'restore');
    return r;
  },
  async purgeTrash({ id, ids } = {}) {
    return store.withLock(async () => {
      const lib = await store.loadLibrary();
      // Empty trash: the series the page showed (a sync may have brought one since); no ids: all of it (an id can be "", from an import)
      purgeTrash(lib, Array.isArray(ids) ? ids.map(String) : id == null ? undefined : [String(id)]);
      await store.saveLibrary(lib);
      return {};
    });
  },
  async library() {
    const lib = await store.loadLibrary();
    const { relerr = {} } = await api.storage.local.get('relerr');
    const chapLink = (e, ch) => { try { return typeof ch?.chap === 'number' ? chapterUrl(e, ch) : null; } catch { return null; } }; // no link for it
    return {
      entries: lib.order.map((id) => lib.entries.get(id)),
      labels: lib.labels,
      days: lib.days,
      seen: lib.seen,
      relerr,
      urls: Object.fromEntries(lib.order.map((id) => {
        const e = lib.entries.get(id);
        // as the reading box: a next found before you set progress back would skip chapters (and reading it undo that)
        const next = e.next && (!e.progress || e.next.chap > e.progress.chap) && freshNext(e) ? e.next : null;
        return [id, { series: liveUrl(e.siteId, e.url) || seriesUrl(e, { link: true }), next: chapLink(e, next), last: e.progress?.chap === 0 && !e.progress.slug ? null : chapLink(e, e.progress) }]; // (0 typed in: to start over)
      })),
    };
  },
  async notices() {
    const { notices = [] } = await api.storage.local.get('notices');
    const mine = api.runtime.getManifest().version;
    const synced = notices.some((n) => n.kind === 'backup') && !!(await davFromSettings());
    const ofSeries = (n) => n.kind === 'skipped' || n.kind === 'hiatus'; // these stand only while the library says so too
    const lib = notices.some(ofSeries) ? await store.loadLibrary() : null, into = (await store.getConfig()).releaseFolder;
    const open = (n) => {
      if (n.kind === 'hiatus') return into !== HIATUS && waiting(lib, n).length > 0;
      const e = lib.entries.get(n.id);
      return !!e && !(e.progress?.chap >= n.chap);
    };
    // one you read up to since goes for good (set back later, it must not come back; it counts in the 20 kept)
    const done = notices.filter((n) => ofSeries(n) && !open(n)).map((n) => n.nid);
    if (done.length) await editNotices((list) => list.filter((x) => !done.includes(x.nid)));
    const now = (n) => { // where you are now
      if (n.kind === 'skipped') return { ...n, from: lib.entries.get(n.id).progress?.chap ?? null };
      if (n.kind !== 'hiatus') return n;
      const names = new Map(folderChoices(lib.labels, lib.entries.values()));
      return { ...n, folder: names.get(HIATUS), to: names.get(into) || `Folder ${into}`, series: waiting(lib, n).map((e) => ({ name: e.name, chap: e.latest.chap, from: e.progress.chap })) };
    };
    // not an update you have, nor a backup reminder once the library is on your server too
    return notices.filter((n) => !done.includes(n.nid) && (n.kind !== 'update' || newer(n.version, mine)) && (n.kind !== 'backup' || !synced)).map(now);
  },
  /** Sync settings → Status → Copy diagnostics: for a bug report, nothing from the library (lib/diagnostics.js). */
  async diagnostics() {
    const [cfg, token, sync, lib, coverKeys, { siteHealth = {}, relerr = {} }] = await Promise.all([store.getConfig(), store.getToken(), store.getSyncState(), store.loadLibrary(), store.coverKeys(), api.storage.local.get(['siteHealth', 'relerr'])]);
    const allSites = await api.permissions.contains({ origins: ['<all_urls>'] }).catch(() => null);
    return diagnostics({ version: api.runtime.getManifest().version, browser: navigator.userAgent, cfg, hasToken: !!token, sync, entries: lib.entries.values(), covers: coverKeys.length, health: siteHealth, relerr, allSites });
  },
  /** Settings → Sites: every site you have series on, with this device's view of it. */
  async sites() {
    const lib = await store.loadLibrary();
    const health = await healthAll();
    const { relerr = {} } = await api.storage.local.get('relerr');
    const by = new Map();
    for (const e of lib.entries.values()) {
      if (e.siteId === 'my.mangapin.com') continue; // MangaPin's own reader, not a manga site
      const r = by.get(e.siteId) || { siteId: e.siteId, series: 0, failing: 0 };
      r.series++; if (relerr[e.id]) r.failing++;
      by.set(e.siteId, r);
    }
    const { siteIcons = {} } = await api.storage.local.get('siteIcons');
    const list = [...by.values()].sort((x, y) => y.series - x.series).map((r) => {
      const a = getAdapter(r.siteId);
      const h = health[r.siteId] || {};
      const host = a ? a.host : r.siteId;
      return {
        ...r, name: a ? a.name : r.siteId, builtIn: !!a, host, icon: siteIcons[r.siteId]?.img || null,
        link: HOST_RE.test(host) && !privateUrl(`https://${host}/`) ? `https://${host}/` : null, // its home page, on the domain in use
        // the domains you can switch to: its own ones, and ones that showed your series
        hosts: a ? [...new Set([...ownHosts(r.siteId), ...(h.found || []).filter((f) => verified(f.checked, f.of)).map((f) => f.host)])] : [],
        canCheck: [...lib.entries.values()].some((e) => e.siteId === r.siteId && canCheck(e)),
        ...siteState(h), ok: h.ok, visit: h.visit, fail: h.fail, looked: h.looked, found: h.found,
      };
    });
    fetchIcons(list).catch((e) => console.warn('[shiori icons]', e)); // the page swaps them in as they come
    return list;
  },
  async checkSite({ siteId }) {
    const lib = await store.loadLibrary();
    const ids = [...lib.entries.values()].filter((e) => e.siteId === siteId && canCheck(e)).map((e) => e.id);
    if (ids.length) await runReleaseChecks({ ids, force: true });
    if (getAdapter(siteId)) await lookAround(siteId, { manual: true });
    return { checked: ids.length };
  },
  async switchSite({ siteId, host }) { await switchSite(String(siteId), String(host || '').toLowerCase()); return { ok: true }; },
  async notice({ nid, act }) {
    const { notices = [] } = await api.storage.local.get('notices');
    const n = notices.find((x) => x.nid === nid);
    if (n && n.kind === 'moved') { // a site that moved: Switch, or "not now" for that domain this week
      if (act === 'fix') await switchSite(n.id, n.to);
      else await updateHealth((all) => { Object.assign(all[n.id] ||= {}, { dismissed: { host: n.to, at: Date.now() }, told: true }); }); // (told: you know it doesn't work)
    } else if (n && act === 'fix' && n.kind === 'update') {
      await api.tabs.create({ url: RELEASES_URL });
    } else if (n && act === 'fix' && (n.kind === 'restored' || n.kind === 'progress')) { // backup: the page opens Import / Export
      await store.withLock(async () => {
        const lib = await store.loadLibrary();
        if (n.kind === 'progress' && lib.entries.get(n.id)?.progress?.chap !== n.to) throw new Error('Progress changed since this notice: set it in the series window.');
        const ok = n.kind === 'restored' ? trashEntry(lib, n.id) : setProgress(lib, n.id, typeof n.from === 'number' ? n.from : 0, { manual: true });
        if (ok) await store.saveLibrary(lib);
      });
    } else if (n && act === 'fix' && n.kind === 'hiatus') {
      await handlers.editMany({ ids: waiting(await store.loadLibrary(), n).map((e) => e.id), folder: (await store.getConfig()).releaseFolder });
    } else if (n && act === 'fix' && n.kind === 'skipped') { // a skip read with the reading box off: Save ch N
      await store.withLock(async () => {
        const lib = await store.loadLibrary();
        const { entry, match } = locate(lib, n.url);
        // an address that is only an id says nothing after a restart: then the notice's own series and chapter, if still of that site
        if (entry ? entry.id !== n.id : !onHost(lib, n.url).some((e) => e.id === n.id)) throw new Error('This series is not at that address in your library any more: set it in the series window.');
        if (match?.kind === 'chapter' || getAdapter(entry?.siteId) ? trackVisit(lib, n.url, Date.now(), { bumpLatest: false }) : setProgress(lib, n.id, n.chap, { slug: pageOf(new URL(n.url)) })) { countRead(lib, await store.deviceId()); await store.saveLibrary(lib); }
      });
    }
    await editNotices((list) => list.filter((x) => x.nid !== nid)); // the list as it is now: a sync may have added one meanwhile
    return { ok: true };
  },
  async covers({ keys }) {
    const m = await store.getCovers(keys || []);
    return Object.fromEntries(m);
  },
  // a file sent by the page in parts (one message holds at most 64 MiB; a big MangaPin export is more)
  async importPart({ id, i, part }) {
    if (i === 0) upload = { id, parts: [] };
    if (upload.id !== id || upload.parts.length !== i || typeof part !== 'string') throw new Error('The file did not arrive whole: try again.');
    upload.parts.push(part);
    return true;
  },
  /** The copies of the library Shiori keeps on your server; one of them goes through importFile like a file. */
  async cloudBackups() { return listBackups(await needDav()); },
  async cloudBackup({ name, size }) { return keepingAlive(async () => readBackup(await needDav(), name, size)); },
  async importFile({ text, upload: id, parts, mode, source, apply, planId }) {
    if (id !== undefined) {
      if (upload.id !== id || upload.parts.length !== parts) throw new Error('The file did not arrive whole: try again.');
      text = upload.parts.join('');
      upload = { id: null, parts: [] };
    }
    source = ['mangapin', 'csv'].includes(source) ? source : 'shiori';
    mode = mode === 'replace' && source !== 'csv' ? 'replace' : 'merge'; // a CSV only adds series and moves chapters forward
    // Replace decides which series exist on every device: pull the server first so series
    // that so far only exist elsewhere are in the plan (and get deleted, not resurrected).
    let syncWarning = '';
    if (mode === 'replace' && (await davFromSettings())) {
      const r = await runSync('manual');
      if (r && r.ok === false) syncWarning = `Could not sync first (${r.error}): series that exist only on your other devices will not be removed.`;
    }
    return store.withLock(async () => {
      const lib = await store.loadLibrary();
      const plan = source === 'csv' ? planCsv(lib, text, Date.now(), await store.deviceId()) : planImport(lib, new Set(await store.coverKeys()), text, mode, Date.now(), source);
      plan.summary.syncWarning = syncWarning;
      if (apply) {
        if (planId && planId !== plan.summary.planId) throw new Error('PLAN_CHANGED: your library changed since the dry run (a sync ran). Review the new summary.');
        // the push after an import overwrites the server's library (a backup's deletes too): keep its copy first
        await store.setSyncState({ snapNext: true });
        const before = await store.loadLibrary(); // planImport may share objects with `lib`
        await store.putCovers(plan.covers);
        await store.saveLibrary(plan.lib);
        // restores are in the dry run you just confirmed. Old progress from the file only for Replace: a merge
        // keeps a series you deleted deleted, so there an "older" chapter is the other browser's reading
        await addNotices(surprises(before, plan.lib, { restored: false, progress: mode === 'replace' })).catch(() => {});
      }
      if (apply) setTimeout(adopt, 0); // after this lock
      return { summary: plan.summary, applied: !!apply };
    });
  },
  async exportFile() {
    const lib = await store.loadLibrary();
    const covers = await store.getCovers(await store.coverKeys());
    const id = crypto.randomUUID(); // another export (a second page, a double click) replaces this one
    exported = { id, text: exportBackup(lib, (k) => covers.get(k)) };
    await api.storage.local.set({ backupDue: Date.now() + BACKUP_EVERY_MS }); // a backup now: the next reminder in 30 days
    await editNotices((list) => list.filter((n) => n.kind !== 'backup')); // and done, however you got to Export
    return { id, name: exportFileName(), size: exported.text.length }; // the page reads it with exportPart
  },
  async exportCsv() { // a few MB at most: one message
    return { name: exportFileName().replace(/\.json$/, '.csv'), text: libraryCsv(await store.loadLibrary()) };
  },
  exportPart({ id, from, to }) {
    if (id !== exported.id) throw new Error('Export was interrupted: try again.');
    const part = exported.text.slice(from, to);
    if (to >= exported.text.length) exported = { id: null, text: '' }; // read to the end: free it
    return part;
  },
  async saveSettings({ cfg, token }) {
    cfg = { ...(cfg || {}) }; // (what it doesn't say stays)
    const saved = await store.getConfig();
    const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
    // the saved token belongs to the saved server: a different server needs its own (same rule as Test)
    if (!token && cfg.davUrl && origin(cfg.davUrl) !== origin(saved.davUrl) && (await store.getToken())) {
      throw new Error('Enter the app password for this server: the saved one is only ever sent to the server it was saved for.');
    }
    if (cfg.davUrl) new WebDav({ url: cfg.davUrl, user: (cfg.user ?? saved.user) || 'x', token: 'x' }); // throws for http:// etc.
    // a bare server address: store the WebDAV folder it actually serves (when the server says so)
    const tok = token || (await store.getToken());
    if (cfg.davUrl !== undefined) await setGuard(saved.davUrl, cfg.davUrl); // the server typed is asked before it is saved
    if (cfg.davUrl && tok && /^https?:\/\/[^/]+\/?$/i.test(cfg.davUrl)) {
      try { cfg.davUrl = await findDavRoot({ url: cfg.davUrl, user: cfg.user ?? saved.user, token: tok }); } catch { /* saved as typed; Test connection explains */ }
    }
    // the token first, bound to its server, then the address: a sync starting in between finds
    // them not matching and skips, instead of sending one server's token to the other
    const url = cfg.davUrl || saved.davUrl;
    if (typeof token === 'string' && token) await store.setToken(token, url);
    else if (token === null) await store.setToken('');
    else if (await store.getToken()) await store.setToken(await store.getToken(), url); // same server: bind an older save
    const next = await store.setConfig(cfg);
    await store.setSyncState({ dirsOk: false, etag: null, snapDay: null, docPut: false, authPaused: false, failSince: 0, fails: 0, failTold: false });
    await dropNotice('sync');
    if (!next.releaseChecks) await dropNotice('quiet');
    updateBadge(); // it counts the release-check folder
    refreshBoxes(); // and the boxes offer to move a series there
    return { cfg: next };
  },
  async testConnection({ cfg, token }) {
    const saved = await store.getConfig();
    const url = (cfg && cfg.davUrl) || saved.davUrl;
    const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
    const savedToken = await store.getToken();
    if (!token && !savedToken) return { ok: false, error: 'Enter the app password to test the connection.' };
    if (!token && origin(url) !== origin(saved.davUrl)) return { ok: false, error: 'Enter the app password to test a different server (the saved one is only sent to the saved server).' };
    const tok = token || savedToken;
    try {
      const user = (cfg && cfg.user) || saved.user;
      await setGuard(saved.davUrl, url); // the server typed: let through while it is tried (until the next Save)
      const found = await findDavRoot({ url, user, token: tok });
      const dav = new WebDav({ url: found, user, token: tok });
      const lib = await dav.head('Shiori/library.json');
      const where = found !== new URL(url).href ? ` WebDAV folder: ${found} — Save to keep it.` : '';
      return { ok: true, davUrl: found, message: (lib ? 'Connected. Shiori/library.json exists on the server.' : 'Connected. No library on the server yet — the first sync will create Shiori/.') + where };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  },
  async syncNow() { return runSync('manual'); },
  async checkReleases({ ids, force = true }) {
    const r = await runReleaseChecks({ ids, force });
    // the "Check releases" button (all series) also fills in missing covers, now and without the weekly wait
    if (!ids && r && !r.skipped) r.covers = await fillMissingCovers({ manual: true }).catch(() => 0);
    return r;
  },
  async saveLabels({ labels, base = {} }) {
    return store.withLock(async () => {
      const lib = await store.loadLibrary();
      const now = Date.now();
      const next = structuredClone(lib.labels || { folder: {} });
      for (const kind of ['folder']) {
        const want = (labels && labels[kind]) || {}, was = (base && base[kind]) || {};
        next[kind] ||= {};
        // only what the user changed in the form; untouched rows keep whatever synced meanwhile
        for (const k of new Set([...Object.keys(want), ...Object.keys(was)])) {
          if (!/^-?\d+$/.test(k)) continue;
          const n = String(want[k] ?? '').slice(0, 60);
          if (n === (was[k] ?? '')) continue;
          // '' = removed (syncs as a removal). Later than the name it replaces, which another PC may have
          // stamped with a clock ahead of this one's: the next sync would undo yours
          const t = next[kind][k]?.ts;
          next[kind][k] = { name: n, ts: Math.max(now, typeof t === 'number' ? t + 1 : 0) };
        }
      }
      lib.labels = next;
      await store.saveLibrary(lib);
      return { ok: true };
    });
  },
};

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== api.runtime.id) return false;
  // our own extension pages (popup, library) only when the sender says so; anything else is a web page
  const ext = typeof sender.url === 'string' && sender.url.startsWith(api.runtime.getURL(''));
  // the page indicator (our own injected code, in a web page's tab) may only act on that tab's page
  if (sender.tab && !ext) {
    if (!msg || typeof sender.tab.id !== 'number') return false;
    const tabId = sender.tab.id;
    // …or save the held read on that tab's page (only one Shiori held, for exactly this address)
    if (msg.type === 'undoRead') {
      (async () => {
        await sitesReady;
        const u = await getUndo(tabId);
        if (!u || u.undone || !sameRead(u.url, sender.tab.url) || msg.url !== dropHash(sender.tab.url)) throw new Error('Nothing to undo here.');
        await store.withLock(async () => {
          const lib = await store.loadLibrary();
          if (lib.entries.get(u.id)?.progress?.chap !== u.chap) throw new Error('Progress changed meanwhile.');
          // its link too (comix needs it); stamped right after the undone read, not now: reads on your
          // other PC since then still count
          const t = lib.entries.get(u.id).progress.ts;
          setProgress(lib, u.id, u.prev, { manual: true, slug: u.prevSlug, now: typeof t === 'number' ? t + 1 : undefined });
          await store.saveLibrary(lib);
        });
        await setUndo(tabId, { ...u, undone: true }); // the chapter stays: Save ch N puts it back
        await showIndicator(tabId, sender.tab.url, false);
      })().then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true;
    }
    if (msg.type === 'confirmRead') {
      (async () => {
        await sitesReady;
        const url = sender.tab.url;
        let h = await getHeld(tabId);
        if (h && !sameRead(h.url, url)) h = null; // held on a page this tab has left
        const u = await getUndo(tabId);
        if (!h && u && u.undone && sameRead(u.url, url)) h = { url }; // Save after Undo (on any page of that chapter)
        // nothing held for it (not yet, or the browser restarted since): the box's page, if it is still this tab's and still a skip
        if (!h && typeof msg.url === 'string' && msg.url === dropHash(url) && farRead(await store.loadLibrary(), msg.url, await gapFor(msg.url))) h = { url };
        if (!h) throw new Error('Nothing to save here.');
        await trackTab(tabId, url, { confirmed: true });
      })().then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true;
    }
    // …or say No to the skip held on that tab's page: it stays unsaved, and the box gets small
    if (msg.type === 'declineRead') {
      (async () => {
        await sitesReady;
        const h = await getHeld(tabId);
        if (!h || h.declined || !sameRead(h.url, sender.tab.url) || msg.url !== dropHash(sender.tab.url)) throw new Error('Nothing to answer here.');
        await setHeld(tabId, { ...h, declined: true });
        await showIndicator(tabId, sender.tab.url, false);
      })().then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true;
    }
    // …or open the box's "Next: <series>" in that tab (from here, so the page never sees its address)
    if (msg.type === 'openNextUp') {
      (async () => {
        await sitesReady;
        const lib = await store.loadLibrary();
        const at = typeof msg.url === 'string' ? pageSeries(lib, msg.url) : null;
        if (!at || at !== pageSeries(lib, sender.tab.url)) throw new Error('The page changed.');
        const cfg = await store.getConfig();
        const e = locate(lib, sender.tab.url).entry;
        const next = e && cfg.boxNextUp ? nextUp(lib, cfg.releaseFolder, e.id, cfg.unreadMin) : null;
        if (!next) throw new Error('Nothing new to read next.');
        await api.tabs.update(tabId, { url: next.url });
      })().then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true;
    }
    if (msg.type !== 'pinFromPage' && msg.type !== 'editFromPage') return false;
    // what the box's forms send: typed by you, still checked (name, folder number, chapter)
    const folder = Number.isInteger(msg.folder) && msg.folder >= 1 && msg.folder <= 9999 ? msg.folder : undefined;
    const chap = msg.chap === null ? null : typeof msg.chap === 'number' && Number.isFinite(msg.chap) && msg.chap >= 0 && msg.chap < 1e6 ? msg.chap : undefined;
    const name = typeof msg.name === 'string' ? msg.name.trim().slice(0, 300) : '';
    const act = (async () => {
      await sitesReady;
      // the series the form was opened for must still be this tab's: a page script can change the
      // address under your click (to another series' page)
      const lib = await store.loadLibrary();
      const at = typeof msg.url === 'string' ? pageSeries(lib, msg.url) : null;
      if (!at || at !== pageSeries(lib, sender.tab.url)) throw new Error('The page changed: open the form again.');
      if (msg.type === 'editFromPage') return editPage(msg.url, { folder, chap, replaceEnd: msg.finish === 'today' });
      const r = await keepingAlive(() => pinTab(tabId, { name: name || undefined, folder, chap, url: msg.url })); // (see pin)
      if (r && r.already) throw new Error('Already pinned: use Edit.'); // your name/folder/chapter were not applied
      return r;
    })();
    act.then(
      (r) => { sendResponse({ ok: true, result: { done: !!r } }); return api.tabs.get(tabId).then((t) => showIndicator(tabId, t.url)); },
      (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }),
    ).catch(() => {});
    return true;
  }
  // everything else: only our own extension pages (no sender address: refused)
  if (!ext) return false;
  const h = msg && handlers[msg.type];
  if (!h) return false;
  // (Firefox stops the background after 30 s without an extension API call, an answer still owed or not)
  keepingAlive(() => sitesReady.then(() => h(msg))).then(
    (r) => sendResponse({ ok: true, result: r }),
    (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }),
  );
  return true; // async response
});

// debugging / e2e hooks (service-worker global only; not reachable from web pages)
globalThis.shiori = { findNext, store, runSync, runReleaseChecks, fillMissingCovers, handlers, goNext, remindBackup, remindSync, checkUpdate, newer, addNotices, rememberListed, trackTab, noteSkip, rememberGap };
