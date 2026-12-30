// What stands between a slip and your library or password: Replace from a file, the daily copy, the server the password goes to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, MemoryArea } from '../src/lib/store.js';
import { WebDav } from '../src/lib/webdav.js';
import { syncOnce } from '../src/lib/sync.js';
import { exportBackup, setProgress } from '../src/lib/library.js';
import { fakeDav } from './fakedav.mjs';

const event = { addListener() {} }, local = new MemoryArea(), session = new MemoryArea();
globalThis.chrome = {
  runtime: { id: 'shiori', getURL: (p) => `chrome-extension://shiori/${p}`, getManifest: () => ({ version: '0.0.0' }), sendMessage: async () => {}, onMessage: event, onInstalled: event, onStartup: event },
  storage: { local, session, onChanged: event }, alarms: { get: async () => null, create() {}, clear: async () => true, onAlarm: event },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  tabs: { get: async () => { throw new Error('no such tab'); }, query: async () => [], onUpdated: event, onActivated: event, onRemoved: event }, scripting: { executeScript: async () => [] },
};
await new Store(local).setConfig({ autoSync: false, releaseChecks: false });
await import('../src/background.js');
const { store, handlers, runSync } = globalThis.shiori;

const add = (st, ...ids) => st.withLock(async () => {
  const lib = await st.loadLibrary();
  for (const id of ids) { lib.entries.set(id, { id, siteId: 'arena', slug: id.toLowerCase(), name: id, folder: 1, tags: [], cLang: 'en', progress: { chap: 5, ts: 5 }, ts: 5, createTs: 5 }); lib.order.push(id); }
  await st.saveLibrary(lib);
});
const read = (st, id, chap, now) => st.withLock(async () => { const lib = await st.loadLibrary(); setProgress(lib, id, chap, { now }); await st.saveLibrary(lib); });
const has = async () => [...(await store.loadLibrary()).entries.keys()].sort();
const other = (dav) => { const st = new Store(new MemoryArea()); return [st, (now) => syncOnce({ store: st, dav: new WebDav({ url: dav.root, user: dav.user, token: dav.token, fetch: dav.fetch }), now })]; };
let file; // a backup with Series00AA alone

test('Replace: a series that came after the dry run is not deleted unseen, the summary is asked for again', async () => {
  await add(store, 'Series00AA');
  file = exportBackup(await store.loadLibrary(), () => undefined);
  const { summary } = await handlers.importFile({ text: file, mode: 'replace', source: 'shiori', apply: false });
  assert.deepEqual(summary.removed, []);
  await add(store, 'Series00BB'); // a sync, or a pin in another tab
  await assert.rejects(handlers.importFile({ text: file, mode: 'replace', source: 'shiori', apply: true, planId: summary.planId }), /PLAN_CHANGED/);
  assert.deepEqual(await has(), ['Series00AA', 'Series00BB']);
});

test('Replace: series only the other computer has are in the dry run, and the server keeps the library from before', async () => {
  const dav = fakeDav(), real = globalThis.fetch, [B, syncB] = other(dav);
  globalThis.fetch = (u, i) => dav.fetch(String(u), i);
  try {
    await store.setConfig({ davUrl: dav.root, user: dav.user }); await store.setToken(dav.token, dav.root);
    await runSync('manual'); await syncB(); await add(B, 'Series00CC'); await syncB(); // this computer hasn't heard of it
    const { summary } = await handlers.importFile({ text: file, mode: 'replace', source: 'shiori', apply: false });
    assert.deepEqual(summary.removed.map((x) => x.name).sort(), ['Series00BB', 'Series00CC']);
    await handlers.importFile({ text: file, mode: 'replace', source: 'shiori', apply: true, planId: summary.planId });
    assert.equal((await runSync('manual')).ok, true);
    const kept = (await handlers.cloudBackups()).find((b) => b.at);
    assert.ok(kept, 'a copy from before the import');
    assert.deepEqual(JSON.parse(await handlers.cloudBackup(kept)).entries.map((e) => e.id).sort(), ['Series00AA', 'Series00BB', 'Series00CC']);
  } finally { globalThis.fetch = real; }
});

test('the app password is never sent to another server than the one it was saved for: Save and Test ask for its own', async () => {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async (u) => { asked.push(new URL(u).host); return new Response('', { status: 404 }); };
  try {
    await store.setConfig({ davUrl: 'https://cloud.example/dav/', user: 'u' }); await store.setToken('t', 'https://cloud.example/dav/');
    const cfg = { davUrl: 'https://else.example/', user: 'u' };
    assert.equal((await handlers.testConnection({ cfg })).ok, false);
    await assert.rejects(handlers.saveSettings({ cfg }), /only ever sent to the server it was saved for/);
    assert.deepEqual(asked, []);
    assert.deepEqual([(await store.getConfig()).davUrl, await store.getTokenFor('https://else.example/dav/')], ['https://cloud.example/dav/', '']);
  } finally { globalThis.fetch = real; }
});

test('the copy of a day is the library before its first change: the other computer\'s first change later that day keeps it', async () => {
  let clock = Date.UTC(2026, 5, 1, 12); const dav = fakeDav({ clock: () => clock }), now = () => clock, [A, syncA] = other(dav), [B, syncB] = other(dav);
  await add(A, 'Series00AA'); await syncA(now); await syncB(now);
  clock += 86400e3;
  await read(A, 'Series00AA', 6, clock); await syncA(now);
  const name = `Shiori/backups/library-${new Date(clock).toISOString().slice(0, 10)}.json`, copy = () => JSON.parse(new TextDecoder().decode(dav.files.get(name).body)).entries[0].progress.chap;
  assert.equal(copy(), 5);
  clock += 1000;
  await read(B, 'Series00AA', 7, clock); await syncB(now);
  assert.equal(copy(), 5);
});

test('one cover the server can\'t give: the library is synced, so no "Sync does not work"; what the sync brought is told before the covers', async () => {
  const dav = fakeDav(), real = globalThis.fetch, [B, syncB] = other(dav), kinds = async () => ((await local.get('notices')).notices || []).map((n) => n.kind), during = [];
  const img = 'local:3:5289df737df57326fcdd22597afb1fac.webp';
  const hiatus = (st, latest, more) => st.withLock(async () => { const lib = await st.loadLibrary(), e = lib.entries.get('Series00AA'); lib.entries.set(e.id, { ...e, folder: 2, latest: { chap: latest, ts: Date.now() }, ts: Date.now(), ...more }); await st.saveLibrary(lib); });
  try {
    globalThis.fetch = (u, i) => dav.fetch(String(u), i);
    await store.setConfig({ davUrl: dav.root, user: dav.user }); await store.setToken(dav.token, dav.root);
    await store.setSyncState({ dirsOk: false, etag: null });
    await hiatus(store, 5); await runSync('manual'); await syncB();
    await B.putCovers(new Map([[img, Buffer.from([1, 2, 3]).toString('base64')]])); await hiatus(B, 6, { img }); await syncB();
    await store.setSyncState({ failSince: Date.now() - 2 * 86400e3, fails: 9, failTold: true, readAt: 0 }); await local.set({ notices: [{ nid: 'x', kind: 'sync', at: 1 }] });
    globalThis.fetch = async (u, i) => { if (i.method !== 'GET' || !/covers\/./.test(u)) return dav.fetch(String(u), i); await new Promise((r) => setTimeout(r, 30)); during.push(...await kinds()); return new Response('', { status: 500 }); };
    assert.match((await runSync('manual')).error, /500/);
    assert.ok(during.includes('hiatus'), during.join());
    assert.deepEqual(await kinds(), ['hiatus']);
    assert.deepEqual([(await store.getSyncState()).fails, (await store.getEntry('Series00AA')).latest.chap], [0, 6]);
  } finally { globalThis.fetch = real; await local.set({ notices: [] }); }
});

test('another server saved while a sync runs: that sync\'s success is not the new server\'s', async () => {
  const dav = fakeDav(), next = fakeDav({ root: 'https://new.test/dav/' }), real = globalThis.fetch;
  try {
    await store.setConfig({ davUrl: dav.root, user: dav.user }); await store.setToken(dav.token, dav.root); await store.setSyncState({ dirsOk: false, etag: null });
    globalThis.fetch = async (u, i) => { if (i.method === 'PUT') { await store.setConfig({ davUrl: next.root }); await store.setToken(next.token, next.root); } return (String(u).startsWith(next.root) ? next : dav).fetch(String(u), i); };
    assert.match((await runSync('manual')).error, /settings changed/);
    assert.equal((await runSync('manual')).ok, true);
    assert.ok(next.files.has('Shiori/library.json'));
  } finally { globalThis.fetch = real; }
});
