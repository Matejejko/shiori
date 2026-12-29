// Two simulated devices syncing through WebDAV. Runs against the in-process fake always,
// and against a real OpenCloud when SHIORI_DAV_URL / SHIORI_DAV_USER / SHIORI_DAV_TOKEN are
// set (or test/opencloud/env exists — created by test/opencloud/start.sh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, MemoryArea } from '../src/lib/store.js';
import { WebDav } from '../src/lib/webdav.js';
import { listBackups, readBackup, syncOnce, fromDoc, LIB_VERSION } from '../src/lib/sync.js';
import { planImport, editEntry, setProgress, deleteEntry, emptyLibrary, addEntry, trashEntry, restoreEntry, purgeTrash } from '../src/lib/library.js';
import { libraryFingerprint, mergeSeen } from '../src/lib/merge.js';
import { fakeDav } from './fakedav.mjs';
import { exportFixtures, davEnv, storeContent, mangapinContent } from './helpers.mjs';


/** Wrap a WebDav so a callback runs right before the next PUT of library.json. */
function withHook(dav) {
  let hook = null;
  const orig = dav.put.bind(dav);
  dav.put = async (path, body, opts) => {
    if (hook && path.endsWith('/library.json')) { const h = hook; hook = null; await h(); }
    return orig(path, body, opts);
  };
  dav.beforeNextDocPut = (fn) => { hook = fn; };
  return dav;
}


function scenarios(label, makeDav) {
  const fixture = exportFixtures()[0];
  const dir = `ShioriTest-${process.pid}-${Date.now().toString(36)}`;

  test(`[${label}] the folder deleted on the server: the next sync puts everything back, covers too`, async (t) => {
    const dav = makeDav(), A = new Store(new MemoryArea()), gone = `${dir}-gone`;
    t.after(async () => { await dav.delete(gone).catch(() => {}); });
    const plan = planImport(await A.loadLibrary(), new Set(), fixture.text, 'replace');
    await A.saveLibrary(plan.lib); await A.putCovers(plan.covers);
    await syncOnce({ store: A, dav, dir: gone });
    await dav.delete(gone);
    const r = await syncOnce({ store: A, dav, dir: gone });
    assert.deepEqual([r.pushed, r.coversUp], [true, plan.covers.size]);
    assert.equal(libraryFingerprint(fromDoc((await dav.getText(`${gone}/library.json`)).text)), libraryFingerprint(await A.loadLibrary()));
  });

  test(`[${label}] two devices: import, push, pull, interleaved edits with 412, convergence`, async (t) => {
    const davA = withHook(makeDav()), davB = withHook(makeDav());
    const A = new Store(new MemoryArea()), B = new Store(new MemoryArea());
    const logs = [];
    const log = (s) => logs.push(s);
    t.after(async () => { await davA.delete(dir).catch(() => {}); });

    // laptop imports the MangaPin export and pushes (first write: If-None-Match:* + read-back)
    const plan = planImport(await A.loadLibrary(), new Set(), fixture.text, 'replace');
    await A.saveLibrary(plan.lib);
    await A.putCovers(plan.covers);
    const s1 = await syncOnce({ store: A, dav: davA, dir, log });
    assert.equal(s1.pushed, true);
    assert.equal(s1.coversUp, plan.covers.size);

    // desktop starts empty and pulls everything, covers included: every entry byte for byte
    let coverWrites = 0;
    const putCovers = B.putCovers.bind(B);
    B.putCovers = (c) => { coverWrites++; return putCovers(c); };
    const s2 = await syncOnce({ store: B, dav: davB, dir, log });
    assert.equal(s2.pushed, false);
    assert.equal(s2.coversDown, plan.covers.size);
    assert.ok(coverWrites <= Math.ceil(plan.covers.size / 50) + 1, `${coverWrites} writes for ${plan.covers.size} covers: each rewrites the list of all covers`);
    B.putCovers = putCovers;
    assert.equal(await storeContent(B), mangapinContent(fixture.text));

    // nothing to do on either side now
    const idle = await syncOnce({ store: A, dav: davA, dir, log });
    assert.equal(idle.pushed, false);

    // interleaved edits on the same entry + a delete
    const libA = await A.loadLibrary();
    const [x, y] = libA.order;
    editEntry(libA, x, { tags: ['Tower Climbing', 'Murim'], folder: 2 });
    await A.saveLibrary(libA);

    const libB = await B.loadLibrary();
    const chap = (libB.entries.get(x).progress?.chap ?? 0) + 3;
    setProgress(libB, x, chap, { now: Date.now() + 5 });
    deleteEntry(libB, y, Date.now() + 6);
    await B.saveLibrary(libB);

    // A has already read the doc; B pushes in between -> A's PUT must get 412 and retry
    davA.beforeNextDocPut(async () => { const r = await syncOnce({ store: B, dav: davB, dir, log }); assert.equal(r.pushed, true); });
    const s3 = await syncOnce({ store: A, dav: davA, dir, log });
    assert.ok(s3.conflicts >= 1, 'expected a 412 conflict');
    assert.equal(s3.pushed, true);
    assert.ok(logs.some((l) => /412|409/.test(l)));

    await syncOnce({ store: B, dav: davB, dir, log });
    const fa = await A.loadLibrary(), fb = await B.loadLibrary();
    assert.equal(libraryFingerprint(fa), libraryFingerprint(fb));
    assert.deepEqual(fa.order, fb.order);
    for (const lib of [fa, fb]) {
      assert.deepEqual(lib.entries.get(x).tags, ['Tower Climbing', 'Murim']);
      assert.equal(lib.entries.get(x).folder, 2);
      assert.equal(lib.entries.get(x).progress.chap, chap);
      assert.equal(lib.entries.has(y), false);
      assert.ok(lib.tombs.has(y));
    }
    assert.equal(await storeContent(A), await storeContent(B));

    // the server copy is a Shiori doc with the same content
    const remote = fromDoc((await davA.getText(`${dir}/library.json`)).text);
    assert.equal(libraryFingerprint(remote), libraryFingerprint(fa));
  });

  test(`[${label}] simultaneous first write (server ignores If-None-Match) does not lose data`, async (t) => {
    const d2 = dir + '-race';
    const davA = withHook(makeDav()), davB = withHook(makeDav());
    t.after(async () => { await davA.delete(d2).catch(() => {}); });
    const A = new Store(new MemoryArea()), B = new Store(new MemoryArea());
    const all = planImport(await A.loadLibrary(), new Set(), fixture.text, 'replace');
    // split the library: A has the first half, B the second
    const ids = all.lib.order;
    for (const [store, part] of [[A, ids.slice(0, 50)], [B, ids.slice(50)]]) {
      const lib = { ...all.lib, order: part, entries: new Map(part.map((id) => [id, all.lib.entries.get(id)])), meta: new Map(part.map((id) => [id, all.lib.meta.get(id)])) };
      await store.saveLibrary(lib);
    }
    // both see "no library.json yet"; B's create lands right before A's create
    davA.beforeNextDocPut(async () => { await syncOnce({ store: B, dav: davB, dir: d2 }); });
    await syncOnce({ store: A, dav: davA, dir: d2 });
    await syncOnce({ store: B, dav: davB, dir: d2 });
    await syncOnce({ store: A, dav: davA, dir: d2 });
    const fa = await A.loadLibrary(), fb = await B.loadLibrary();
    assert.equal(fa.entries.size, ids.length);
    assert.equal(libraryFingerprint(fa), libraryFingerprint(fb));
  });

  test(`[${label}] snapshots: the server copy is kept before the day's first overwrite and before a replace import's push`, async (t) => {
    const sdir = dir + '-snap';
    const dav = makeDav();
    t.after(async () => { await dav.delete(sdir).catch(() => {}); });
    const A = new Store(new MemoryArea());
    const plan = planImport(await A.loadLibrary(), new Set(), fixture.text, 'replace');
    await A.saveLibrary(plan.lib); await A.putCovers(plan.covers);
    await syncOnce({ store: A, dav, dir: sdir }); // first write: nothing to keep yet
    const snaps = async () => ((await dav.propfind(`${sdir}/backups/`, 1)) || []).filter((x) => !x.self && !x.dir).map((x) => x.name).sort();
    assert.deepEqual(await snaps(), []);
    const edit = async (chap) => { const lib = await A.loadLibrary(); setProgress(lib, lib.order[0], chap); await A.saveLibrary(lib); };

    const before1 = (await dav.getText(`${sdir}/library.json`)).text;
    await edit(500); await syncOnce({ store: A, dav, dir: sdir });
    const day = new Date().toISOString().slice(0, 10);
    assert.deepEqual(await snaps(), [`library-${day}.json`]);
    assert.equal((await dav.getText(`${sdir}/backups/library-${day}.json`)).text, before1);

    await edit(501); await syncOnce({ store: A, dav, dir: sdir });
    assert.equal((await snaps()).length, 1, 'one daily snapshot');

    const before2 = (await dav.getText(`${sdir}/library.json`)).text;
    await A.setSyncState({ snapNext: true }); // what applying a replace import does
    await edit(502); await syncOnce({ store: A, dav, dir: sdir });
    const pre = (await snaps()).find((n) => n.endsWith('-before-import.json'));
    assert.ok(pre, 'pre-import snapshot');
    const snapText = (await dav.getText(`${sdir}/backups/${pre}`)).text;
    assert.equal(snapText, before2);
    const [imp, daily] = await listBackups(dav, sdir); // as Import / Export lists them
    assert.deepEqual([imp.name, daily.name, daily.day, daily.at], [pre, `library-${day}.json`, day, undefined]);
    assert.ok(Math.abs(imp.at - Date.now()) < 60e3 && imp.size > 0);
    assert.equal(await readBackup(dav, pre, imp.size, sdir), before2);

    // restoring it: Import -> Replace with the snapshot file
    const B = new Store(new MemoryArea());
    const restore = planImport(await B.loadLibrary(), new Set(), snapText, 'replace');
    assert.equal(restore.summary.kind, 'snapshot');
    assert.equal(restore.lib.entries.get(plan.lib.order[0]).progress.chap, 501);
    assert.equal(restore.lib.entries.size, fromDoc(snapText).entries.size);
  });

  test(`[${label}] snapshots: a failed one shows in Status until one is taken; each kind keeps its own 14`, async (t) => {
    const sdir = dir + '-snap2';
    const dav = makeDav();
    t.after(async () => { await dav.delete(sdir).catch(() => {}); });
    const A = new Store(new MemoryArea());
    const plan = planImport(await A.loadLibrary(), new Set(), fixture.text, 'replace');
    await A.saveLibrary(plan.lib);
    await syncOnce({ store: A, dav, dir: sdir });
    const edit = async (chap) => { const lib = await A.loadLibrary(); setProgress(lib, lib.order[0], chap); await A.saveLibrary(lib); };
    // the server refuses the copy (a full quota): sync goes on, Status says the undo is missing
    const full = Object.create(dav);
    full.put = (p, ...a) => (p.includes('/backups/') ? Promise.reject(new Error('The server answered HTTP 507 (PUT backups)')) : dav.put(p, ...a));
    await edit(600); await syncOnce({ store: A, dav: full, dir: sdir });
    assert.match((await A.getSyncState()).snapError, /507/);
    await edit(601); await syncOnce({ store: A, dav, dir: sdir });
    assert.equal((await A.getSyncState()).snapError, null);
    // a day of imports doesn't push out the daily copies
    for (let i = 1; i <= 15; i++) {
      const d = String(i).padStart(2, '0');
      await dav.put(`${sdir}/backups/library-2025-01-${d}.json`, '{}', { contentType: 'application/json' });
      await dav.put(`${sdir}/backups/library-2025-02-${d}T10-00-00-000-before-import.json`, '{}', { contentType: 'application/json' });
    }
    await A.setSyncState({ snapNext: true });
    await edit(602); await syncOnce({ store: A, dav, dir: sdir });
    const names = ((await dav.propfind(`${sdir}/backups/`, 1)) || []).filter((x) => !x.self && !x.dir).map((x) => x.name);
    assert.equal(names.filter((n) => n.endsWith('-before-import.json')).length, 14);
    assert.equal(names.filter((n) => !n.endsWith('-before-import.json')).length, 14);
    assert.ok(!names.includes('library-2025-01-01.json') && !names.includes('library-2025-01-02.json'));
  });

  test(`[${label}] trash: a series deleted on one computer waits in the other's trash, comes back there with its cover; Delete now empties both`, async (t) => {
    const d4 = dir + '-trash';
    const davA = makeDav(), davB = makeDav();
    t.after(async () => { await davA.delete(d4).catch(() => {}); });
    const A = new Store(new MemoryArea()), B = new Store(new MemoryArea());
    const sync = (S, dav) => syncOnce({ store: S, dav, dir: d4 });
    const plan = planImport(await A.loadLibrary(), new Set(), fixture.text, 'replace');
    await A.saveLibrary(plan.lib); await A.putCovers(plan.covers);
    await sync(A, davA); await sync(B, davB);

    let a = await A.loadLibrary();
    const x = [...a.entries.values()].find((e) => typeof e.img === 'string' && plan.covers.has(e.img) && typeof e.progress?.chap === 'number');
    assert.ok(x, 'the fixture has a series with a cover and a chapter');
    assert.equal(trashEntry(a, x.id), true); await A.saveLibrary(a);
    assert.ok((await A.coverKeys()).includes(x.img), 'its cover stays while it is in the trash');
    await sync(A, davA); await sync(B, davB);
    let b = await B.loadLibrary();
    assert.equal(b.entries.has(x.id), false);
    assert.deepEqual(b.trash[x.id].e, x, 'in the other computer\'s trash, as it was');
    assert.ok((await B.coverKeys()).includes(x.img));

    const fresh = restoreEntry(b, x.id); await B.saveLibrary(b);
    await sync(B, davB); await sync(A, davA);
    a = await A.loadLibrary();
    assert.deepEqual({ ...a.entries.get(fresh), id: x.id, ts: x.ts }, x, 'back with everything it had, under a new id');
    assert.ok(a.tombs.has(x.id));
    assert.deepEqual(Object.keys(a.trash[x.id]).sort(), ['at', 'gone'], 'and out of the trash here too');
    assert.ok((await A.coverKeys()).includes(x.img));

    const y = [...a.entries.values()].find((e) => e.id !== fresh);
    trashEntry(a, y.id); await A.saveLibrary(a);
    await sync(A, davA); await sync(B, davB);
    b = await B.loadLibrary();
    assert.ok(b.trash[y.id].e);
    purgeTrash(b); await B.saveLibrary(b);
    await sync(B, davB); await sync(A, davA);
    a = await A.loadLibrary();
    assert.deepEqual([a.trash[y.id].e, a.entries.has(y.id)], [undefined, false], 'Delete now: gone from every trash');
    assert.equal(libraryFingerprint(a), libraryFingerprint(await B.loadLibrary()));
  });

  test(`[${label}] the update from 0.6.2: its format-4 library.json is read whole and written back as format 5`, async (t) => {
    const d4 = dir + '-upgrade';
    const dav = makeDav();
    t.after(async () => { await dav.delete(d4).catch(() => {}); });
    const at = Date.now() - 1e6;
    const ent = (id, slug, chap, ts = at) => ({ siteId: 'arena', slug, name: `S ${slug}`, progress: { chap, ts }, folder: 1, ts, id });
    const A = new Store(new MemoryArea());
    { const l = await A.loadLibrary(); addEntry(l, ent('AAAAAAAAA1', 'one', 3), at); addEntry(l, ent('AAAAAAAAA2', 'two', 5), at); await A.saveLibrary(l); }
    await syncOnce({ store: A, dav, dir: d4 });
    // what 0.6.2 writes: the same shape, as format 4, without the trash
    const r = await dav.getText(`${d4}/library.json`);
    const d = JSON.parse(r.text); d.version = 4; delete d.trash;
    await dav.put(`${d4}/library.json`, JSON.stringify(d), { contentType: 'application/json' }); // (no If-Match: Apache's weak ETag refuses it for 1 s)
    // a computer updated to this version, with a series pinned before its first sync
    const B = new Store(new MemoryArea());
    { const l = await B.loadLibrary(); addEntry(l, ent('BBBBBBBBB1', 'three', 7, Date.now()), Date.now()); await B.saveLibrary(l); }
    await syncOnce({ store: B, dav, dir: d4 });
    const after = JSON.parse((await dav.getText(`${d4}/library.json`)).text);
    assert.equal(after.version, 5);
    assert.deepEqual(after.entries.map((e) => [e.id, e.progress?.chap]).sort(), [['AAAAAAAAA1', 3], ['AAAAAAAAA2', 5], ['BBBBBBBBB1', 7]]);
    await syncOnce({ store: A, dav, dir: d4 }); // the other computer, updated too
    assert.equal(libraryFingerprint(await A.loadLibrary()), libraryFingerprint(await B.loadLibrary()));
  });

  test(`[${label}] refuses to overwrite a non-Shiori library.json`, async (t) => {
    const d3 = dir + '-foreign';
    const dav = makeDav();
    t.after(async () => { await dav.delete(d3).catch(() => {}); });
    await dav.mkcol(d3);
    await dav.mkcol(d3 + '/covers');
    await dav.put(`${d3}/library.json`, '{"something":"else"}', { contentType: 'application/json' });
    const S = new Store(new MemoryArea());
    await assert.rejects(syncOnce({ store: S, dav, dir: d3 }), /not a Shiori library.*Delete it on your server/); // and what to do
    assert.equal((await dav.getText(`${d3}/library.json`)).text, '{"something":"else"}');
  });

  test(`[${label}] wrong token -> auth error`, async () => {
    const good = makeDav();
    const bad = new WebDav({ url: good.root, user: 'nobody', token: 'wrong', fetch: good.fetch });
    await assert.rejects(syncOnce({ store: new Store(new MemoryArea()), dav: bad, dir }), (e) => e.kind === 'auth');
  });
}

test('a WebDAV address that sends Shiori on to another server says so, instead of blaming the password', async (t) => {
  const { createServer } = await import('node:http');
  const listen = (fn) => new Promise((r) => { const s = createServer(fn).listen(0, '127.0.0.1', () => r(s)); });
  const there = await listen((req, res) => { res.writeHead(401); res.end(); }); // the password never arrives there
  const here = await listen((req, res) => { res.writeHead(308, { location: `http://localhost:${there.address().port}/real/` }); res.end(); });
  t.after(() => { here.close(); there.close(); });
  const dav = new WebDav({ url: `http://127.0.0.1:${here.address().port}/port/`, user: 'u', token: 't' });
  await assert.rejects(dav.getText('Shiori/library.json'), (e) => e.kind === 'http' && /^The server sends Shiori on to http:\/\/localhost:\d+: enter that address/.test(e.message));
});

test('a sync server that sends Shiori on to an address it can\'t reach (Shiori\'s rules stop the home network) says so, not "can\'t be reached"', async () => {
  const asked = [];
  let redirects = true;
  const fetch = async (url, o) => {
    asked.push(`${o.method} ${o.redirect}`);
    if (o.redirect === 'manual' && redirects) return { type: 'opaqueredirect', status: 0, headers: new Headers() };
    throw new TypeError('Failed to fetch'); // the hop the browser stopped (or no connection at all)
  };
  const dav = new WebDav({ url: 'https://cloud.home.arpa/remote.php/webdav/', user: 'u', token: 't', fetch });
  await assert.rejects(dav.getText('Shiori/library.json'), (e) => e.kind === 'http' && /^The server sends Shiori on to another address, which can’t be reached/.test(e.message));
  assert.deepEqual(asked, ['GET follow', 'HEAD manual'], 'asked again with HEAD, which changes nothing there');
  redirects = false; // offline: as before
  await assert.rejects(dav.getText('Shiori/library.json'), (e) => e.kind === 'network' && /^The server can’t be reached/.test(e.message));
});

// --- in-process fake (always) ---
{
  const server = fakeDav();
  scenarios('fake', () => new WebDav({ url: server.root, user: server.user, token: server.token, fetch: server.fetch }));
}
// other servers' habits (test/fakedav.mjs): ownCloud 10 / Nextcloud on Apache, plain Apache, oCIS 7
for (const [label, quirk] of [['fake-gzip-etag', { gzipEtag: true }], ['fake-weak-etag', { weakMs: 1000 }], ['fake-409', { stale409: true }], ['fake-nginx', { viaProxy: 'nginx' }], ['fake-caddy', { viaProxy: 'caddy' }]]) {
  const server = fakeDav(quirk);
  scenarios(label, () => new WebDav({ url: server.root, user: server.user, token: server.token, fetch: server.fetch }));
}

// --- a real server (when configured): OpenCloud, or SHIORI_DAV_ENV=test/nextcloud/env ---
const env = davEnv();
if (env) {
  scenarios(env.name, () => new WebDav({ url: env.url, user: env.user, token: env.token }));
} else {
  test('[webdav] integration', { skip: 'no SHIORI_DAV_URL/USER/TOKEN and no test/opencloud/env — run test/opencloud/start.sh (or test/nextcloud/start.sh)' }, () => {});
}

test('a sign-in page in place of library.json (a hotel network, a proxy) says so, not to delete the file', () => {
  assert.throws(() => fromDoc('\n<!doctype html><title>Sign in</title>'), (e) => /web page .*sign-in/.test(e.message) && !/Delete/.test(e.message));
  assert.throws(() => fromDoc('{"format":'), /not valid JSON.*Delete it/);
});

test('a broken or tampered library.json: a time no clock can show does not win for good, 130,000 remembered chapters do not stop sync', () => {
  const lib = fromDoc(JSON.stringify({ format: 'shiori-library', version: LIB_VERSION, entries: [{ id: 'SeriesAAAA', siteId: 'arena', slug: 'x', name: 'X', ts: 1e300, progress: { chap: 9, ts: 5 } }] }));
  assert.deepEqual([lib.entries.get('SeriesAAAA').ts, lib.entries.get('SeriesAAAA').progress], [undefined, { chap: 9, ts: 5 }]);
  assert.ok(Object.keys(mergeSeen(Object.fromEntries(Array.from({ length: 130000 }, (_, i) => [`arena|${i}`, { chap: 1, ts: 1e12 }])), {})).length > 0);
});

test('a new, empty device never creates library.json: one wrong 404 would empty the library on the server', async () => {
  const server = fakeDav();
  const dav = () => new WebDav({ url: server.root, user: server.user, token: server.token, fetch: server.fetch });
  const A = new Store(new MemoryArea());
  const plan = planImport(await A.loadLibrary(), new Set(), exportFixtures()[0].text, 'replace');
  await A.putCovers(plan.covers); await A.saveLibrary(plan.lib);
  await syncOnce({ store: A, dav: dav() });
  const was = server.files.get('Shiori/library.json').body;
  // the new device's first read of library.json answers 404 once
  const B = new Store(new MemoryArea());
  let missed = false;
  const flaky = new WebDav({ url: server.root, user: server.user, token: server.token, fetch: (url, init = {}) =>
    !missed && (init.method || 'GET') === 'GET' && url.endsWith('/library.json') ? (missed = true, Promise.resolve(new Response('', { status: 404 }))) : server.fetch(url, init) });
  await syncOnce({ store: B, dav: flaky });
  assert.ok(missed);
  assert.equal(server.files.get('Shiori/library.json').body, was, 'the server still has the library');
  await syncOnce({ store: B, dav: dav() });
  assert.equal((await B.loadLibrary()).entries.size, plan.lib.entries.size);
});

// a library with covers on a fresh device (MemoryArea), and a WebDav whose fetch the test can bend
async function coverDevice(fetchFor) {
  const server = fakeDav();
  const store = new Store(new MemoryArea());
  const plan = planImport(await store.loadLibrary(), new Set(), exportFixtures()[0].text, 'replace');
  await store.saveLibrary(plan.lib);
  await store.putCovers(plan.covers);
  const dav = new WebDav({ url: server.root, user: server.user, token: server.token, fetch: fetchFor(server) });
  return { store, dav, covers: plan.covers.size };
}

test('the sync state keeps no list of the server\'s covers (nothing read it; at 5,000 series it was 250 KB, rewritten at every step)', async () => {
  const { store, dav } = await coverDevice((server) => (url, opts) => server.fetch(url, opts));
  await store.area.set({ sync: { remoteCovers: ['what an older version kept'] } });
  await syncOnce({ store, dav });
  assert.equal('remoteCovers' in (await store.area.get('sync')).sync, false);
});

test('covers stop at a refused login, "too many requests", maintenance or no answer, instead of asking again for each cover', async () => {
  for (const [status, kind] of [[401, 'auth'], [429, 'http'], [503, 'http'], [0, 'network']]) {
    let puts = 0;
    const { store, dav, covers } = await coverDevice((server) => async (url, opts) => {
      if (opts.method === 'PUT' && url.includes('/covers/') && ++puts > 2) {
        if (!status) throw new TypeError('Failed to fetch');
        return new Response('', { status });
      }
      return server.fetch(url, opts);
    });
    assert.ok(covers > 10);
    const err = await syncOnce({ store, dav }).then(() => null, (e) => e);
    assert.equal(err && err.kind, kind, `${status}: a refused login stays one, so automatic sync pauses (background.js)`);
    assert.equal(puts, 3, `${status}: no cover after the first one refused`);
  }
  // one cover refused (403): that file only; the others go up, and sync does not pause
  let puts = 0;
  const { store, dav, covers } = await coverDevice((server) => async (url, opts) => {
    if (opts.method === 'PUT' && url.includes('/covers/') && ++puts === 3) return new Response('', { status: 403 });
    return server.fetch(url, opts);
  });
  const err = await syncOnce({ store, dav }).then(() => null, (e) => e);
  assert.match(err.message, /^The server refused cover .+ \(HTTP 403\); the rest synced\.$/);
  assert.notEqual(err.kind, 'auth');
  assert.equal(puts, covers);
});

test('a sync with nothing changed on either side is one HEAD: covers are listed again only after a cover pass that failed', async () => {
  const methods = [];
  let fail = true;
  const { store, dav } = await coverDevice((server) => async (url, opts) => {
    methods.push(opts.method);
    if (fail && opts.method === 'PUT' && url.includes('/covers/')) return new Response('', { status: 500 });
    return server.fetch(url, opts);
  });
  await assert.rejects(syncOnce({ store, dav }), /HTTP 500/); // the library went up, the covers did not
  fail = false;
  methods.length = 0;
  const retry = await syncOnce({ store, dav }); // nothing changed, but the covers are still to go
  assert.ok(methods.includes('PROPFIND') && retry.coversUp > 0, methods.join());
  methods.length = 0;
  await syncOnce({ store, dav });
  assert.deepEqual(methods, ['HEAD']);
});

test('a full cloud (507) says so, and the change waits for the next sync', async () => {
  const { store, dav } = await coverDevice((server) => async (url, opts) => (opts.method === 'PUT' ? new Response('', { status: 507 }) : server.fetch(url, opts)));
  await assert.rejects(syncOnce({ store, dav }), /^DavError: Your cloud is full: free some space there \(nothing was lost\) \(HTTP 507, PUT Shiori\/library\.json\)$/);
  assert.equal((await store.getSyncState()).dirty, true);
});

test('a big file gets more time than a small one: 1 s more per 20 KB, sent or expected back', async () => {
  // every answer takes 150 ms; the plain deadline is 100 ms
  const slow = (url, opts) => new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(new Response(opts.method === 'GET' ? 'x' : '', { status: opts.method === 'GET' ? 200 : 201 })), 150);
    opts.signal.addEventListener('abort', () => { clearTimeout(t); reject(opts.signal.reason); });
  });
  const dav = new WebDav({ url: 'https://dav.test/', user: 'u', token: 't', fetch: slow, timeoutMs: 100 });
  await assert.rejects(dav.put('small', 'x'), /^DavError: The server timed out \(PUT small\)$/);
  await dav.put('big', 'é'.repeat(2000)); // 4,000 bytes: 100 ms + 4000 / 20 = 300 ms
  await assert.rejects(dav.getText('small'), /timed out/);
  assert.equal((await dav.getText('big', { size: 4000 })).text, 'x');
});

test('a cover pass the worker never finishes is done again by the next sync, even with nothing changed', async () => {
  const methods = [];
  let stop = false;
  const { store, dav } = await coverDevice((server) => (url, opts) => {
    methods.push(opts.method);
    if (stop && opts.method === 'PROPFIND') return new Promise(() => {}); // the worker is stopped here
    return server.fetch(url, opts);
  });
  await syncOnce({ store, dav }); // all up, covers included
  const lib = await store.loadLibrary();
  setProgress(lib, lib.order[0], 99);
  await store.saveLibrary(lib);
  stop = true;
  methods.length = 0;
  syncOnce({ store, dav }); // the change goes up; the cover pass after it never ends
  for (let i = 0; i < 200 && !methods.includes('PROPFIND'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(methods.includes('PROPFIND'));
  stop = false;
  methods.length = 0;
  await syncOnce({ store, dav });
  assert.ok(methods.includes('PROPFIND'), `the covers are listed again: ${methods.join()}`);
});

// a link of `rate` bytes per ms, both ways: an answer is held back by its size (and cut off by the deadline)
const slowLink = (server, rate) => async (url, opts) => {
  const res = await server.fetch(url, opts);
  const body = res.status === 204 || opts.method === 'HEAD' ? null : new Uint8Array(await res.arrayBuffer());
  const sent = typeof opts.body === 'string' ? Buffer.byteLength(opts.body) : opts.body?.byteLength || 0;
  await new Promise((resolve, reject) => {
    const t = setTimeout(resolve, 5 + (sent + (body?.length || 0)) / rate);
    opts.signal?.addEventListener('abort', () => { clearTimeout(t); reject(opts.signal.reason); });
  });
  return new Response(body, { status: res.status, headers: res.headers });
};
const series = (n, from) => {
  const l = emptyLibrary();
  for (let i = from; i < from + n; i++) addEntry(l, { siteId: 'asura', slug: `series-${i}-abcdef`, name: `Series ${i}`, folder: 1, tags: ['Action'], id: `S${String(i).padStart(9, '0')}` }, Date.now() - 1e6);
  return l;
};

test('a library.json the other device made much bigger still gets the time it needs: from HEAD\'s size, else after one timeout', async () => {
  // the plain deadline is 200 ms here (30 s for real); the link carries 40 bytes per ms
  const server = fakeDav();
  const dav = (fetch) => new WebDav({ url: server.root, user: server.user, token: server.token, fetch, timeoutMs: 200 });
  const fast = dav(server.fetch), slow = dav(slowLink(server, 40));
  const idle = new Store(new MemoryArea()), busy = new Store(new MemoryArea()), other = new Store(new MemoryArea());
  await other.saveLibrary(series(5, 0));
  await syncOnce({ store: other, dav: fast });
  for (const s of [idle, busy]) await syncOnce({ store: s, dav: fast }); // both know a small file (1 KB: 250 ms)
  await other.saveLibrary(series(400, 100));
  await syncOnce({ store: other, dav: fast }); // the other PC imports: ~60 KB, 1.5 s on this link
  // nothing changed here: the no-op check's HEAD says how big the file is now
  await syncOnce({ store: idle, dav: slow });
  assert.equal((await idle.loadLibrary()).entries.size, 405);
  // a change here (no HEAD first): one timeout, then the next try allows 5 MB
  const lib = await busy.loadLibrary();
  setProgress(lib, 'S000000000', 3);
  await busy.saveLibrary(lib);
  await assert.rejects(syncOnce({ store: busy, dav: slow }), /timed out \(GET Shiori\/library\.json\)/);
  await syncOnce({ store: busy, dav: slow });
  assert.equal((await busy.loadLibrary()).entries.size, 405);
});

test('the covers listing gets more time with more covers (5,000 are 2 MB, more than 30 s on a slow link)', async () => {
  let slow = false;
  const { store, dav, covers } = await coverDevice((server) => { const s = slowLink(server, 40); return (url, opts) => (slow ? s : server.fetch)(url, opts); });
  await syncOnce({ store, dav }); // all covers up
  // the plain deadline 200 ms (30 s for real), 40 bytes per ms: the listing of the 91 covers (23 KB) takes 0.6 s
  slow = true;
  dav.timeoutMs = 200;
  const lib = await store.loadLibrary();
  setProgress(lib, lib.order[0], 9999);
  await store.saveLibrary(lib); // a change: the cover pass lists the server's covers
  assert.equal((await store.getSyncState()).dirty, true);
  const r = await syncOnce({ store, dav });
  assert.ok(covers > 50);
  assert.equal(r.coversUp + r.coversDown, 0);
  assert.equal((await store.getSyncState()).coversOk, true);
});
