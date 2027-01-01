// The background worker itself, in Node with a made-up browser: orders of events a real browser gives too rarely to test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setLatest } from '../src/lib/library.js';
import { Store, MemoryArea } from '../src/lib/store.js';
import { dueEntries } from '../src/lib/releases.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const on = {}; // 'tabs.onRemoved' -> its listeners
const event = (name) => ({ addListener: (f) => (on[name] ||= []).push(f) });
const area = (lag) => { // storage whose answer takes `lag(key)` ms to come back
  const m = new MemoryArea();
  return { get: async (k) => { const v = await m.get(k); await wait(lag(k)); return v; }, set: async (o) => m.set(o), remove: async (k) => m.remove(k) };
};

const series = '01J76XYCERXE60T7FKXVCCAQ0H', chapter = '01J76XZ1Q2ABCDEFGHJKMNPQRS';
const page = `https://weebcentral.com/chapters/${chapter}`; // which series it is of, only the learnt chapters say
const arena = (n) => `https://arenascan.com/solo-max-chapter-${n}/`, other = (n) => `https://arenascan.com/other-one-chapter-${n}/`;
const tabs = new Map([[1, page], [2, arena(6)], [3, other(8)]].map(([id, url]) => [id, { id, url, status: 'complete' }]));

const shown = new Map(), titles = new Map();
const local = area((k) => (k === 'chapterIds' ? 60 : 0)), session = area(() => 20);
globalThis.chrome = {
  runtime: { id: 'shiori', getURL: (p) => `chrome-extension://shiori/${p}`, getManifest: () => ({ version: '0.0.0' }), sendMessage: async () => {}, onMessage: event('message'), onInstalled: event('installed'), onStartup: event('startup') },
  storage: { local, session, onChanged: event('changed') },
  alarms: { get: async () => null, create() {}, clear: async () => true, onAlarm: event('alarm') },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  tabs: { get: async (id) => { if (!tabs.has(id)) throw new Error('no such tab'); return tabs.get(id); }, query: async () => [], onUpdated: event('updated'), onActivated: event('activated'), onRemoved: event('removed'), onReplaced: event('replaced') },
  // what a page answers: `shown.get(tabId)`: the status it was sent with, or 'error page' (the browser's own); nothing else is read from it
  scripting: { executeScript: async ({ target, func }) => {
    const v = shown.get(target.tabId);
    if (v === 'error page') throw new Error('Frame with ID 0 is showing error page');
    if (func.name === 'func') return [{ result: { title: titles.get(target.tabId) || '', links: [[`https://weebcentral.com/series/${series}/x`, 'x']] } }]; // (learnFromPage)
    return func.name === 'loadedPage' ? [{ result: { url: tabs.get(target.tabId).url, status: v ?? 200 } }] : [];
  } },
};
{
  const store = new Store(local);
  await store.setConfig({ autoSync: false, releaseChecks: false });
  await store.withLock(async () => {
    const lib = await store.loadLibrary();
    for (const [id, siteId, slug, chap] of [['WeebCent01', 'weebcentral', series, 4], ['ArenaSolo1', 'arena', 'solo-max', 5], ['ArenaOther', 'arena', 'other-one', 7], ['ThunderEar', 'thunder', 'early', 4]]) {
      lib.entries.set(id, { id, siteId, slug, name: id, folder: 1, tags: [], cLang: 'en', progress: { chap, ts: 5 }, ts: 5, createTs: 5 });
      lib.order.push(id);
    }
    lib.sites = { thunder: { host: 'en-thunderscans.example', ts: 5 } };
    await store.saveLibrary(lib);
  });
  await local.set({ chapterIds: [[`weebcentral|${chapter}`, { slug: series, chap: 5 }]] });
}
const { cleanName } = await import('../src/lib/adapters.js');
await import('../src/background.js');
// a chapter opened as the worker wakes, on a domain you switched its site to: the sites are not loaded yet when its 5 s begin
const early = { id: 71, url: 'https://en-thunderscans.example/early-chapter-5/', status: 'complete', active: true };
tabs.set(71, early); for (const f of on.updated) f(71, { url: early.url }, early);
const { store, trackTab, runReleaseChecks, handlers } = globalThis.shiori;
/** A click in the reading box of that tab. */
const box = (tabId, msg) => new Promise((done) => on.message[0]({ url: tabs.get(tabId).url, ...msg }, { id: 'shiori', url: tabs.get(tabId).url, tab: tabs.get(tabId) }, done));
const progress = async (id) => (await store.getEntry(id)).progress.chap;

test('a button of the box pressed as the worker wakes waits for what it needs to know the page', async () => {
  assert.deepEqual(await box(1, { type: 'editFromPage', chap: 5 }), { ok: true, result: { done: true } }); // first in this file: the worker has just started
  assert.equal(await progress('WeebCent01'), 5);
});

test('Undo stays in every tab when two tabs save, or one closes, at the same moment', async () => {
  tabs.set(4, { id: 4, url: arena(6), status: 'complete' });
  await Promise.all([trackTab(2, arena(6)), trackTab(3, other(8)), ...on.removed.map((f) => f(4))]);
  await wait(100);
  assert.deepEqual([await progress('ArenaSolo1'), await progress('ArenaOther')], [6, 8]);
  assert.deepEqual([await box(2, { type: 'undoRead' }), await box(3, { type: 'undoRead' })], [{ ok: true }, { ok: true }]);
  assert.deepEqual([await progress('ArenaSolo1'), await progress('ArenaOther')], [5, 7]);
});

test('a chapter opened as the worker wakes, on a domain you switched the site to, counts after its 5 seconds', async () => {
  for (let i = 0; i < 60 && (await progress('ThunderEar')) !== 5; i++) await wait(100);
  assert.equal(await progress('ThunderEar'), 5);
});

test('chapters open while Shiori is updated count and get their box; a tab Chrome put to sleep keeps its Undo', async () => {
  const query = chrome.tabs.query, open = [{ id: 21, url: arena(6), status: 'complete', active: true }, { id: 22, url: arena(7), status: 'complete', active: false }];
  for (const t of open) tabs.set(t.id, t);
  try {
    chrome.tabs.query = async () => open;
    for (const f of on.installed) f({ reason: 'update' });
    await wait(5400);
    assert.equal(await progress('ArenaSolo1'), 6);
    assert.equal((await session.get('waiting:22'))['waiting:22'], arena(7)); // counts once you look at it
    // 6 taken back; the tab sleeps, and comes back with another id
    assert.deepEqual(await box(21, { type: 'undoRead' }), { ok: true });
    for (const f of on.replaced) await f(23, 21);
    await wait(60);
    tabs.set(23, { ...open[0], id: 23 });
    await trackTab(23, arena(6));
    assert.equal(await progress('ArenaSolo1'), 5);
  } finally { chrome.tabs.query = query; for (const id of [21, 22, 23]) { tabs.delete(id); for (const f of on.removed) f(id); } }
});

test('several tabs loading at the same moment: the chapters and the skipped number each one saw are all remembered', async () => {
  const { rememberListed, rememberGap } = globalThis.shiori, names = ['a', 'b', 'c'];
  await Promise.all([...names, 'a'].map((n) => rememberListed(`arena|${n}`, [{ chap: 1, url: `https://arenascan.com/${n}-chapter-1/` }], []))); // (a: in two tabs)
  await Promise.all(names.map((n) => rememberGap(`https://arenascan.com/${n}-chapter-63/`, 63, 65)));
  const { listed, gaps } = await session.get(['listed', 'gaps']);
  assert.deepEqual(listed.map(([, l]) => l.length), [1, 1, 1], 'a chapter seen in two tabs is kept once');
  assert.deepEqual([listed.map(([k]) => k).sort(), gaps.map(([k]) => k).sort()], [names.map((n) => `arena|${n}`), names.map((n) => `arena|${n}`)]);
});

test('a latest chapter you corrected is skipped by the checks of the background too, while the site lists the wrong one', async () => {
  const real = globalThis.fetch;
  try {
    let list = [5, 6, 1223]; globalThis.fetch = async (url) => page200(url, chapters('solo-max', ...list));
    await library([['ArenaSolo1', 'arena', 'solo-max', 5]]);
    const check = async () => { await runReleaseChecks({ ids: ['ArenaSolo1'], force: true }); return (await store.getEntry('ArenaSolo1')).latest.chap; };
    assert.equal(await check(), 1223);
    await store.withLock(async () => { const l = await store.loadLibrary(); setLatest(l, 'ArenaSolo1', 6); await store.saveLibrary(l); });
    assert.equal(await check(), 6);
    list = [5, 6, 7, 1223];
    assert.equal(await check(), 7);
  } finally { globalThis.fetch = real; }
});

test('a bot check: the tab you have open there is asked, on the domain you read on; no private window, and nothing without a tab', async () => {
  const real = globalThis.fetch, { setTimeout } = globalThis, { query } = chrome.tabs, { executeScript } = chrome.scripting, asked = [];
  let open = [], says = null;
  chrome.tabs.query = async () => open;
  chrome.scripting.executeScript = async (o) => {
    if (o.args?.length !== 3) return executeScript(o); // (throughTab)
    asked.push([o.target.tabId, o.args[0]]);
    if (says) return [{ result: await (says[o.target.tabId] ?? says) }];
    return [{ result: { url: o.args[0], status: 200, ok: true, redirected: false, text: '<h1>Solo Max</h1><a href="/title/ab12-solo-max/77-chapter-9">Chapter 9</a>' } }];
  };
  globalThis.fetch = async (url, { signal }) => {
    signal.throwIfAborted();
    return Object.defineProperty(new Response('<title>Just a moment...</title>', { status: 403 }), 'url', { value: String(url) });
  };
  try {
    await library([['ComixSolo1', 'comix', 'ab12-solo-max', 5]]);
    const check = async () => { asked.length = 0; const r = await runReleaseChecks({ ids: ['ComixSolo1'], force: true }); return [r.errors.map((e) => e.kind), asked.length]; };
    assert.deepEqual(await check(), [['blocked'], 0]);
    // (comix.to is closed: a tab left there shows its "we moved" page; comix.click may be anyone's, http: too)
    open = [{ id: 6, url: 'https://comix.to/title/zz-other' }, { id: 7, url: 'https://comix.st/title/zz-other', incognito: true }, { id: 8, url: 'https://comix.example.com/' }, { id: 5, url: 'https://comix.click/' }, { id: 4, url: 'http://comix.st/' }, { id: 9, url: 'https://comix.st/', discarded: true }];
    assert.deepEqual(await check(), [['blocked'], 0]);
    open.push({ id: 10, url: 'https://comix.st/title/zz-other' });
    await check();
    assert.deepEqual(asked, [[10, 'https://comix.st/title/ab12-solo-max']]);
    assert.equal((await store.getEntry('ComixSolo1')).latest.chap, 9);
    // which of the three it was is said: no tab, a tab refused as well, a tab without an answer
    const why = async () => (await runReleaseChecks({ ids: ['ComixSolo1'], force: true })).errors[0].error;
    says = { url: 'https://comix.st/x', status: 403, ok: false, redirected: false, text: '<title>Just a moment...</title>' };
    assert.match(await why(), /bot check \(Cloudflare\), also through your tab there \(HTTP 403\)\. Reload/);
    says = { silent: 'Failed to fetch' };
    assert.match(await why(), /your tab there gave Shiori no answer \(Failed to fetch\)\. Reload/);
    // the tab you used last is asked first (an old one may be asleep), then another
    open.push({ id: 11, url: 'https://comix.st/', lastAccessed: 5 }, { id: 12, url: 'https://comix.st/', lastAccessed: 9 });
    asked.length = 0;
    await why();
    assert.deepEqual(asked.map(([id]) => id), [12, 11]);
    // one that worked before and never answers now: the site isn't "not answering" (that looks for its new domain)
    says = null; await check(); says = { 12: new Promise(() => {}), 11: new Promise(() => {}) };
    globalThis.setTimeout = (f, ms) => setTimeout(f, ms / 100);
    assert.match(await why(), /bot check .* no answer \(it took too long\)/);
    globalThis.setTimeout = setTimeout;
    open = [];
    assert.match(await why(), /Open the site in a tab/);
    // a page names an address of another site as its cover: not asked for through your tab there, with your login
    await library([['GenericSr1', 'pages.example', '/manga/moon', 5]]);
    open = [{ id: 20, url: 'https://forum.example/' }, { id: 21, url: 'https://pages.example/' }];
    let img = 'https://forum.example/account/delete';
    globalThis.fetch = async (url) => (/\/manga\/moon/.test(url) ? page200(url, `<title>Moon</title><h1>moon</h1><meta property="og:image" content="${img}">`) : new Response('', { status: 403 }));
    asked.length = 0; says = { url: 'x', status: 403, ok: false };
    await assert.rejects(handlers.findCover({ id: 'GenericSr1' }));
    assert.deepEqual(asked, []);
    img = 'https://pages.example/moon.jpg';
    await assert.rejects(handlers.findCover({ id: 'GenericSr1' }), /Reload the site in a tab/);
    assert.deepEqual(asked, [[21, img]]);
  } finally { globalThis.setTimeout = setTimeout; globalThis.fetch = real; chrome.tabs.query = query; chrome.scripting.executeScript = executeScript; await local.set({ siteHealth: {}, relerr: {} }); await library([['ArenaSolo1', 'arena', 'solo-max', 5]]); }
});

test('a dead site that sends Shiori to an address of another site you have open: your tab there, with your login, is not asked for it', async () => {
  const real = globalThis.fetch, { query } = chrome.tabs, { executeScript } = chrome.scripting, asked = [], victim = 'https://bank.example/transfer?to=evil';
  const check = (url, from) => { const r = new Response('<title>Just a moment...</title>', { status: 403 }); Object.defineProperty(r, 'url', { value: url }); return from ? Object.defineProperty(r, 'redirected', { value: true }) : r; };
  chrome.tabs.query = async () => [{ id: 30, url: 'https://bank.example/account' }];
  chrome.scripting.executeScript = async (o) => { if (o.args?.length !== 3) return executeScript(o); asked.push(o.args[0]); return [{ result: { url: o.args[0], status: 200, ok: true, text: 'done' } }]; };
  let plain = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('kingofshojo.com')) return check(victim, true);
    if (String(url) === victim) { plain++; return check(victim); }
    throw new TypeError('Failed to fetch');
  };
  try {
    await library(['a', 'b', 'c'].map((s) => [`KingSer00${s}`, 'kingofshojo', `story-${s}`, 5]));
    await store.setConfig({ releaseChecks: true, releaseFolder: 1 });
    await local.set({ siteHealth: {}, relerr: {}, relchk: {}, siteList: { at: Date.now(), sites: {}, latest: null } });
    assert.deepEqual((await runReleaseChecks({})).errors.map((e) => e.kind), ['moved', 'moved', 'moved']);
    assert.deepEqual([plain, asked], [1, []], 'its page is read as Shiori reads any: without your login');
  } finally { globalThis.fetch = real; chrome.tabs.query = query; chrome.scripting.executeScript = executeScript; await store.setConfig({ releaseChecks: false }); await local.set({ siteHealth: {}, relerr: {}, relchk: {}, notices: [] }); await library([['ArenaSolo1', 'arena', 'solo-max', 5]]); }
});

test('a site that redirects to its name with another ending is found there: a Switch notice, not "no chapters found"', async () => {
  const real = globalThis.fetch, raw = readFileSync(new URL('./fixtures/sites/arena-series.html', import.meta.url), 'utf8').replaceAll('arenascan.com', 'arenascan.net');
  let layout = false;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (layout) return page200(url, '<title>Arena</title>');
    if (!u.hostname.endsWith('arenascan.net') && !u.hostname.endsWith('arenascan.com')) throw new TypeError('Failed to fetch');
    const moved = u.hostname.endsWith('.com');
    u.hostname = 'arenascan.net';
    const r = page200(u.href, raw);
    return moved ? Object.defineProperty(r, 'redirected', { value: true }) : r;
  };
  try {
    await library([['ArenaPrid1', 'arena', 'a-portrait-of-pride', 1]]);
    await store.setConfig({ releaseChecks: true, releaseFolder: 1 });
    await local.set({ siteHealth: {}, relerr: {}, notices: [], siteList: { at: Date.now(), sites: {}, latest: null } });
    for (let i = 0; i < 2; i++) { // (one failed run is no move)
      await local.set({ relchk: {} });
      const [e] = (await runReleaseChecks({})).errors;
      assert.deepEqual([e.kind, /arenascan\.com sends Shiori to arenascan\.net/.test(e.error)], ['moved', true], e.error);
    }
    assert.deepEqual((await local.get('notices')).notices.map((n) => [n.kind, n.id, n.to]), [['moved', 'arena', 'arenascan.net']]);
    // a page without chapters on its own domain is no move
    layout = true; await local.set({ relchk: {} });
    assert.equal((await runReleaseChecks({})).errors[0].kind, 'layout');
  } finally { globalThis.fetch = real; await store.setConfig({ releaseChecks: false }); await local.set({ siteHealth: {}, relerr: {}, relchk: {}, notices: [] }); await library([['ArenaSolo1', 'arena', 'solo-max', 5]]); }
});

test('a site that stops Shiori half way: every series there says so, opening the site goes on with the rest, longest not asked first; none is asked twice', async () => {
  const real = globalThis.fetch, { query } = chrome.tabs, { executeScript } = chrome.scripting, asked = [];
  const ids = ['a1', 'b2', 'c3', 'd4'].map((c) => `ComixPart${c}`), errors = async () => Object.keys((await local.get('relerr')).relerr || {}).sort();
  let open = [], answers = 2, meanwhile = null;
  chrome.tabs.query = async () => open;
  chrome.scripting.executeScript = async (o) => {
    if (o.args?.length !== 3) return executeScript(o);
    asked.push(/ab\d/.exec(o.args[0])[0]);
    if (answers-- <= 0) return [{ result: { url: o.args[0], status: 403, ok: false, redirected: false, text: '<title>Just a moment...</title>' } }];
    await meanwhile?.();
    return [{ result: { url: o.args[0], status: 200, ok: true, redirected: false, text: `<h1>x</h1><a href="${new URL(o.args[0]).pathname}/77-chapter-9">Chapter 9</a>` } }];
  };
  globalThis.fetch = async (url) => Object.defineProperty(new Response('<title>Just a moment...</title>', { status: 403 }), 'url', { value: String(url) });
  try {
    await library(ids.map((id, i) => [id, 'comix', `ab${i}-solo-max`, 5]));
    await store.setConfig({ releaseChecks: true, releaseFolder: 1 });
    await local.set({ siteHealth: {}, relerr: {}, relchk: { [ids[0]]: 9, [ids[1]]: 1 } });
    open = [{ id: 10, url: 'https://comix.st/' }];
    await runReleaseChecks({});
    assert.deepEqual(asked, ['ab2', 'ab3', 'ab1'], 'never asked first; then the bot check is back');
    assert.deepEqual(await errors(), [ids[0], ids[1]]);
    assert.equal((await handlers.sites()).find((s) => s.siteId === 'comix').state, 'blocked');
    // another run asks the next one while this one waits for the first
    asked.length = 0; answers = 9;
    meanwhile = async () => { meanwhile = null; const { relchk } = await local.get('relchk'); await local.set({ relchk: { ...relchk, [ids[1]]: Date.now() } }); };
    on.updated.forEach((f) => f(10, { status: 'complete' }, { id: 10, url: 'https://comix.st/' }));
    for (let i = 0; i < 100 && (await errors()).includes(ids[0]); i++) await wait(50);
    await runReleaseChecks({ ids: [] });
    assert.deepEqual(asked, ['ab0']);
    assert.deepEqual(await errors(), [ids[1]]);
    // an api.… host can't be asked through a tab of the site: no advice to open one
    await library([['AsuraSolo1', 'asura', 'solo-max-0a1b2c3d', 5]]);
    open = [{ id: 11, url: 'https://asurascans.com/' }];
    const { errors: [e] } = await runReleaseChecks({ ids: ['AsuraSolo1'], force: true });
    assert.match(e.error, /^api\.asurascans\.com answered with a bot check \(Cloudflare\), which Shiori can't pass$/);
  } finally { globalThis.fetch = real; chrome.tabs.query = query; chrome.scripting.executeScript = executeScript; await store.setConfig({ releaseChecks: false }); await local.set({ siteHealth: {}, relerr: {}, relchk: {} }); await library([['ArenaSolo1', 'arena', 'solo-max', 5]]); }
});

test('a page of Shiori that waits for an answer keeps the background awake until it has it (Firefox stops one that is quiet for 30 s)', async () => {
  const real = globalThis.fetch, { setInterval, clearInterval } = globalThis, on20 = new Set();
  let answer;
  globalThis.setInterval = (f, ms) => { const t = setInterval(f, ms); if (ms <= 20e3) on20.add(t); return t; };
  globalThis.clearInterval = (t) => { on20.delete(t); clearInterval(t); };
  globalThis.fetch = () => new Promise((done) => { answer = () => done(new Response('', { status: 404 })); });
  try {
    const said = new Promise((done) => on.message[0]({ type: 'testConnection', cfg: { davUrl: 'https://cloud.example/dav/', user: 'u' }, token: 't' }, { id: 'shiori', url: chrome.runtime.getURL('src/app/app.html') }, done));
    while (!answer) await wait(5);
    assert.equal(on20.size, 1);
    answer();
    assert.equal((await said).ok, true);
    assert.equal(on20.size, 0);
  } finally { Object.assign(globalThis, { fetch: real, setInterval, clearInterval }); }
});

test('"Not working since" on the Sites page is the first check that failed, not the last; a check that works ends it', async () => {
  const real = globalThis.fetch;
  const check = () => runReleaseChecks({ ids: ['ArenaSolo1'], force: true });
  const state = async () => (await handlers.sites()).find((s) => s.siteId === 'arena');
  try {
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await check();
    const first = (await state()).since;
    await wait(20);
    await check();
    const s = await state();
    assert.equal(s.state, 'gone');
    assert.equal(s.since, first);
    assert.ok(s.fail.at > first, 'the last failure keeps its own time');
    globalThis.fetch = async (url) => Object.defineProperty(new Response('<h1>Solo Max</h1><a href="https://arenascan.com/solo-max-chapter-9/">Chapter 9</a>', { headers: { 'content-type': 'text/html' } }), 'url', { value: String(url) });
    assert.deepEqual((await check()).errors, []);
    assert.equal((await state()).state, 'ok');
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await wait(20);
    await check();
    assert.ok((await state()).since > first, 'a new failure starts anew');
  } finally { globalThis.fetch = real; }
});

/** The library, whole: [id, siteId, slug, chapter read, folder]. */
const library = (list) => store.withLock(async () => {
  const lib = await store.loadLibrary();
  lib.entries.clear(); lib.order.length = 0;
  for (const [id, siteId, slug, chap, folder = 1] of list) { lib.entries.set(id, { id, siteId, slug, name: slug.replaceAll('-', ' '), folder, tags: [], cLang: 'en', img: 'x', progress: { chap, ts: 5 }, ts: 5, createTs: 5 }); lib.order.push(id); }
  await store.saveLibrary(lib);
});
const page200 = (url, body) => Object.defineProperty(new Response(body, { headers: { 'content-type': 'text/html' } }), 'url', { value: String(url) });

test('release checks without a connection (a laptop just woken up) ask nothing, and hold nothing back for 6 hours', async () => {
  const real = globalThis.fetch, online = (v) => Object.defineProperty(globalThis.navigator, 'onLine', { value: v, configurable: true });
  const ids = ['ComixSer01', 'ComixSer02', 'ComixSer03'], asked = [];
  let down = () => true; // which requests get no answer
  globalThis.fetch = async (url) => {
    url = String(url); asked.push(url);
    if (down(url)) throw new TypeError('Failed to fetch');
    const slug = /title\/([^/?]+)/.exec(url)?.[1] || 'home';
    return page200(url, `<title>${slug.replaceAll('-', ' ')}</title><h1>${slug.replaceAll('-', ' ')}</h1>`);
  };
  try {
    await library(ids.map((id, i) => [id, 'comix', `a${i}bc-series-${i}`, 1]));
    await store.setConfig({ releaseChecks: true });
    await local.set({ relchk: {}, siteHealth: {} });
    online(false);
    on.alarm[0]({ name: 'releases' });
    await wait(300);
    assert.deepEqual(asked.filter((u) => u.includes('comix')), [], 'the browser says there is no connection');
    // there is one, but nothing answers yet; it works again by the time Shiori has looked at the site's other domains
    online(true);
    const before = asked.length;
    down = (url) => url.includes('comix.ws') && asked.filter((u) => u.includes('comix.ws')).length <= 3;
    await runReleaseChecks({});
    assert.ok(asked.length > before + 3, 'other domains were looked at');
    assert.deepEqual((await local.get('notices')).notices?.filter((n) => n.kind === 'moved') ?? [], [], 'the site answers again: it has not moved');
    const { relchk } = await local.get('relchk'), lib = await store.loadLibrary();
    const due = (min) => dueEntries(lib, { checked: relchk, now: Date.now() + min * 60e3 }).length;
    assert.deepEqual([due(30), due(61)], [0, 3], 'asked again in an hour');
  } finally { globalThis.fetch = real; online(undefined); await store.setConfig({ releaseChecks: false }); }
});

test('alarms set while the clock ran ahead are set anew: no month without checks and syncs', async () => {
  const { get, create } = chrome.alarms, made = [];
  let away = 30 * 864e5;
  Object.assign(chrome.alarms, { get: async (n) => ({ periodInMinutes: n === 'sync' ? 15 : 30, scheduledTime: Date.now() + away }), create: (n) => made.push(n) });
  try {
    for (const f of on.startup) f();
    await wait(20);
    assert.deepEqual(made.filter((n) => n === 'sync' || n === 'releases').sort(), ['releases', 'sync']);
    made.length = 0; away = 60e3;
    for (const f of on.startup) f();
    await wait(20);
    assert.deepEqual(made.filter((n) => n === 'sync' || n === 'releases'), []);
  } finally { Object.assign(chrome.alarms, { get, create }); }
});

test('checks switched off in the middle of a run stop there; a pile of notices does not push out the one that says sync stopped', async () => {
  const real = globalThis.fetch;
  let n = 0;
  try {
    await library([['GenericSr1', 'one.example', '/manga/moon', 5], ['GenericSr2', 'two.example', '/manga/moon', 5]]);
    await store.setConfig({ releaseChecks: true, releaseFolder: 1 }); await local.set({ relchk: {}, notices: [] });
    globalThis.fetch = async (url) => { n++; await store.setConfig({ releaseChecks: false }); return page200(url, chapters('moon')); };
    await runReleaseChecks({});
    assert.equal(n, 1);
    await globalThis.shiori.addNotices([{ kind: 'sync', since: 1, error: 'x' }]);
    await globalThis.shiori.addNotices(Array.from({ length: 25 }, (_, i) => ({ kind: 'restored', id: `Restored${i}`, name: 'x' })));
    const { notices: list } = await local.get('notices');
    assert.deepEqual([list.length, list.filter((x) => x.kind === 'sync').length], [20, 1]);
  } finally { globalThis.fetch = real; await store.setConfig({ releaseChecks: false }); await local.set({ notices: [], relchk: {}, relerr: {}, siteHealth: {} }); }
});

test('"check failed" goes once the series leaves the folder release checks look at', async () => {
  await library([['ArenaSolo1', 'arena', 'solo-max', 5, 4]]); // Completed
  await local.set({ relerr: { ArenaSolo1: { at: 5, error: 'HTTP 404' } } });
  await runReleaseChecks({ force: true });
  assert.deepEqual((await local.get('relerr')).relerr, {});
});

const notices = (kind) => handlers.notices().then((l) => l.filter((n) => n.kind === kind));
const dismiss = async (kind) => { for (const n of await notices(kind)) await handlers.notice({ nid: n.nid, act: 'dismiss' }); };
const chapters = (slug, ...n) => `<h1>${slug}</h1>${n.map((c) => `<a href="https://arenascan.com/${slug}-chapter-${c}/">Chapter ${c}</a>`).join('')}`;

test('a site whose checks have failed for days is told once, until a check works again; not after a weekend off, nor without a connection', async () => {
  const real = globalThis.fetch, day = 86400e3;
  let answer = (url) => { throw new TypeError(`Failed to fetch ${url}`); };
  globalThis.fetch = async (url) => answer(String(url));
  // every check so far, `d` days further back
  const later = async (d) => { const { siteHealth } = await local.get('siteHealth'); for (const h of Object.values(siteHealth)) for (const o of [h, h.fail || {}]) for (const k of ['ok', 'at', 'since', 'looked']) if (o[k]) o[k] -= d * day; await local.set({ siteHealth, relchk: {} }); };
  const run = async () => { await local.set({ relchk: {} }); await runReleaseChecks({}); return (await notices('quiet')).map((n) => [n.id, n.name, n.why, n.series]); };
  try {
    await library([['ArenaSolo1', 'arena', 'solo-max', 5], ['GenericSr1', 'gone.example', '/manga/moon', 5]]);
    await store.setConfig({ releaseChecks: true, releaseFolder: 1 });
    await local.set({ siteHealth: {}, notices: [] });
    assert.deepEqual(await run(), []);
    await later(4);
    assert.deepEqual(await run(), [], 'one check before four days off and one after');
    await later(1);
    assert.deepEqual(await run(), [], 'nothing answers at all: this computer has no connection');
    answer = (url) => (url.includes('arenascan') ? page200(url, '<h1>Solo Max</h1>we changed our pages') : url.includes('gone.example') ? page200(url, chapters('moon')) : page200(url, ''));
    const got = await run();
    assert.deepEqual(got.sort(), [['arena', 'Arena Scans', 'layout', 1], ['gone.example', 'gone.example', 'layout', 1]]);
    await dismiss('quiet');
    await later(5);
    assert.deepEqual(await run(), [], 'told once');
    answer = (url) => (url.includes('arenascan') ? page200(url, chapters('solo-max', 5, 6)) : page200(url, ''));
    await run();
    answer = (url) => page200(url, '');
    for (const d of [0, 2, 2]) { await later(d); await run(); }
    assert.deepEqual((await run()).map((n) => n[0]), ['arena'], 'it worked in between: a new failure is told again');
    await library([['GenericSr1', 'gone.example', '/manga/moon', 5]]); // its series moved to another site
    assert.deepEqual(await run(), []);
    // one series the site took down is not the site, while another there works (Hiatus, asked weekly)
    await library([['TakenDown1', 'arena', 'taken-down', 5], ['OnBreak001', 'arena', 'on-break', 50, 2]]);
    await local.set({ siteHealth: { arena: { fail: { at: Date.now() - 1000, since: Date.now() - 4 * day, runs: 9, kind: 'missing', error: '404' } } }, notices: [], relerr: {} });
    globalThis.fetch = async () => new Response('', { status: 404 });
    const checkDue = async (id) => { await local.set({ relchk: { OnBreak001: Date.now(), TakenDown1: Date.now(), [id]: 0 } }); await runReleaseChecks({}); return (await notices('quiet')).length; };
    assert.equal(await checkDue('TakenDown1'), 0);
    assert.equal(await checkDue('OnBreak001'), 1, 'now none works');
    // the last failure was long ago and nothing there was asked since: a new one, not "for 40 days"
    await local.set({ siteHealth: { arena: { fail: { at: Date.now() - 40 * day, since: Date.now() - 50 * day, runs: 9, kind: 'missing', error: '404' } } }, notices: [] });
    assert.equal(await checkDue('TakenDown1'), 0);
  } finally { globalThis.fetch = real; await store.setConfig({ releaseChecks: false }); await local.set({ siteHealth: {}, notices: [] }); }
});

test('automatic sync that has failed for a day is told once, until it works; a refused password too, though Shiori stopped trying', async () => {
  const { remindSync, runSync } = globalThis.shiori, real = globalThis.fetch;
  const back = async (ms) => store.setSyncState({ failSince: (await store.getSyncState()).failSince - ms });
  const told = async () => { await remindSync(); return (await notices('sync')).length; };
  try {
    await store.setConfig({ autoSync: true, davUrl: 'https://cloud.example/dav/', user: 'u' }); await store.setToken('t', 'https://cloud.example/dav/');
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await runSync('alarm'); await back(30 * 3600e3); await runSync('alarm');
    assert.equal(await told(), 0, 'twice, with the computer off in between');
    await runSync('alarm'); await runSync('alarm');
    await store.setConfig({ autoSync: false });
    assert.equal(await told(), 0, 'automatic sync is off');
    await store.setConfig({ autoSync: true });
    for (const f of on.alarm) f({ name: 'releases' }); // (the timer that asks, not this test)
    for (let i = 0; i < 100 && !(await notices('sync')).length; i++) await wait(20);
    assert.equal((await notices('sync')).length, 1);
    assert.match((await notices('sync'))[0].error, /can’t be reached/);
    await dismiss('sync');
    assert.equal(await told(), 0, 'told once');
    const dav = (await import('./fakedav.mjs')).fakeDav();
    await store.setConfig({ davUrl: dav.root, user: dav.user }); await store.setToken(dav.token, dav.root);
    globalThis.fetch = dav.fetch;
    assert.equal((await runSync('alarm')).ok, true);
    globalThis.fetch = async () => new Response('', { status: 401 });
    await store.setSyncState({ readAt: 0 });
    await runSync('alarm'); await runSync('alarm');
    assert.equal(await told(), 0, 'not at once');
    await back(25 * 3600e3);
    assert.equal(await told(), 1);
    globalThis.fetch = dav.fetch;
    assert.equal((await runSync('manual')).ok, true);
    assert.equal((await notices('sync')).length, 0, 'gone as soon as it works');
    // refused under 0.8, which did not note since when: the day counts from the first try after the update
    await store.setSyncState({ authPaused: true, failSince: 0, fails: 0 });
    await runSync('alarm');
    assert.equal(await told(), 0);
    await back(25 * 3600e3);
    assert.equal(await told(), 1);
    // the right password saved while a sync still asks with the old one: that late refusal does not pause the new one
    let refuse; globalThis.fetch = () => new Promise((r) => { refuse = () => r(new Response('', { status: 401 })); });
    await store.setSyncState({ readAt: 0, dirsOk: false });
    const late = runSync('manual');
    while (!refuse) await wait(10);
    await handlers.saveSettings({ cfg: { davUrl: dav.root, user: dav.user }, token: dav.token + 'new' });
    refuse();
    assert.equal((await late).ok, false);
    assert.deepEqual([await notices('sync'), (await store.getSyncState()).failSince], [[], 0], 'Save starts anew');
    assert.deepEqual([(await store.getSyncState()).authPaused, (await store.getSyncState()).running], [false, false]);
  } finally { globalThis.fetch = real; await store.setConfig({ autoSync: false, davUrl: '', user: '' }); await store.setToken(''); await local.set({ notices: [] }); }
});

test('Hiatus is checked once a week: a series you had read to the end that goes on is told, with a way back to Reading', async () => {
  const real = globalThis.fetch, asked = [], hour = 3600e3;
  const now = { 'on-break': [50], 'paused-one': [50, 51], 'read-now': [9], 'brand-new': [30] };
  let up = true;
  globalThis.fetch = async (url) => { const slug = /arenascan\.com\/manga\/([^/]+)/.exec(String(url))?.[1]; if (slug) asked.push(slug); if (!up) throw new TypeError('Failed to fetch'); return page200(url, chapters(slug, ...(now[slug] || []))); };
  const run = async (opts = {}) => { asked.length = 0; await runReleaseChecks(opts); return [...asked].sort(); };
  const back = async (ms) => { const { relchk } = await local.get('relchk'); for (const k of Object.keys(relchk)) relchk[k] -= ms; await local.set({ relchk }); };
  try {
    await store.setConfig({ releaseChecks: true, releaseFolder: 1 });
    await library([['OnBreak001', 'arena', 'on-break', 50, 2], ['PausedOne1', 'arena', 'paused-one', 10, 2], ['ReadNow001', 'arena', 'read-now', 9, 1], ['Dropped001', 'arena', 'dropped-one', 3, 5]]);
    await local.set({ relchk: {}, relerr: {}, siteHealth: {}, notices: [] });
    assert.deepEqual(await run(), ['on-break', 'paused-one', 'read-now']);
    await back(7 * hour);
    assert.deepEqual(await run(), ['read-now'], 'the others wait a week');
    assert.deepEqual(await run({ force: true }), ['read-now'], 'Check releases is for the release-check folder');
    await back(6 * 24 * hour - 7 * hour);
    assert.deepEqual(await run(), ['read-now'], 'not after six days');
    await back(2 * 24 * hour);
    assert.deepEqual(await run({ force: true }), ['read-now'], 'due, but not asked by Check releases');
    now['on-break'].push(51); now['paused-one'].push(52);
    // Check releases pressed while the timer's run goes on: a run of its own, for its folder
    await local.set({ relchk: { OnBreak001: 0, PausedOne1: Date.now(), ReadNow001: Date.now() } }); asked.length = 0;
    const [timer, pressed] = await Promise.all([runReleaseChecks({}), runReleaseChecks({ force: true })]);
    assert.deepEqual([asked, timer.checked, pressed.checked], [['on-break', 'read-now'], 1, 1]);
    now['on-break'].pop();
    assert.equal((await notices('hiatus')).length, 1); await dismiss('hiatus');
    await store.withLock(async () => { const l = await store.loadLibrary(); l.entries.set('OnBreak001', { ...l.entries.get('OnBreak001'), latest: { chap: 50, ts: 1 } }); await store.saveLibrary(l); });
    now['on-break'].push(51);
    await back(7 * 24 * hour);
    up = false; await run(); up = true;
    assert.ok((await handlers.library()).relerr.OnBreak001, 'and says so meanwhile');
    await back(61 * 60e3);
    assert.deepEqual(await run(), ['on-break', 'paused-one', 'read-now'], 'no answer: again in an hour, not in a week');
    const [n, ...more] = await notices('hiatus');
    assert.deepEqual([more, n.folder, n.to, n.series], [[], 'Hiatus', 'Reading', [{ name: 'on break', chap: 51, from: 50 }]], 'not the one you paused half-way');
    assert.equal(await progress('OnBreak001'), 50);
    await handlers.notice({ nid: n.nid, act: 'fix' });
    const lib = await store.loadLibrary();
    assert.deepEqual(['OnBreak001', 'PausedOne1'].map((id) => lib.entries.get(id).folder), [1, 2]);
    assert.deepEqual(await notices('hiatus'), []);
    // pinned straight into Hiatus: its first check is no news
    await library([['BrandNew01', 'arena', 'brand-new', 5, 2]]);
    await runReleaseChecks({ ids: ['BrandNew01'], force: true });
    assert.deepEqual([(await store.getEntry('BrandNew01')).latest.chap, await notices('hiatus')], [30, []]);
  } finally { globalThis.fetch = real; await store.setConfig({ releaseChecks: false }); await local.set({ siteHealth: {}, notices: [], relchk: {}, relerr: {} }); }
});

test('a chapter whose page did not load is not read: the browser\'s error page counts nothing, a 404 or 503 asks, a reload that works counts', async () => {
  await library([['ArenaSolo1', 'arena', 'solo-max', 5]]);
  const at = async () => { const e = await store.getEntry('ArenaSolo1'); return [e.progress.chap, e.latest?.chap]; };
  const held = async (tabId) => (await session.get(`held:${tabId}`))[`held:${tabId}`];
  const load = async (tabId, answer) => { shown.set(tabId, answer); tabs.set(tabId, { id: tabId, url: arena(6), status: 'complete', active: true }); for (const f of on.updated) f(tabId, { status: 'complete' }, tabs.get(tabId)); await wait(5600); };
  await Promise.all([load(11, 'error page'), load(12, 404), load(13, 503)]);
  assert.deepEqual(await at(), [5, undefined]);
  assert.deepEqual([await held(11), (await held(12)).chap, (await held(13)).chap], [undefined, 6, 6], 'asks where the site answered something');
  assert.deepEqual(await box(13, { type: 'declineRead' }), { ok: true });
  await load(13, 503);
  assert.equal((await held(13)).declined, true, 'your No stays');
  await load(11, 200); // the same address, loaded again
  assert.deepEqual(await at(), [6, 6]);
});

test('a chapter still locked (paid early access) is not offered as Next, asks before it counts, and is new once it is free', async () => {
  const free = (n) => ({ number: n, slug: `chapter-${n}`, id: n, isLocked: false }), real = globalThis.fetch;
  let chapters = [free(17), free(18), { ...free(19), isLocked: true }];
  globalThis.fetch = async (url) => page200(url, JSON.stringify(String(url).includes('/api/chapters') ? { post: { chapters } } : { post: { id: 7 } }));
  const at = async () => { const e = await store.getEntry('VortexSer1'); return [e.progress.chap, e.latest?.chap]; };
  const vortex = (n) => `https://vortexscans.org/series/space-marine/chapter-${n}`;
  try {
    await library([['VortexSer1', 'vortex', 'space-marine', 17]]);
    await runReleaseChecks({ ids: ['VortexSer1'], force: true });
    tabs.set(21, { id: 21, url: vortex(18), status: 'complete', active: true });
    await trackTab(21, vortex(18));
    assert.deepEqual(await at(), [18, 18]);
    const lib = await store.loadLibrary(), info = { state: 'pinned', read: 18, here: 18, latest: 18 };
    const links = { links: [vortex(17), vortex(19)], next: vortex(19), href: vortex(18) };
    await globalThis.shiori.findNext(21, vortex(18), lib, info, links);
    assert.equal(info.nextUrl, null, 'no way to the paywall');
    tabs.set(22, { id: 22, url: vortex(19), status: 'complete', active: true });
    await trackTab(22, vortex(19));
    assert.deepEqual(await at(), [18, 18], 'its paywall is not read');
    chapters = [free(17), free(18), free(19)];
    await runReleaseChecks({ ids: ['VortexSer1'], force: true });
    assert.deepEqual(await at(), [18, 19], 'free: new');
    await trackTab(22, vortex(19));
    assert.deepEqual(await at(), [19, 19]);
  } finally { globalThis.fetch = real; }
});

test('a chapter page whose title comes late (a slow site, a bot check first) counts once it says which chapter it is', async () => {
  await library([['WeebCent01', 'weebcentral', series, 6]]);
  await globalThis.shiori.store.withLock(async () => {});
  const url = `https://weebcentral.com/chapters/01J76XZ1Q2ABCDEFGHJKMNPQR9`;
  tabs.set(31, { id: 31, url, status: 'complete', active: true });
  for (const f of on.updated) f(31, { status: 'complete' }, tabs.get(31));
  await wait(5600);
  titles.set(31, 'Chapter 7 | Weeb Central');
  await wait(5400);
  assert.equal(await progress('WeebCent01'), 7);
});

test('a hyphen inside a title is no site suffix ("The Well-Read Princess")', () => {
  for (const t of ['The Well-Read Princess', 'My Web-Comic Hero', 'Semi-Manga Artist', 'Pre-Scan']) assert.equal(cleanName(t), t);
  assert.deepEqual(['Berserk - Read Manga Online', 'Berserk -Read Online', 'Berserk| Manga', 'Berserk – Scans', 'Read Berserk Manga Online'].map((t) => cleanName(t)), Array(5).fill('Berserk'));
});

test('the first chapter of a series you had not started has an Undo: back to not read', async () => {
  await store.withLock(async () => {
    const lib = await store.loadLibrary();
    lib.entries.set('NotBegun01', { id: 'NotBegun01', siteId: 'arena', slug: 'not-begun', name: 'N', folder: 1, tags: [], cLang: 'en', ts: 5, createTs: 5 }); lib.order.push('NotBegun01');
    await store.saveLibrary(lib);
  });
  const url = 'https://arenascan.com/not-begun-chapter-1/';
  tabs.set(61, { id: 61, url, status: 'complete' });
  await trackTab(61, url);
  assert.equal(await progress('NotBegun01'), 1);
  assert.deepEqual(await box(61, { type: 'undoRead' }), { ok: true });
  assert.equal(await progress('NotBegun01'), 0);
});

test('settings: a page that has not seen your sync server does not take it away; "Save ch N" of a notice works after a restart on a site of ids', async () => {
  await handlers.saveSettings({ cfg: { davUrl: 'https://cloud.example/remote.php/webdav/', user: 'me' }, token: 'tok' });
  await handlers.saveSettings({ cfg: { releaseChecks: false } });
  const cfg = await store.getConfig();
  assert.deepEqual([cfg.davUrl, cfg.user, await store.getToken()], ['https://cloud.example/remote.php/webdav/', 'me', 'tok']);
  await handlers.saveSettings({ cfg: { davUrl: '' }, token: null });
  assert.equal(await store.getToken(), '');

  await store.withLock(async () => {
    const lib = await store.loadLibrary();
    for (const [id, slug] of [['DotSeries1', '/manga/26226'], ['DotSeries2', '/series/solo']]) { lib.entries.set(id, { id, siteId: 'ids.example', slug, url: `https://ids.example${slug}`, name: id, folder: 1, tags: [], progress: { chap: 1, ts: 5 }, ts: 5, createTs: 5 }); lib.order.push(id); }
    await store.saveLibrary(lib);
  });
  const save = async (id, path) => { await local.set({ notices: [{ nid: 'n1', kind: 'skipped', id, chap: 5, from: 1, url: `https://ids.example${path}`, at: Date.now() }] }); return handlers.notice({ nid: 'n1', act: 'fix' }); };
  await save('DotSeries1', '/chapter/363826?source=user'); assert.equal(await progress('DotSeries1'), 5);
  await save('DotSeries2', '/series/solo/98121'); assert.equal(await progress('DotSeries2'), 5);
  await assert.rejects(save('DotSeries1', '/series/solo/98122'), /not at that address/); // another series' now
});
