// The background worker itself, in Node with a made-up browser: orders of events a real browser gives too rarely to test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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

const local = area((k) => (k === 'chapterIds' ? 60 : 0)), session = area(() => 20);
globalThis.chrome = {
  runtime: { id: 'shiori', getURL: (p) => `chrome-extension://shiori/${p}`, getManifest: () => ({ version: '0.0.0' }), sendMessage: async () => {}, onMessage: event('message'), onInstalled: event('installed'), onStartup: event('startup') },
  storage: { local, session, onChanged: event('changed') },
  alarms: { get: async () => null, create() {}, clear: async () => true, onAlarm: event('alarm') },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  tabs: { get: async (id) => { if (!tabs.has(id)) throw new Error('no such tab'); return tabs.get(id); }, query: async () => [], onUpdated: event('updated'), onActivated: event('activated'), onRemoved: event('removed') },
  scripting: { executeScript: async () => [] },
};
{
  const store = new Store(local);
  await store.setConfig({ autoSync: false, releaseChecks: false });
  await store.withLock(async () => {
    const lib = await store.loadLibrary();
    for (const [id, siteId, slug, chap] of [['WeebCent01', 'weebcentral', series, 4], ['ArenaSolo1', 'arena', 'solo-max', 5], ['ArenaOther', 'arena', 'other-one', 7]]) {
      lib.entries.set(id, { id, siteId, slug, name: id, folder: 1, tags: [], cLang: 'en', progress: { chap, ts: 5 }, ts: 5, createTs: 5 });
      lib.order.push(id);
    }
    await store.saveLibrary(lib);
  });
  await local.set({ chapterIds: [[`weebcentral|${chapter}`, { slug: series, chap: 5 }]] });
}
await import('../src/background.js');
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

test('several tabs loading at the same moment: the chapters and the skipped number each one saw are all remembered', async () => {
  const { rememberListed, rememberGap } = globalThis.shiori, names = ['a', 'b', 'c'];
  await Promise.all([...names, 'a'].map((n) => rememberListed(`arena|${n}`, [{ chap: 1, url: `https://arenascan.com/${n}-chapter-1/` }], []))); // (a: in two tabs)
  await Promise.all(names.map((n) => rememberGap(`https://arenascan.com/${n}-chapter-63/`, 63, 65)));
  const { listed, gaps } = await session.get(['listed', 'gaps']);
  assert.deepEqual(listed.map(([, l]) => l.length), [1, 1, 1], 'a chapter seen in two tabs is kept once');
  assert.deepEqual([listed.map(([k]) => k).sort(), gaps.map(([k]) => k).sort()], [names.map((n) => `arena|${n}`), names.map((n) => `arena|${n}`)]);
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

test('"check failed" goes once the series leaves the folder release checks look at', async () => {
  await library([['ArenaSolo1', 'arena', 'solo-max', 5, 4]]); // Completed
  await local.set({ relerr: { ArenaSolo1: { at: 5, error: 'HTTP 404' } } });
  await runReleaseChecks({ force: true });
  assert.deepEqual((await local.get('relerr')).relerr, {});
});
