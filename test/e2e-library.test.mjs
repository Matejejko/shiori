// The library page in headless Chromium: the series window's links, search, selecting many, duplicates, moving a
// whole site. A browser of its own, beside e2e.test.mjs. Every site here is made up (ctx.route).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlaywright, launchShiori } from './helpers.mjs';
import { fakeDav } from './fakedav.mjs';
import { WebDav } from '../src/lib/webdav.js';
import { syncOnce } from '../src/lib/sync.js';
import { Store, MemoryArea } from '../src/lib/store.js';
import { keepOne, setProgress } from '../src/lib/library.js';

const pw = await loadPlaywright();

test('e2e: the library page', { skip: !pw && 'playwright not installed (npm i -D playwright)', timeout: 300_000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'shiori-lib-'));
  const ctx = await launchShiori(pw, profile);
  t.after(async () => { await ctx.close(); rmSync(profile, { recursive: true, force: true }); });
  const consoleErrors = [];
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const base = `chrome-extension://${new URL(sw.url()).host}`;
  ctx.setDefaultTimeout(12_000); // everything here is on this machine
  const app = await ctx.newPage();
  app.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  app.on('pageerror', (e) => consoleErrors.push(e.message));
  // the library is these series, and nothing else (no release checks: nothing asks a site unless a step does)
  const library = async (list) => {
    await sw.evaluate(async (list) => {
      const { store } = self.shiori, now = Date.now();
      await store.setConfig({ releaseChecks: false, releaseFolder: 1, autoSync: false }); // (nor does a sync bring an earlier step's series back)
      await store.withLock(async () => {
        const lib = await store.loadLibrary();
        lib.entries.clear(); lib.meta.clear(); lib.order.length = 0; lib.trash = {};
        for (const e of list) {
          lib.entries.set(e.id, { siteId: 'old.example', slug: `/manga/${e.id.toLowerCase()}`, name: e.id, cLang: 'en', folder: 1, tags: [], ts: now - 1000, createTs: now - 1000, ...e });
          lib.order.push(e.id);
        }
        await store.saveLibrary(lib);
      });
    }, list);
    await app.evaluate(() => localStorage.removeItem('shiori.tab')).catch(() => {}); // the page a step left open is not the next one's (the first time there is none)
    await app.goto(`${base}/src/app/app.html`);
    await app.waitForFunction((n) => document.querySelectorAll('#grid .tile').length === n, list.length);
  };
  const tile = (id) => `#grid .tile[data-id="${id}"]`;
  const entry = (id) => sw.evaluate((i) => self.shiori.store.getEntry(i), id);

  // a second computer on the same (made-up) server: { store, sync } there, and `sync` here
  let dav = null;
  await ctx.route('https://dav.test/**', async (route) => {
    const req = route.request();
    const res = await dav.fetch(req.url(), { method: req.method(), headers: req.headers(), body: req.postDataBuffer() || undefined });
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
  const twoComputers = async () => {
    dav = fakeDav();
    await sw.evaluate(([url, user, token]) => self.shiori.handlers.saveSettings({ cfg: { davUrl: url, user, autoSync: false }, token }), [dav.root, dav.user, dav.token]);
    const there = new Store(new MemoryArea()), client = new WebDav({ url: dav.root, user: dav.user, token: dav.token, fetch: dav.fetch });
    const both = async () => { // here, there, and here again: what each has goes to the other
      for (const s of [() => sw.evaluate(() => self.shiori.runSync('manual')), () => syncOnce({ store: there, dav: client }), () => sw.evaluate(() => self.shiori.runSync('manual'))]) { const r = await s(); assert.notEqual(r.ok, false, r.error); }
    };
    await both();
    return { there, both, read: (id, chap) => there.withLock(async () => { const lib = await there.loadLibrary(); setProgress(lib, id, chap); await there.saveLibrary(lib); }),
      keep: (id, shown) => there.withLock(async () => { const lib = await there.loadLibrary(); keepOne(lib, id, shown); await there.saveLibrary(lib); }),
      push: () => syncOnce({ store: there, dav: client }), // it synced; this computer has not yet
      auto: () => sw.evaluate(() => self.shiori.store.setConfig({ autoSync: true })) };
  };

  await t.test('the series window: Continue to the next chapter; none known, Back to the last one read; not started, only Open series', async () => {
    const ts = Date.now() - 5000;
    await library([
      { id: 'HasNext001', siteId: 'arena', slug: 'has-next', progress: { chap: 4, ts }, next: { chap: 5, ts }, latest: { chap: 9, ts } },
      { id: 'CaughtUp01', siteId: 'arena', slug: 'caught-up', progress: { chap: 7, ts }, latest: { chap: 7, ts } },
      { id: 'NotStart01' },
      { id: 'TypedIn001', siteId: 'comix', slug: '1j7n-typed-in', progress: { chap: 3, ts } }, // Comix: no address without the chapter's id
    ]);
    const links = async (id) => {
      await app.click(tile(id));
      await app.waitForSelector('dialog#edit[open]');
      const out = await app.$$eval('#edit .ed-links a', (l) => l.map((a) => [a.textContent, a.getAttribute('href'), a.classList.contains('ghost')]));
      await app.keyboard.press('Escape');
      return out;
    };
    assert.deepEqual(await links('HasNext001'), [['Continue: ch 5', 'https://arenascan.com/has-next-chapter-5/', false], ['Open series', 'https://arenascan.com/manga/has-next/', true]]);
    assert.deepEqual(await links('CaughtUp01'), [['Back to ch 7', 'https://arenascan.com/caught-up-chapter-7/', false], ['Open series', 'https://arenascan.com/manga/caught-up/', true]]);
    assert.deepEqual(await links('NotStart01'), [['Open series', 'https://old.example/manga/notstart01/', false]]);
    assert.deepEqual((await links('TypedIn001')).map((l) => l[0]), ['Open series']);
  });

  await t.test('search finds tags too; "/" goes to the search box, not while you type or have a window open', async () => {
    await library([
      { id: 'TaggedSoL1', name: 'Quiet Days', tags: ['Slice of Life', 'Drama'] },
      { id: 'NamedLife1', name: 'My Life', tags: ['Action'] },
      { id: 'OtherOne01', name: 'Sword', tags: ['Action'], siteId: 'arena', slug: 'the-kings-swordéclair' },
    ]);
    const shown = () => app.$$eval('#grid .tile', (l) => l.map((x) => x.dataset.id).sort());
    const search = async (text, want) => { await app.fill('#q', text); await app.waitForFunction((n) => document.querySelectorAll('#grid .tile').length === n, want.length); assert.deepEqual(await shown(), want); };
    await search('life', ['NamedLife1', 'TaggedSoL1']);
    await search('drama', ['TaggedSoL1']);
    // words in any order, without accents or apostrophes; the site's name; a pasted address, of a chapter too
    for (const [text, id] of [['days quiet', 'TaggedSoL1'], ['king’s eclair', 'OtherOne01'], ['Arena Scans', 'OtherOne01'], ['https://old.example/manga/namedlife1/chapter-3?x=1', 'NamedLife1'], ['https://arenascan.com/manga/the-kings-sword%C3%A9clair/', 'OtherOne01']]) { await search('', ['NamedLife1', 'OtherOne01', 'TaggedSoL1']); await search(text, [id]); }
    await search('days sword', []);
    await search('', ['NamedLife1', 'OtherOne01', 'TaggedSoL1']);
    const focused = () => app.evaluate(() => document.activeElement?.id || document.activeElement?.className);
    await app.focus(tile('OtherOne01'));
    await app.keyboard.press('/');
    assert.equal(await focused(), 'q');
    assert.equal(await app.inputValue('#q'), '', 'the key itself is not typed');
    await app.keyboard.type('a/b'); // in the box it is a letter like any other
    assert.equal(await app.inputValue('#q'), 'a/b');
    await search('', ['NamedLife1', 'OtherOne01', 'TaggedSoL1']);
    await app.click(tile('OtherOne01'));
    await app.waitForSelector('dialog#edit[open]');
    await app.keyboard.press('/');
    assert.notEqual(await focused(), 'q', 'not from behind an open window');
    await app.keyboard.press('Escape');
  });

  await t.test('Select: ticked series are moved, tagged and deleted together; a filter that hides one drops it; the other computer\'s reading stays', async () => {
    const ts = Date.now() - 5000;
    await library([
      { id: 'PickAaaa01', name: 'A', folder: 3, tags: ['Drama'], progress: { chap: 5, ts } },
      { id: 'PickBbbb01', name: 'B', folder: 1, tags: [], endTs: 12345 },
      { id: 'PickCccc01', name: 'C', folder: 1, tags: ['science-fiction', 'Drama'] },
      { id: 'PickDddd01', name: 'D', folder: 1 },
    ]);
    const pc = await twoComputers();
    const count = () => app.textContent('#pickCount');
    const said = async (re) => { await app.waitForFunction((s) => new RegExp(s).test(document.querySelector('#pickMsg').textContent), re.source); };
    await app.click('#pick');
    assert.equal(await count(), '0 selected');
    assert.equal(await app.isDisabled('#pickBar [data-do=delete]'), true);
    await app.dblclick(tile('PickDddd01'));
    assert.equal(await count(), '1 selected', 'a double click ticks once');
    await app.waitForTimeout(700); // (else the browser counts this one as a third click)
    await app.click(tile('PickDddd01'));
    for (const id of ['PickAaaa01', 'PickBbbb01', 'PickCccc01']) await app.click(tile(id));
    assert.equal(await app.$('dialog#edit[open]'), null, 'a click ticks, it opens nothing');
    assert.equal(await count(), '3 selected');
    // moved together, with the dates a move sets: A was Planned (started now), B keeps the day it was finished
    await pc.read('PickAaaa01', 6);
    await app.click('#pickBar [data-do=move]');
    await said(/^Choose a folder first/);
    await app.selectOption('#pickBar select', '4');
    await app.click('#pickBar [data-do=move]');
    await said(/^3 series moved to Completed/);
    const [a, b, c, d] = await Promise.all(['PickAaaa01', 'PickBbbb01', 'PickCccc01', 'PickDddd01'].map(entry));
    assert.deepEqual([a.folder, b.folder, c.folder, d.folder], [4, 4, 4, 1]);
    assert.ok(a.startTs > ts && a.endTs > ts && c.endTs > ts);
    assert.equal(b.endTs, 12345);
    assert.equal(d.ts < ts + 5000, true, 'the one not ticked is as it was');
    // a tag, in its usual spelling, once; removed in any spelling
    await app.fill('#pickBar input', 'SCI-FI');
    await app.click('#pickBar [data-do=addTag]');
    await said(/^2 series tagged/);
    assert.deepEqual([(await entry('PickAaaa01')).tags, (await entry('PickBbbb01')).tags], [['Drama', 'Science Fiction'], ['Science Fiction']]);
    await app.fill('#pickBar input', 'drama');
    await app.click('#pickBar [data-do=removeTag]');
    await said(/^2 series no longer tagged/);
    assert.deepEqual((await entry('PickAaaa01')).tags, ['Science Fiction']);
    // what the other computer read meanwhile, and all of this, on both
    await pc.both();
    const over = (await pc.there.loadLibrary()).entries;
    assert.deepEqual([over.get('PickAaaa01').folder, over.get('PickAaaa01').tags, over.get('PickAaaa01').progress.chap], [4, ['Science Fiction'], 6]);
    assert.equal((await entry('PickAaaa01')).progress.chap, 6);
    // a search that hides ticked ones drops them, also once it is cleared
    await app.fill('#q', 'pickbbbb01');
    await app.waitForFunction(() => document.querySelector('#pickCount').textContent === '1 selected');
    await app.fill('#q', '');
    await app.waitForFunction(() => document.querySelectorAll('#grid .tile').length === 4);
    assert.equal(await count(), '1 selected');
    await app.click('#pickAll');
    assert.deepEqual([await count(), await app.textContent('#pickAll')], ['4 selected', 'Select none']);
    await app.click(tile('PickDddd01'));
    // Delete asks; Cancel deletes nothing
    await app.click('#pickBar [data-do=delete]');
    assert.match(await app.textContent('#confirm .c-title'), /Delete 3 series\?/);
    await app.click('#confirm button[value=cancel]');
    assert.equal(await app.$$eval('#grid .tile', (l) => l.length), 4);
    await app.click('#pickBar [data-do=delete]');
    await app.click('#confirm .c-ok');
    await said(/^3 series deleted/);
    await app.waitForFunction(() => document.querySelectorAll('#grid .tile').length === 1);
    assert.equal(await count(), '0 selected');
    await pc.both();
    assert.deepEqual([...(await pc.there.loadLibrary()).entries.keys()], ['PickDddd01']);
    assert.equal(Object.keys((await pc.there.loadLibrary()).trash).length, 3);
    // Done: a click opens a series again
    await app.click('#pickDone');
    assert.equal(await app.isVisible('#pickBar'), false);
    await app.click(tile('PickDddd01'));
    await app.waitForSelector('dialog#edit[open]');
    await app.keyboard.press('Escape');
  });

  await t.test('Settings → New chapters: the badge and the popup count only series with that many chapters waiting, and say what is left out', async () => {
    const ts = Date.now() - 5000, s = (id, read, latest) => ({ id, name: id, progress: { chap: read, ts }, latest: { chap: latest, ts } });
    await library([s('OneWaits01', 9, 10), s('FiveWait01', 5, 10), s('AllRead001', 10, 10)]);
    const badge = async (want) => { let b; for (let i = 0; i < 50 && (b = await sw.evaluate(() => chrome.action.getBadgeText({}))) !== want; i++) await new Promise((r) => setTimeout(r, 100)); assert.equal(b, want); };
    const unread = async () => {
      const pop = await ctx.newPage();
      await pop.goto(`${base}/src/popup/popup.html`);
      await pop.waitForSelector('#unread li');
      const out = [await pop.textContent('#unreadCount'), ...await pop.$$eval('#unread li', (l) => l.map((x) => x.querySelector('.title')?.textContent ?? x.textContent))];
      await pop.close();
      return out;
    };
    const set = async (v, says) => {
      await app.fill('#prefs [name=unreadMin]', String(v)); await app.press('#prefs [name=unreadMin]', 'Tab');
      await app.waitForFunction((x) => document.querySelector('#prefsMsg').textContent.startsWith(x), says);
    };
    await app.click('#openSettings'); await app.click('#menu [data-tab=prefs]');
    assert.equal(await app.inputValue('#prefs [name=unreadMin]'), '1');
    await set(5, 'Saved.');
    await badge('1');
    assert.deepEqual(await unread(), ['in Reading (1)', 'FiveWait01', '1 more series has new chapters, but fewer than 5 (Library → ☰ → Settings).']);
    await set(6, 'Saved.');
    await badge('');
    assert.deepEqual(await unread(), ['in Reading', '2 series have new chapters, but fewer than 6 (Library → ☰ → Settings).']);
    for (const bad of [0, 2.5, '', 1000]) await set(bad, 'Not saved');
    assert.equal(await sw.evaluate(async () => (await self.shiori.store.getConfig()).unreadMin), 6);
    assert.equal(await sw.evaluate(async () => (await self.shiori.handlers.savePrefs({ prefs: { unreadMin: -3 } })).cfg.unreadMin), 6);
    await set(1, 'Saved.');
    await badge('2');
    assert.deepEqual((await unread()).slice(1).sort(), ['FiveWait01', 'OneWaits01']);
    await app.click('#folderTabs button[data-folder=""]'); // (the page opens on the tab you left)
  });

  await t.test('☰ → Duplicates: keep one of the same title; it takes the furthest chapter, also with what the other computer read meanwhile', async () => {
    const ts = Date.now() - 5000;
    await library([
      { id: 'DupArena01', siteId: 'arena', slug: 'twice', name: 'Twice <b>Told</b>', folder: 2, score: 9, progress: { chap: 5, ts }, latest: { chap: 40, ts } },
      { id: 'DupVortex1', siteId: 'vortex', slug: 'twice', name: 'twice <b>told</b>!', progress: { chap: 20, ts } },
      { id: 'DupAlone01', name: 'Once' },
      { id: 'DupSecond1', name: 'Zebra' }, { id: 'DupSecond2', name: 'Zebra', slug: '/manga/other' },
    ]);
    const pc = await twoComputers();
    await app.click('#openSettings'); await app.click('#menu [data-tab=duplicates]');
    await app.waitForSelector('#duplicates .card');
    assert.deepEqual(await app.$$eval('#duplicates .card', (l) => l.map((c) => [c.querySelector('h2').textContent, c.querySelectorAll('.dup-row').length])), [['Twice <b>Told</b>', 2], ['Zebra', 2]]);
    // Details opens its window; a look changes nothing
    await app.click('#duplicates [data-key="open DupVortex1"]');
    await app.waitForSelector('dialog#edit[open]');
    await app.keyboard.press('Escape');
    // Cancel changes nothing
    await app.click('#duplicates [data-key="keep DupArena01"]');
    assert.match(await app.textContent('#confirm .c-body'), /^The one on vortex goes to the trash for 30 days\. This one goes on to chapter 20, the furthest you read, and keeps its own folder/);
    await app.click('#confirm button[value=cancel]');
    assert.equal((await entry('DupArena01')).progress.chap, 5);
    await pc.read('DupArena01', 33); // on the other computer, further on
    await app.click('#duplicates [data-key="keep DupArena01"]');
    await app.click('#confirm .c-ok');
    await app.waitForFunction(() => document.querySelectorAll('#duplicates .card').length === 1);
    assert.equal(await app.evaluate(() => document.activeElement?.closest('.card')?.querySelector('h2').textContent), 'Zebra', 'the keyboard focus goes on to the next title');
    const kept = await entry('DupArena01');
    assert.deepEqual([kept.progress.chap, kept.folder, kept.score, await entry('DupVortex1')], [20, 2, 9, null]);
    await pc.both();
    const over = await pc.there.loadLibrary();
    assert.deepEqual([(await entry('DupArena01')).progress.chap, over.entries.get('DupArena01').progress.chap, over.entries.has('DupVortex1'), Object.keys(over.trash)], [33, 33, false, ['DupVortex1']]);
    // the last pair goes: said so. Twice on one site: told apart by their addresses
    assert.deepEqual(await app.$$eval('#duplicates strong', (l) => l.map((x) => x.textContent)), ['old.example / /manga/dupsecond1', 'old.example / /manga/other']);
    await app.click('#duplicates [data-key="keep DupSecond2"]');
    await app.click('#confirm .c-ok');
    await app.waitForFunction(() => /No two series have the same title/.test(document.querySelector('#duplicates').textContent));
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('☰ → Duplicates: two that may be the same, by nearly the same title or cover; keeping one leaves the other pairs', async () => {
    // one picture in two sizes and qualities, as two sites have it, and another one
    const covers = await app.evaluate(async () => {
      const { makeCover } = await import('/src/lib/cover.js'), out = [];
      for (const [seed, w, quality] of [[7, 300, 0.9], [7, 700, 0.4], [8, 300, 0.9]]) {
        const c = new OffscreenCanvas(w, w * 1.4), g = c.getContext('2d');
        let n = seed;
        const r = () => (n = (n * 48271) % 2147483647) / 2147483647;
        for (let i = 0; i < 60; i++) { g.fillStyle = `rgb(${r() * 255} ${r() * 255} ${r() * 255})`; g.fillRect(r() * w * 0.9, r() * w * 1.3, r() * w * 0.4, r() * w * 0.4); }
        out.push(await makeCover(await c.convertToBlob({ type: 'image/jpeg', quality })));
      }
      return out.map((x) => [x.key, x.b64]);
    });
    const ts = Date.now() - 5000, [[one], [again], [other]] = covers;
    await library([
      { id: 'MayArena01', siteId: 'arena', name: 'You\u2019re the Last Lamp I Can Carry', img: other, progress: { chap: 21, ts } },
      { id: 'MayFire001', siteId: 'mangafire', name: "You're the Last Lamp I Carry", score: 8, progress: { chap: 12, ts } },
      { id: 'MayKorean1', siteId: 'vortex', name: 'Neo Man Boindan', img: one }, { id: 'MayEnglis1', siteId: 'asura', name: 'I See Only You', img: again },
      { id: 'MayAlone01', name: 'Once' },
    ]);
    await sw.evaluate((covers) => self.shiori.store.putCovers(covers), covers);
    await app.reload();
    await app.click('#openSettings'); await app.click('#menu [data-tab=duplicates]');
    await app.waitForFunction(() => document.querySelectorAll('#duplicates .card').length === 2); // (the covers are compared after it is drawn)
    assert.deepEqual(await app.$$eval('#duplicates .card', (l) => l.map((c) => [c.querySelector('h2').textContent, ...[...c.querySelectorAll('strong')].map((x) => x.textContent)])),
      [['Nearly the same cover', 'Neo Man Boindan', 'I See Only You'], ['Nearly the same title', 'You\u2019re the Last Lamp I Can Carry', "You're the Last Lamp I Carry"]]);
    await app.click('#duplicates [aria-label^="Keep You\'re the Last Lamp I Carry"]');
    assert.match(await app.textContent('#confirm .c-body'), /^“You\u2019re the Last Lamp I Can Carry” on arena goes to the trash for 30 days\. This one goes on to chapter 21/);
    await app.click('#confirm .c-ok');
    await app.waitForFunction(() => document.querySelectorAll('#duplicates .card').length === 1);
    const kept = await entry('MayFire001');
    assert.deepEqual([kept.progress.chap, kept.score, await entry('MayArena01'), (await entry('MayKorean1')).name], [21, 8, null, 'Neo Man Boindan']);
    assert.equal(await app.evaluate(() => document.activeElement?.closest('.card')?.querySelector('h2').textContent), 'Nearly the same cover', 'the keyboard focus goes on to the next pair');
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('Sites → Move all: the others are found from one address, checked by title, listed, and only the ticked ones move', async () => {
    const asked = [];
    const page = (title) => `<!doctype html><title>${title} | New Scans</title><h1>${title}</h1>`;
    const pages = { berserk: 'Berserk', 'hells-paradise': 'Hell&#039;s Paradise', 'other-story': 'Another <i>Story</i>', 'stay-here': 'Stay Here', 'sent-on-remake': 'Sent On', numbered: 'Numbered' };
    const site = createServer((req, res) => {
      asked.push(req.url);
      const slug = /^\/manga\/(.+?)-manhwa\/$/.exec(req.url)?.[1];
      if (slug === 'sent-on') { res.writeHead(301, { Location: '/manga/sent-on-remake-manhwa/' }); return res.end(); } // renamed there
      res.writeHead(pages[slug] || req.url === '/manga/berserk-77' ? 200 : 404, { 'Content-Type': 'text/html' });
      res.end(page(pages[slug] || (req.url === '/manga/berserk-77' ? 'Berserk' : 'Page not found')));
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    t.after(() => site.close());
    const host = 'e2e-redirect.example', at = `http://${host}:${site.address().port}`, ts = Date.now() - 5000;
    await library([
      { id: 'MvHells001', name: 'Hell’s Paradise', slug: '/manga/hell-s-paradise' }, // written otherwise there: found by its name
      { id: 'MvBerserk1', name: 'Berserk', slug: '/manga/berserk', folder: 2, score: 9, tags: ['Drama'], progress: { chap: 10, slug: '/manga/berserk/ch-10', ts }, latest: { chap: 12, ts } },
      { id: 'MvOther001', name: 'Other Story' },
      { id: 'MvGone0001', name: 'Gone' },
      { id: 'MvHave0001', name: 'Have It' }, { id: 'HaveThere1', name: 'have it!', siteId: host, slug: '/manga/have-it-manhwa' },
      { id: 'MvSentOn01', name: 'Sent On', slug: '/manga/sent-on' },
      { id: 'MvStay0001', name: 'Stay Here', slug: '/manga/stay-here' },
      { id: 'NotOfIt001', name: 'Elsewhere', siteId: 'another.example' },
    ]);
    const pc = await twoComputers();
    await app.click('#openSettings'); await app.click('#menu [data-tab=sites]');
    await app.click('#sites [aria-label="Move all series from old.example"]');
    assert.equal(await app.textContent('#moveAllTitle'), 'Move all series from old.example');
    const find = async (url) => { await app.fill('#moveAllForm [name=url]', url); await app.click('#moveAllForm [type=submit]'); };
    const said = (re) => app.waitForFunction((s) => new RegExp(s).test(document.querySelector('#moveAllMsg').textContent), re.source, { timeout: 30_000 }); // (1.5 s per request)
    // an example it can't use says why, and nothing is asked for the others
    await find('https://old.example/manga/berserk/'); await said(/on old\.example itself/);
    await find('http://192.168.1.5/manga/berserk/'); await said(/home network/);
    await find('https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92/berserk'); await said(/On MangaDex, every series has its own id/);
    await find(`${at}/manga/numbered-manhwa/`); await said(/“Numbered”: you have no series of that title on old\.example/);
    await find(`${at}/manga/berserk-77`); await said(/a number or an id in it/);
    await find(`${at}/manga/nothing-manhwa/`); await said(/page doesn't exist/);
    asked.length = 0;
    await find(`${at}/manga/berserk-manhwa/?from=search#top`);
    await said(/Untick the ones that should stay/);
    const rows = (n) => app.$$eval(`#moveAllList > div:nth-child(${n}) li`, (l) => l.map((x) => (x.querySelector('.grow') ?? x).textContent));
    assert.deepEqual(await rows(1), [`Berserk${at}/manga/berserk-manhwa`, `Hell’s Paradise${at}/manga/hells-paradise-manhwa`, `Sent On${at}/manga/sent-on-remake-manhwa`, `Stay Here${at}/manga/stay-here-manhwa`]);
    assert.deepEqual((await rows(2)).sort(), [`Goneno page for it there`, `Have Ityou already have it on ${host}`, 'Other Storythe page there is “Another Story”']);
    assert.equal(asked.some((u) => u.includes('have-it')), false, 'one you have there is not asked for');
    assert.equal((await sw.evaluate(async () => (await self.shiori.store.loadLibrary()).order.length)), 9, 'nothing moved yet');
    // only the ticked ones, with what is yours; what the other computer has read of them before comes along
    await app.waitForTimeout(700); // a click meant for Stop is not one on the list
    await app.uncheck('#moveAllList input[value=MvStay0001]');
    assert.equal(await app.textContent('#moveAllForm [type=submit]'), 'Move 3 series');
    await app.click('#moveAllForm [type=submit]');
    await said(/^3 series moved\.$/);
    assert.equal(await app.evaluate(() => document.activeElement?.textContent), 'Close');
    await app.click('#moveAllForm .ghost');
    const all = () => sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()]);
    const by = (list, name) => list.find((e) => e.name === name);
    let list = await all();
    const b = by(list, 'Berserk');
    assert.deepEqual([b.siteId, b.slug, b.url, b.folder, b.score, b.tags, b.progress.chap, b.progress.slug, b.latest], [host, '/manga/berserk-manhwa', `${at}/manga/berserk-manhwa`, 2, 9, ['Drama'], 10, undefined, undefined]);
    assert.deepEqual(['Hell’s Paradise', 'Sent On', 'Stay Here', 'Gone', 'Have It'].map((n) => by(list, n).siteId), [host, host, 'old.example', 'old.example', 'old.example']);
    assert.equal(by(list, 'Sent On').slug, '/manga/sent-on-remake-manhwa', 'its current address there');
    await pc.both();
    const over = [...(await pc.there.loadLibrary()).entries.values()];
    assert.deepEqual(over.map((e) => [e.name, e.siteId]).sort(), (await all()).map((e) => [e.name, e.siteId]).sort());
    assert.equal(over.length, 9);
    // the card is redrawn with what stayed
    await app.waitForFunction(() => [...document.querySelectorAll('#sites .site')].some((c) => /old\.example/.test(c.textContent) && /4 series/.test(c.textContent)));
  });

  await t.test('Sites → Move all: a site that has none of them is not asked for all; Stop and Escape end the search', async () => {
    let asked = 0;
    const site = createServer((req, res) => { asked++; const own = req.url === '/s/number-0'; res.writeHead(own ? 200 : 404, { 'Content-Type': 'text/html' }); res.end(own ? '<h1>Number Zero</h1>' : ''); });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    t.after(() => site.close());
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
    await library(words.map((w, i) => ({ id: `MvNone${String(i).padStart(4, '0')}`, name: `Number ${w}`, slug: `/manga/number-${w}` })));
    // the title is not in "number-0": said so, one request
    await app.click('#openSettings'); await app.click('#menu [data-tab=sites]');
    await app.click('#sites [aria-label="Move all series from old.example"]');
    const start = async () => { await app.fill('#moveAllForm [name=url]', `http://e2e-drop.example:${site.address().port}/s/number-0`); await app.click('#moveAllForm [type=submit]'); };
    const said = (re) => app.waitForFunction((s) => new RegExp(s).test(document.querySelector('#moveAllMsg').textContent), re.source, { timeout: 30_000 }); // (1.5 s per request)
    await start();
    await said(/doesn't have the title in it/);
    assert.equal(asked, 1);
    site.removeAllListeners('request');
    site.on('request', (req, res) => { asked++; const own = req.url === '/s/number-zero'; res.writeHead(own ? 200 : 404, { 'Content-Type': 'text/html' }); res.end(own ? '<h1>Number Zero</h1>' : ''); });
    const go = async () => { asked = 0; await app.fill('#moveAllForm [name=url]', `http://e2e-drop.example:${site.address().port}/s/number-zero`); await app.click('#moveAllForm [type=submit]'); };
    await go();
    await said(/has none of the first 8 others under such an address/);
    assert.equal(asked, 11, 'the example (looked at, then as one of them), a made-up title and 8 others');
    assert.equal(await app.textContent('#moveAllForm [type=submit]'), 'Move 1 series', 'the one that is there can still move');
    // Stop: shows what it has; asks nothing more
    await go();
    await app.waitForFunction(() => /^Looking on .*: 2 of 11/.test(document.querySelector('#moveAllNow').textContent));
    await app.click('#moveAllForm .ghost');
    await said(/^Stopped\. 1 looked for\./);
    await new Promise((r) => setTimeout(r, 3500));
    assert.ok(asked <= 4, `asked ${asked} times`);
    // Escape does the same
    await go();
    await app.waitForFunction(() => /^Looking on .*: 2 of 11/.test(document.querySelector('#moveAllNow').textContent));
    await app.keyboard.press('Escape');
    await said(/^Stopped\. 1 looked for\./);
    assert.equal(await app.textContent('#moveAllForm [type=submit]'), 'Move 1 series', 'Escape too keeps what was found');
    await app.keyboard.press('Escape'); // (pressed twice)
    assert.equal(await app.isVisible('#moveAll'), true);
    await new Promise((r) => setTimeout(r, 3500));
    assert.ok(asked <= 4, `asked ${asked} times`);
    await app.keyboard.press('Escape');
    assert.equal(await app.isVisible('#moveAll'), false);
    assert.equal(await app.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Move all series from old.example');
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('Sites → Move all: a novel and its comic share a page there, so you tick which; one deleted meanwhile, and questions with no room, are listed', async () => {
    const site = createServer((req, res) => { const n = { '/m/berserk': 'Berserk', '/m/solo': 'Solo', '/m/later': 'Later' }[req.url]; res.writeHead(n ? 200 : 404, { 'Content-Type': 'text/html' }); res.end(`<h1>${n}</h1>`); });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    t.after(() => site.close());
    const host = 'e2e-redirect.example', at = `http://${host}:${site.address().port}`;
    await library([{ id: 'TwBerserk1', name: 'Berserk' }, { id: 'TwNovel001', name: 'Solo', type: 2 }, { id: 'TwComic001', name: 'Solo', type: 1 }, { id: 'TwLater001', name: 'Later' }]);
    await app.click('#openSettings'); await app.click('#menu [data-tab=sites]');
    await app.click('#sites [aria-label="Move all series from old.example"]');
    await app.fill('#moveAllForm [name=url]', `${at}/m/berserk`); await app.click('#moveAllForm [type=submit]');
    assert.equal(await app.getAttribute('#moveAllForm [name=url]', 'readonly'), '', 'the list is of the address in the box');
    await app.waitForFunction(() => /Untick/.test(document.querySelector('#moveAllMsg').textContent));
    assert.deepEqual(await app.$$eval('#moveAllList input', (l) => l.map((x) => [x.value, x.checked, /tick the right one/.test(x.closest('label').textContent)])), [['TwBerserk1', true, false], ['TwNovel001', false, true], ['TwComic001', false, true], ['TwLater001', true, false]]);
    await sw.evaluate(() => self.shiori.handlers.removeMany({ ids: ['TwLater001'] }));
    await app.waitForTimeout(700);
    await app.check('#moveAllList input[value=TwComic001]');
    await app.click('#moveAllForm [type=submit]');
    await app.waitForFunction(() => document.querySelector('#moveAllMsg').textContent === '2 series moved.');
    assert.equal(await app.textContent('#moveAllList'), 'Look at these: 1Laterno longer in your library');
    assert.equal(await app.getAttribute('#moveAllForm [name=url]', 'readonly'), null);
    await app.click('#moveAllForm .ghost');
    assert.deepEqual([(await entry('TwNovel001')).siteId, await entry('TwComic001')], ['old.example', null]);
    // read on there before, unpinned: 20 questions have room among the notices, the others are said in the list
    await library(Array.from({ length: 22 }, (_, i) => ({ id: `TwSeen00${String(i).padStart(2, '0')}`, name: `Seen ${i}`, progress: { chap: 5, ts: 5 } })));
    const r = await sw.evaluate(async () => {
      await self.shiori.store.withLock(async () => { const lib = await self.shiori.store.loadLibrary(); lib.seen = Object.fromEntries(Array.from({ length: 22 }, (_, i) => [`arena|seen-${i}`, { chap: 15, ts: Date.now() }])); await self.shiori.store.saveLibrary(lib); });
      return self.shiori.handlers.moveMany({ items: Array.from({ length: 22 }, (_, i) => ({ id: `TwSeen00${String(i).padStart(2, '0')}`, to: { siteId: 'arena', slug: `seen-${i}`, url: `https://arenascan.com/manga/seen-${i}/` } })) });
    });
    assert.deepEqual([r.moved, r.notes.map(([id, why]) => [id, /You read ch 15 there before/.test(why)])], [22, [['TwSeen0020', true], ['TwSeen0021', true]]]);
    await sw.evaluate(() => chrome.storage.local.set({ notices: [] })); // (they would lie over the next steps' buttons)
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('Sites → Move all: a site that has a page for any title is refused; a search page is no series; one bad page is passed over, three in a row end it', async () => {
    let any = true;
    const site = createServer((req, res) => {
      const slug = /^\/manga\/([a-z-]+)\/$/.exec(req.url)?.[1], html = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/html' }); res.end(text); }, to = (x) => { res.writeHead(302, { Location: x }); res.end(); };
      const name = (slug ?? new URL(req.url, 'http://x').searchParams.get('q') ?? '').split('-').map((w) => w.slice(0, 1).toUpperCase() + w.slice(1)).join(' ');
      if (any || slug === 'berserk') return html(200, `<title>${name} - E2E Redirect</title><h1>Oops</h1>`);
      if (slug === 'to-search') return to(`/search?q=${slug}`);
      if (slug === 'sent-away') return to(`http://e2e-drop.example:${site.address().port}/official`);
      if (slug === 'still-there' || !slug) return html(200, `<title>${name} Manga - E2E Redirect</title>`);
      return slug?.startsWith('bad') ? html(503, '') : html(404, '');
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    t.after(() => site.close());
    await library(['Berserk', 'To Search', 'Sent Away', 'Still There', 'Bad One', 'Bad Two', 'Bad Three', 'Not Asked'].map((name, i) => ({ id: `MvBad0000${i}`, name, slug: `/manga/${name.toLowerCase().replace(' ', '-')}` })));
    await app.click('#openSettings'); await app.click('#menu [data-tab=sites]');
    await app.click('#sites [aria-label="Move all series from old.example"]');
    const find = async () => { await app.fill('#moveAllForm [name=url]', `http://e2e-redirect.example:${site.address().port}/manga/berserk/`); await app.click('#moveAllForm [type=submit]'); };
    const said = (re) => app.waitForFunction((x) => new RegExp(x).test(document.querySelector('#moveAllMsg').textContent), re.source, { timeout: 30_000 });
    await app.fill('#moveAllForm [name=url]', `http://e2e-redirect.example:${site.address().port}/fantasy/berserk/list?title_no=95`); await app.click('#moveAllForm [type=submit]');
    await said(/^That address has a number or an id in it/);
    await find(); await said(/shows a page for any title, also for one that doesn't exist/);
    any = false;
    await find(); await said(/^HTTP 503 from e2e-redirect\.example.*\. 1 series not looked for\. Try again later\.$/);
    const names = (sel) => app.$$eval(sel, (l) => l.map((x) => (x.querySelector('.grow') ?? x).firstChild.textContent));
    assert.deepEqual([await names('#moveAllList li:has(input)'), await names('#moveAllList li:not(:has(input))')], [['Berserk', 'Still There'], ['To Search', 'Sent Away', 'Bad One', 'Bad Two', 'Bad Three']]);
    assert.match(await app.textContent('#moveAllList li:not(:has(input))'), /another kind of page/);
    await app.waitForTimeout(700); await app.click('#moveAllForm .ghost');
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('the other computer kept, read or moved one meanwhile and has synced: Keep and Move take that in first', async () => {
    const ts = Date.now() - 5000, pair = [
      { id: 'BothArena1', siteId: 'arena', slug: 'solo-max', name: 'Solo Max', progress: { chap: 5, ts } },
      { id: 'BothVortex', siteId: 'vortex', slug: 'solo-max', name: 'Solo Max', progress: { chap: 12, ts } }];
    const names = async () => [(await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].map((e) => `${e.siteId} ${e.progress.chap}`))).join()];
    // kept there: arena. This page still shows both, and here the other one is chosen: one of them must stay
    await library(pair);
    let pc = await twoComputers();
    await app.click('#openSettings'); await app.click('#menu [data-tab=duplicates]');
    await app.click('#duplicates [data-key="keep BothVortex"]');
    await pc.keep('BothArena1', { BothArena1: 'Solo Max', BothVortex: 'Solo Max' }); await pc.push(); await pc.auto();
    await app.click('#confirm .c-ok');
    await app.waitForFunction(() => /have changed in your library/.test(document.querySelector('#dupMsg').textContent));
    await app.waitForFunction(() => document.activeElement.id === 'duplicates'); // (the list is drawn again without them)
    await pc.both();
    assert.deepEqual([await names(), [...(await pc.there.loadLibrary()).entries.keys()]], [['arena 12'], ['BothArena1']]);
    // read on there: the chapter comes along on a move
    await library(pair.slice(0, 1));
    pc = await twoComputers();
    await pc.read('BothArena1', 33); await pc.push(); await pc.auto();
    await sw.evaluate(() => self.shiori.handlers.moveMany({ items: [{ id: 'BothArena1', to: { siteId: 'asura', slug: 'solo-max', url: 'https://asurascans.com/comics/solo-max' } }] }));
    assert.deepEqual(await names(), ['asura 33']);
    await sw.evaluate(() => self.shiori.store.setConfig({ autoSync: false }));
  });

  await t.test('Select: a tag goes off by the name it was added with; words for one; the focus and the last row stay reachable', async () => {
    await library(Array.from({ length: 30 }, (_, i) => ({ id: `PickMore${String(i).padStart(2, '0')}`, name: `Pick ${i}`, folder: i ? 1 : 2 })));
    await app.click('#folderTabs button[data-folder="2"]');
    await app.click('#pick'); await app.click(tile('PickMore00'));
    const did = (re) => app.waitForFunction((s) => new RegExp(s).test(document.querySelector('#pickMsg').textContent), re.source);
    await app.fill('#pickBar [name=tag]', 'sci-fi');
    await app.click('[data-do=addTag]'); await did(/^1 series tagged/);
    assert.deepEqual((await entry('PickMore00')).tags, ['Science Fiction']);
    await app.click('[data-do=removeTag]'); await did(/^1 series no longer tagged/);
    assert.deepEqual((await entry('PickMore00')).tags, []);
    // a folder named meanwhile (a sync) can be chosen
    await sw.evaluate(() => self.shiori.store.withLock(async () => { const lib = await self.shiori.store.loadLibrary(); lib.labels = { ...lib.labels, folder: { ...lib.labels.folder, 77: { name: 'Named later', ts: Date.now() } } }; await self.shiori.store.saveLibrary(lib); }));
    await app.waitForFunction(() => [...document.querySelectorAll('#pickBar [name=folder] option')].some((o) => o.textContent === 'Named later'));
    // its last series leaves this folder: the button is off, the focus stays in the bar
    await app.selectOption('#pickBar [name=folder]', '1');
    await app.focus('[data-do=move]'); await app.keyboard.press('Enter'); await did(/^1 series moved to/);
    await app.waitForFunction(() => document.activeElement.id === 'pickAll'); // (once the list is drawn again, just after the message)
    await app.click('#folderTabs button[data-folder=""]');
    await app.click(tile('PickMore00')); await app.click('[data-do=delete]');
    assert.match(await app.textContent('#confirm .c-body'), /^It waits 30 days/);
    await app.click('#confirm button[value=cancel]');
    // narrow, as rows: the last one can scroll clear of the bar, and the keyboard never goes to one behind it
    await app.click('#viewList');
    await app.setViewportSize({ width: 400, height: 800 });
    await app.waitForFunction(() => document.documentElement.style.getPropertyValue('--pickbar') === `${document.querySelector('#pickBar').offsetHeight}px`); // the bar is higher now: known a frame later
    const behind = () => app.evaluate(() => { const t = document.activeElement.closest('.tile') ?? document.querySelector('#grid .tile:last-child'); return Math.round(t.getBoundingClientRect().bottom - document.querySelector('#pickBar').getBoundingClientRect().top); });
    await app.focus('#pickDone');
    for (let i = 0; i < 20; i++) { await app.keyboard.press('Tab'); assert.ok(await behind() <= 0, `row ${i} is ${await behind()} px behind the bar`); }
    await app.evaluate(() => { document.activeElement.blur(); scrollTo(0, document.body.scrollHeight); });
    assert.ok(await behind() <= 0, 'the last row');
    await app.click('#pickDone'); await app.click('#viewGrid');
    await app.setViewportSize({ width: 1280, height: 720 });
  });

  await t.test('long names and narrow windows: nothing is wider than the page; a refused number goes back; 0 is no chapter to go back to', async () => {
    const long = 'Verylongname'.repeat(17), wide = () => app.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await library([{ id: 'LongName01', name: long }, { id: 'LongName02', name: long, slug: '/manga/other' }, { id: 'StartOver1', siteId: 'arena', slug: 'start-over', progress: { chap: 0, ts: 5 }, latest: { chap: 41, ts: 5 } }]);
    await app.click(tile('StartOver1'));
    assert.deepEqual(await app.$$eval('#edit .ed-links a', (l) => l.map((a) => a.textContent)), ['Open series']);
    await app.keyboard.press('Escape');
    await app.setViewportSize({ width: 400, height: 800 });
    for (const tab of ['duplicates', 'sites', 'prefs']) { await app.click('#openSettings'); await app.click(`#menu [data-tab=${tab}]`); await app.waitForTimeout(100); assert.ok(await wide() <= 0, `${tab}: ${await wide()} px too wide`); }
    await app.fill('#prefs [name=unreadMin]', '5'); await app.keyboard.press('Tab');
    await app.waitForFunction(() => document.querySelector('#prefsMsg').textContent === 'Saved.');
    await app.fill('#prefs [name=unreadMin]', '0'); await app.keyboard.press('Tab');
    assert.match(await app.textContent('#prefsMsg'), /^Not saved/);
    assert.equal(await app.inputValue('#prefs [name=unreadMin]'), '5');
    await sw.evaluate(() => self.shiori.store.setConfig({ unreadMin: 1 }));
    await app.setViewportSize({ width: 1280, height: 720 });
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('the series window: a cover or a move that takes long does not touch the window you opened meanwhile', async () => {
    await library([{ id: 'SlowOne001', name: 'Slow One' }, { id: 'OtherWin01', name: 'Other Window', slug: '/manga/other-window' }]);
    const real = await sw.evaluate(() => { // both answer when the test says so
      const { handlers: H } = self.shiori; self.e2eReal = { findCover: H.findCover, move: H.move };
      self.e2eGo = {}; for (const k of ['findCover', 'move']) H[k] = () => new Promise((r) => { self.e2eGo[k] = r; });
      return true;
    });
    assert.ok(real);
    const answer = (k, r) => sw.evaluate(([k, r]) => self.e2eGo[k](r), [k, r]);
    const asked = async (k) => { for (let i = 0; i < 50 && !await sw.evaluate((x) => !!self.e2eGo[x], k); i++) await new Promise((r) => setTimeout(r, 50)); };
    const title = () => app.textContent('#edTitle');
    const open = async (id) => { await app.click(tile(id)); await app.waitForSelector('dialog#edit[open]'); await app.click('#edit .edit-toggle'); };
    try {
      // the cover of the one you closed is not shown on the other
      await open('SlowOne001');
      await app.click('#edit button:has-text("Find cover")'); await asked('findCover');
      await app.keyboard.press('Escape');
      await open('OtherWin01');
      await answer('findCover', { key: 'local:1:0123456789abcdef0123456789abcdef.webp' });
      await app.waitForTimeout(400);
      assert.deepEqual([await title(), await app.$$eval('#edit .ed-cover img', (l) => l.length)], ['Other Window', 0]);
      await app.keyboard.press('Escape');
      // a move: said while it is on its way, asked once, and the window opened meanwhile keeps your edits
      await open('SlowOne001');
      await app.click('#edit .move-open');
      await app.fill('#edit .move-panel input', 'https://new.example/manga/slow-one');
      await app.click('#edit .move-panel button:has-text("Move")'); await asked('move');
      assert.match(await app.textContent('#edit .ed-foot [role=status]'), /^Moving…/);
      await sw.evaluate(() => { self.e2eFirst = self.e2eGo.move; });
      await app.press('#edit .move-panel input', 'Enter');
      assert.equal(await sw.evaluate(() => self.e2eGo.move === self.e2eFirst), true, 'pressed again: not asked twice');
      await app.keyboard.press('Escape'); await app.keyboard.press('Escape'); // (the address counts as an edit: asks once)
      await open('OtherWin01');
      await app.fill('#edit input[type=text] >> nth=0', 'Half typed');
      await answer('move', { id: 'SlowOne001', siteId: 'new.example' });
      await app.waitForTimeout(400);
      assert.equal(await app.isVisible('dialog#edit'), true);
      assert.deepEqual([await title(), await app.$$eval('#edit input[type=text]', (l) => l.some((x) => x.value === 'Half typed'))], ['Other Window', true]);
      await app.keyboard.press('Escape'); await app.keyboard.press('Escape');
      // the same series opened again meanwhile: the moved one is shown; with something typed in it, that stays, and Save says why it can't
      const id = (n) => sw.evaluate(async (n) => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.name === n)?.id, n);
      const moveSlow = async (to) => {
        await sw.evaluate(() => { self.shiori.handlers.move = (m) => new Promise((r) => { self.e2eGo.move = r; }).then(() => self.shiori.handlers.moveMany({ items: [{ id: m.id, to: self.e2eTo }] })).then(async () => ({ id: [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.name === 'Slow One').id })); });
        await sw.evaluate((to) => { self.e2eGo.move = null; self.e2eTo = to; }, to);
        const from = await id('Slow One');
        await open(from);
        await app.click('#edit .move-open'); await app.fill('#edit .move-panel input', to.url); await app.press('#edit .move-panel input', 'Enter'); await asked('move');
        await app.keyboard.press('Escape'); await app.keyboard.press('Escape');
        await open(from);
        return from;
      };
      await moveSlow({ siteId: 'new.example', slug: '/manga/slow-one', url: 'https://new.example/manga/slow-one' });
      await answer('move');
      await app.waitForFunction(() => /new\.example/.test(document.querySelector('#edit .site-bar').textContent));
      await app.keyboard.press('Escape');
      await moveSlow({ siteId: 'third.example', slug: '/manga/slow-one', url: 'https://third.example/manga/slow-one' });
      const chapter = '#edit fieldset >> nth=0 >> input >> nth=0';
      await app.fill(chapter, '12');
      await answer('move');
      await app.waitForFunction(() => /third\.example/.test(document.querySelector('#grid').textContent));
      assert.equal(await app.inputValue(chapter), '12');
      await app.click('#edit button[type=submit]');
      await app.waitForFunction(() => /no longer in your library/.test(document.querySelector('#edit .ed-foot [role=status]').textContent));
      assert.equal(await app.isVisible('dialog#edit'), true, 'not closed as if it were saved');
    } finally {
      await sw.evaluate(() => Object.assign(self.shiori.handlers, self.e2eReal));
      await app.goto(`${base}/src/app/app.html`);
    }
  });

  await t.test('a change in another tab (a chapter read, a sync): the page keeps its place, and the open window shows it with its message and focus', async () => {
    await library(Array.from({ length: 300 }, (_, i) => ({ id: `Many${String(i).padStart(6, '0')}`, name: `Many ${String(i).padStart(3, '0')} ${'long name '.repeat(i % 7)}`, progress: { chap: 5, ts: 1 }, latest: { chap: 9, ts: 1 } })));
    const read = (id, chap) => sw.evaluate(([id, chap]) => self.shiori.handlers.setProgress({ id, chap, manual: true }), [id, chap]);
    const top = () => app.evaluate(() => { const t = [...document.querySelectorAll('#grid .tile')].find((x) => x.getBoundingClientRect().bottom > 0); return [t.dataset.id, Math.round(t.getBoundingClientRect().top)]; });
    await app.mouse.move(640, 500);
    for (let i = 0; i < 12; i++) { await app.mouse.wheel(0, 500); await app.waitForTimeout(40); }
    await app.waitForTimeout(200);
    const was = await top();
    assert.ok(was[0] > 'Many000060', `scrolled down: ${was}`);
    await read('Many000001', 6);
    await app.waitForFunction(() => /Read 6 \/ 9/.test(document.querySelector('#grid .tile[data-id=Many000001]').textContent));
    await app.waitForTimeout(300);
    const now = await top();
    assert.equal(now[0], was[0]); assert.ok(Math.abs(now[1] - was[1]) <= 2, `${was} -> ${now}`);
    // the window of a series that is read on meanwhile
    const id = now[0].replace(/\d+$/, (n) => String(Number(n) + 14).padStart(n.length, '0'));
    await app.click(tile(id));
    await app.focus('#edit .edit-toggle');
    await app.evaluate(() => { document.querySelector('#edit .ed-foot [role=status]').textContent = 'No new chapters.'; });
    await read(id, 7);
    await app.waitForFunction(() => document.querySelector('#edit .num.big').textContent === '7');
    assert.deepEqual(await app.evaluate(() => [document.activeElement.textContent, document.querySelector('#edit .ed-foot [role=status]').textContent]), ['Edit details', 'No new chapters.']);
    await app.click('#edit .edit-toggle');
    assert.equal(await app.inputValue('#edit fieldset >> nth=0 >> input >> nth=0'), '7');
    // while you edit, nothing changes under your hands
    await app.fill('#edit label:has-text("Score") input', '8');
    await read(id, 8);
    await app.waitForFunction((id) => /Read 8 \/ 9/.test(document.querySelector(`#grid .tile[data-id=${id}]`).textContent), id);
    assert.equal(await app.inputValue('#edit label:has-text("Score") input'), '8');
    // closed: the keyboard is on its tile again, though the library was drawn again meanwhile
    await app.keyboard.press('Escape');
    await app.fill('#edit label:has-text("Score") input', '6'); // typed on after the warning: asked again
    await app.keyboard.press('Escape');
    assert.equal(await app.isVisible('dialog#edit'), true);
    await app.keyboard.press('Escape');
    assert.equal(await app.isVisible('dialog#edit'), false);
    await app.waitForFunction((id) => document.activeElement.dataset.id === id, id);
  });

  await t.test('the series window: a selection dragged out of it or a double click on the tile does not close it; Move does not erase a half-typed score; short screens reach every button', async () => {
    await library([{ id: 'DragOut001', name: 'Drag Out', score: 9 }, { id: 'OtherWin02', name: 'Other', slug: '/manga/other' }]);
    const box = async (sel) => { const b = await app.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    await app.click(tile('DragOut001'));
    await app.waitForTimeout(200);
    await app.mouse.move(...await box('#edTitle')); await app.mouse.down(); await app.mouse.move(5, 300, { steps: 5 }); await app.mouse.up();
    assert.equal(await app.isVisible('dialog#edit'), true, 'dragged out');
    await app.mouse.click(5, 300);
    assert.equal(await app.isVisible('dialog#edit'), false, 'a click outside closes it');
    const [x] = await box(tile('DragOut001')), y = (await app.locator(tile('DragOut001')).boundingBox()).y + 20;
    await app.mouse.dblclick(x, y);
    await app.waitForTimeout(200);
    assert.equal(await app.isVisible('dialog#edit'), true, 'double click');
    // "e" alone is no number: the browser gives an empty value for it
    await app.click('#edit .edit-toggle');
    const score = app.locator('#edit label:has-text("Score") input');
    await score.focus(); await app.keyboard.press('Control+A'); await app.keyboard.type('1e');
    await app.click('#edit .move-open'); await app.fill('#edit .move-panel input', 'https://new.example/manga/drag-out');
    await app.click('#edit .move-panel button:has-text("Move")');
    await app.waitForTimeout(300);
    assert.equal((await entry('DragOut001'))?.score, 9);
    await app.keyboard.press('Escape'); await app.keyboard.press('Escape');
    // a Save that takes long does not close the window you opened meanwhile
    await app.click(tile('DragOut001')); await app.click('#edit .edit-toggle');
    await sw.evaluate(() => { const H = self.shiori.handlers, real = H.edit; H.edit = (m) => new Promise((r) => { self.e2eSave = r; }).then(() => { H.edit = real; return real(m); }); });
    await score.fill('7'); await app.click('#edit button[type=submit]');
    await app.keyboard.press('Escape'); await app.keyboard.press('Escape');
    await app.click(tile('OtherWin02'));
    await sw.evaluate(() => self.e2eSave());
    for (let i = 0; i < 40 && (await entry('DragOut001')).score !== 7; i++) await app.waitForTimeout(50);
    await app.waitForTimeout(400);
    assert.deepEqual([await app.isVisible('dialog#edit'), await app.textContent('#edTitle')], [true, 'Other']);
    // 1366x768 at 200% zoom
    await app.setViewportSize({ width: 683, height: 330 });
    await app.click('#edit .edit-toggle');
    await app.locator('#edit button[type=submit]').scrollIntoViewIfNeeded();
    const b = await app.locator('#edit button[type=submit]').boundingBox(), d = await app.locator('dialog#edit').boundingBox();
    assert.ok(b.y >= d.y && b.y + b.height <= d.y + d.height && d.y + d.height <= 330, JSON.stringify([b, d]));
    await app.setViewportSize({ width: 1280, height: 720 });
    await app.keyboard.press('Escape');
  });

  await t.test('the series window: a Move that fails after it saved your other edits: put back and saved, they are back', async () => {
    const ts = Date.now() - 5000, now = async () => { const e = await entry('MoveFail01'); return [e.folder, e.progress.chap, e.latest.chap]; };
    await library([{ id: 'MoveFail01', name: 'Mover', progress: { chap: 5, ts }, latest: { chap: 9, ts } }]);
    await ctx.route('https://gone.example/**', (r) => r.fulfill({ status: 404, contentType: 'text/html', body: 'gone' }));
    try {
      await app.click(tile('MoveFail01')); await app.click('#edit .edit-toggle');
      const folder = app.locator('#edit label:has-text("Folder") select'), read = app.locator('#edit label:has-text("Progress (chapter)") input'), latest = app.locator('#edit label:has-text("Latest") input');
      await folder.selectOption('5'); await read.fill('2'); await latest.fill('8');
      await app.click('#edit .move-open'); await app.fill('#edit .move-panel input', 'https://gone.example/manga/mover');
      await app.locator('#edit .move-panel button', { hasText: 'Move' }).click();
      await app.waitForFunction(() => /doesn't exist/.test(document.querySelector('#edit .ed-foot [role=status]').textContent));
      assert.deepEqual(await now(), [5, 2, 8]);
      await app.locator('#edit .move-panel button', { hasText: 'Cancel' }).click();
      assert.equal(await app.evaluate(() => document.querySelector('#edit').isDirty()), false, 'saved: nothing to lose');
      await folder.selectOption('1'); await read.fill('5'); await latest.fill('9');
      await app.click('#edit button[type=submit]'); await app.waitForSelector('dialog#edit[open]', { state: 'detached' });
      assert.deepEqual(await now(), [1, 5, 9]);
    } finally { await ctx.unroute('https://gone.example/**'); }
  });

  await t.test('Import: a library that changed since the dry run says so, imports nothing yet and shows the new dry run', async () => {
    await library([{ id: 'PlanChang1', name: 'One', progress: { chap: 5, ts: Date.now() - 5000 } }]);
    await app.evaluate(() => document.querySelector('#menu [data-tab=io]').click());
    await app.check('input[name=source][value=csv]');
    await app.setInputFiles('#file', { name: 'two.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Address,Chapter\nTwo,https://old.example/manga/two,3\nOne,https://old.example/manga/planchang1,7\n') });
    const merge = () => app.locator('#summary button', { hasText: /^Merge/ });
    await merge().filter({ hasText: 'Merge 2 changes' }).waitFor();
    await sw.evaluate(() => self.shiori.handlers.setProgress({ id: 'PlanChang1', chap: 8, manual: false }));
    await merge().click();
    await merge().filter({ hasText: 'Merge 1 change' }).waitFor();
    await app.waitForFunction(() => /^Nothing is imported yet: your library changed/.test(document.querySelector('#summary').textContent));
    assert.equal(await sw.evaluate(async () => (await self.shiori.store.loadLibrary()).entries.size), 1);
    await merge().click();
    await app.waitForFunction(() => document.querySelector('#summary').textContent === 'Imported. Library now has 2 entries.');
    await app.check('input[name=source][value=shiori]');
  });

  await t.test('the series window: a wrong latest chapter is put right in Edit details; the +N goes, on the other computer too', async () => {
    const ts = Date.now() - 5000;
    await library([{ id: 'WrongTop01', siteId: 'arena', slug: 'wrong-top', progress: { chap: 123, ts }, next: { chap: 1223, ts }, latest: { chap: 1223, ts } }]);
    const pc = await twoComputers();
    await app.click(tile('WrongTop01'));
    assert.match(await app.textContent('#edit .ed-head'), /\+1100/);
    await app.click('#edit .edit-toggle');
    const latest = app.getByLabel('Latest chapter');
    await latest.fill('');
    await app.click('#edit button[type=submit]');
    await app.waitForFunction(() => /Latest chapter must be a chapter number/.test(document.querySelector('#edit .ed-foot').textContent));
    await latest.fill('123');
    await app.click('#edit button[type=submit]');
    await app.waitForSelector('dialog#edit', { state: 'hidden' });
    await app.waitForFunction((s) => !document.querySelector(s).querySelector('.badge'), tile('WrongTop01'));
    await pc.both();
    assert.equal((await pc.there.getEntry('WrongTop01')).latest.chap, 123);
    await app.click(tile('WrongTop01'));
    assert.deepEqual(await app.$$eval('#edit .ed-links a', (l) => l.map((a) => a.textContent)), ['Back to ch 123', 'Open series']);
    await app.keyboard.press('Escape');
  });

  await t.test('notices: a site and a sync that stopped working open the page that says more; a series in Hiatus goes to Reading; the popup counts failed checks', async () => {
    const ts = Date.now() - 5000, since = Date.now() - 5 * 864e5;
    await library([{ id: 'FireSerie1', siteId: 'mangafire', slug: 'one-piece.dkw', progress: { chap: 1, ts } }, { id: 'HiatusOn01', name: 'On <b>Break</b>', folder: 2, progress: { chap: 50, ts }, latest: { chap: 51, ts } }, { id: 'CheckBad01', siteId: 'arena', progress: { chap: 1, ts }, latest: { chap: 1, ts } }]);
    // a site whose chapters Shiori can't list: said so, not "No new chapters."
    await app.click(tile('FireSerie1'));
    await app.click('#edit button:has-text("Check releases")');
    await app.waitForFunction(() => /Shiori can't check this site for new chapters/.test(document.querySelector('#edit').textContent));
    await app.keyboard.press('Escape');
    await app.click('#openSettings'); await app.click('#menu [data-tab=sites]');
    await app.waitForFunction(() => /MangaFire[^]*No checks[^]*Shiori can't check this site/.test(document.querySelector('#tab-sites').textContent));
    // back once the page shows them: a button is there already, of the notices before
    const say = async (list) => {
      const nids = await sw.evaluate(async (l) => { await chrome.storage.local.set({ notices: [] }); await self.shiori.addNotices(l); return (await chrome.storage.local.get('notices')).notices.map((n) => n.nid).join(); }, list);
      await app.waitForFunction((x) => [...document.querySelectorAll('#notices .notice')].map((n) => n.dataset.nid).join() === x, nids);
    };
    const button = '#notices .notice button:not(.x)';
    await say([{ kind: 'quiet', id: 'arena', name: 'Arena Scans', why: 'layout', since, series: 1 }]);
    const [box, bar] = await app.$$eval('#notices, .toolbar, #tab-sites', (l) => l.filter((x) => x.offsetHeight).map((x) => x.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom })));
    assert.ok(box.bottom <= bar.top, 'above the page, not over its buttons');
    assert.match(await app.textContent('#notices'), /Arena Scans: checks for new chapters fail.*None has worked for 5 days: the site shows no chapter list.*your 1 series there.*Open Sites/);
    await app.click(button);
    await app.waitForSelector('#tab-sites:not([hidden])');
    // a bot check: the way past it is named only where a tab can help
    await say([{ kind: 'quiet', id: 'comix', name: 'Comix', why: 'blocked', tab: true, since, series: 1 }, { kind: 'quiet', id: 'asura', name: 'Asura', why: 'blocked', since, series: 1 }]);
    assert.deepEqual(await app.$$eval('#notices .notice', (l) => l.map((n) => /Open the site/.test(n.textContent))), [true, false]);
    await say([{ kind: 'sync', since, error: 'HTTP 507' }]);
    assert.match(await app.textContent('#notices'), /Sync does not work.*failed for 5 days.*HTTP 507.*Open Sync settings/);
    await app.click(button);
    await app.waitForSelector('#tab-settings:not([hidden])');
    await app.click('#folderTabs button[data-folder=""]');
    await say([{ kind: 'hiatus', ids: ['HiatusOn01', 'NotHere001'] }]);
    assert.match(await app.textContent('#notices'), /New chapters of a series in Hiatus.*On <b>Break<\/b>: ch 51, you are on 50.*Move to Reading/);
    await app.click(button);
    await app.waitForFunction((s) => document.querySelector(s).querySelector('.folder').textContent === 'Reading', tile('HiatusOn01'));
    assert.equal(await app.$$eval('#notices .notice', (l) => l.length), 0);
    await sw.evaluate(async () => { await self.shiori.store.setConfig({ releaseChecks: true }); await chrome.storage.local.set({ relerr: { CheckBad01: { at: Date.now(), error: 'HTTP 500' } } }); });
    const pop = await ctx.newPage();
    await pop.goto(`${base}/src/popup/popup.html`);
    await pop.waitForFunction(() => /1 series could not be checked for new chapters/.test(document.querySelector('#unread').textContent));
    await pop.close();
    await sw.evaluate(async () => { await self.shiori.store.setConfig({ releaseChecks: false }); await chrome.storage.local.set({ relerr: {} }); });
  });

  await t.test('Import: a backup in your cloud brings back a series deleted for good; reading since stays; a name that is no backup is refused', async () => {
    const ts = Date.now() - 5000;
    await library([{ id: 'GoneByAcc1', progress: { chap: 7, ts } }, { id: 'StaysHere1', progress: { chap: 3, ts } }]);
    await sw.evaluate(() => self.shiori.store.setSyncState({ snapDay: new Date().toISOString().slice(0, 10) })); // today's copy is on another server
    const pc = await twoComputers();
    await app.click('#openSettings'); await app.click('#menu [data-tab=io]');
    await app.reload(); await app.waitForSelector('#cloud:not([hidden])'); // (sync is set up now)
    await app.click('#cloudOpen');
    await app.waitForFunction(() => /None yet/.test(document.querySelector('#cloudMsg').textContent));
    await sw.evaluate(async () => {
      const { handlers } = self.shiori;
      await handlers.setProgress({ id: 'StaysHere1', chap: 4, manual: true });
      await handlers.remove({ id: 'GoneByAcc1' });
      await handlers.purgeTrash({ id: 'GoneByAcc1' });
    });
    await pc.both();
    assert.ok(!(await pc.there.getEntry('GoneByAcc1')));
    dav.files.set('Shiori/backups/library-2020-01-02T03-04-05-678-before-import.json', dav.files.get('Shiori/library.json'));
    dav.files.set('Shiori/backups/notes.txt', dav.files.get('Shiori/library.json'));
    await app.click('#cloudOpen');
    await app.waitForSelector('#cloudPick:not([hidden])');
    const options = await app.$$eval('#cloudList option', (l) => l.map((o) => [o.value, o.textContent]));
    assert.equal(options.length, 3, JSON.stringify(options));
    assert.match(options[2][1], /2020.*, before an import \(\d+ KB\)/);
    // one that can't be downloaded is not left picked; a new list, or a file dropped on the box, lets go of the one picked
    const real = dav.fetch, pickedOne = () => app.waitForFunction(() => /Server snapshot/.test(document.querySelector('#summary').textContent));
    dav.fetch = async (url, init) => (init.method === 'GET' ? new Response('', { status: 503 }) : real(url, init));
    await app.selectOption('#cloudList', options[1][0]);
    await app.waitForFunction(() => /503/.test(document.querySelector('#cloudMsg').textContent) && !document.querySelector('#cloudList').value);
    dav.fetch = real;
    await app.selectOption('#cloudList', options[1][0]); await pickedOne();
    await app.focus('#cloudOpen'); await app.keyboard.press('Enter');
    await app.waitForFunction(() => !document.querySelector('#summary').textContent && !document.querySelector('#cloudMsg').textContent);
    assert.equal(await app.evaluate(() => document.activeElement.id), 'cloudOpen');
    await app.selectOption('#cloudList', options[1][0]); await pickedOne();
    await app.evaluate(() => { const d = new DataTransfer(); d.items.add(new File(['{}'], 'x.json')); const f = document.querySelector('#file'); f.files = d.files; f.dispatchEvent(new Event('change')); });
    await app.waitForFunction(() => /Cannot import/.test(document.querySelector('#summary').textContent));
    assert.equal(await app.inputValue('#cloudList'), '');
    await app.setViewportSize({ width: 360, height: 700 });
    assert.ok(await app.evaluate(() => document.documentElement.scrollWidth) <= 360, 'nothing is wider than a narrow window');
    await app.setViewportSize({ width: 1280, height: 720 });
    await app.check('input[name=mode][value=replace]');
    await app.selectOption('#cloudList', options[1][0]);
    await app.waitForFunction(() => /Server snapshot/.test(document.querySelector('#summary').textContent));
    assert.match(await app.textContent('#summary'), /Restored \(were deleted\)1/);
    assert.equal(await sw.evaluate(async () => (await self.shiori.store.loadLibrary()).entries.size), 1, 'nothing yet');
    await app.click('#summary button');
    await app.waitForSelector('#summary .ok-text');
    assert.equal(await app.inputValue('#cloudList'), '', 'the same one is not offered again by switching Merge/Replace');
    await pc.both();
    assert.equal((await pc.there.getEntry('GoneByAcc1')).progress.chap, 7);
    assert.equal((await pc.there.getEntry('StaysHere1')).progress.chap, 4);
    const no = await sw.evaluate(() => Promise.all(['../library.json', 'library-2020-01-03.json'].map((name) => self.shiori.handlers.cloudBackup({ name }).then(() => 'read', (e) => e.message))));
    assert.match(no[0], /Not a backup/); assert.match(no[1], /not on your server any more/);
    await app.check('input[name=mode][value=merge]');
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('a folder whose last series left it shows the whole library; an empty import file is refused in words; no server, no "Sync error"', async () => {
    await library([{ id: 'LastOne001', name: 'Last One', folder: 78 }, { id: 'StaysHere1', name: 'Stays' }]);
    await app.click('#folderTabs button[data-folder="78"]');
    await sw.evaluate(() => self.shiori.handlers.edit({ id: 'LastOne001', patch: { folder: 1 } }));
    await app.waitForFunction(() => document.querySelectorAll('#grid .tile').length === 2);
    assert.equal(await app.getAttribute('#folderTabs .tab.on', 'data-folder'), '');
    await app.focus('#folderTabs button[data-folder="1"]');
    await sw.evaluate(() => self.shiori.handlers.edit({ id: 'LastOne001', patch: { name: 'Renamed' } }));
    await app.waitForFunction(() => /Renamed/.test(document.querySelector('#grid').textContent));
    assert.equal(await app.evaluate(() => document.activeElement.dataset.folder), '1');
    await app.click('#openSettings'); await app.click('#menu [data-tab=io]');
    await app.setInputFiles('#tab-io input[type=file]', { name: 'empty.json', mimeType: 'application/json', buffer: Buffer.alloc(0) });
    await app.waitForFunction(() => /Cannot import/.test(document.querySelector('#summary').textContent));
    await twoComputers(); // (a server is set up here)
    await sw.evaluate(() => self.shiori.store.setSyncState({ lastError: 'made up', lastAttempt: Date.now() + 1e6 }));
    await app.goto(`${base}/src/app/app.html`);
    await app.waitForFunction(() => document.querySelector('#sync').textContent === 'Sync error');
    await app.click('#openSettings'); await app.click('#menu [data-tab=settings]');
    await app.fill('#settings [name=davUrl]', ''); await app.click('#settings button[type=submit]');
    await app.waitForFunction(() => document.querySelector('#settingsMsg').textContent === 'Saved.');
    await app.waitForFunction(() => document.querySelector('#sync').textContent === 'Sync not set up');
    assert.equal(await sw.evaluate(() => self.shiori.store.getToken()), '', 'no server: its password is not kept either');
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('the popup: Set pressed twice shows the series once', async () => {
    await library([{ id: 'PopTwice01', name: 'Pop Twice', slug: '/manga/pop-twice', progress: { chap: 3, ts: 1 } }]);
    await ctx.route('https://old.example/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Pop Twice</title>' }));
    const site = await ctx.newPage(), pop = await ctx.newPage();
    try {
      await site.goto('https://old.example/manga/pop-twice');
      const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://old.example/*' }))[0].id);
      await pop.goto(`${base}/src/popup/popup.html?tab=${tabId}`);
      await pop.fill('#current input.chap', '4');
      await pop.evaluate(() => { const f = document.querySelector('#current form'); f.requestSubmit(); f.requestSubmit(); });
      await pop.waitForFunction(() => /Read 4/.test(document.querySelector('#current').textContent));
      await pop.waitForTimeout(400);
      assert.equal(await pop.locator('#current .title').count(), 1);
    } finally { await site.close(); await pop.close(); await ctx.unroute('https://old.example/**'); }
  });

  await t.test('a double click on a notice or in the Trash does not press the button that slides under it; the open popup shows a chapter that counts', async () => {
    const ts = Date.now() - 5000, ids = ['DoubleClk1', 'DoubleClk2', 'DoubleClk3'];
    await library(ids.map((id) => ({ id, progress: { chap: 10, ts }, latest: { chap: 90, ts } })));
    // until nothing on the page has changed for 0.6 s: it is drawn again 0.3 s after a change, and a button replaced just then has no place
    const quiet = () => app.evaluate(() => new Promise((res) => {
      let t; const o = new MutationObserver(() => wait()), wait = () => { clearTimeout(t); t = setTimeout(() => { o.disconnect(); res(); }, 600); };
      o.observe(document.body, { childList: true, subtree: true }); wait();
    }));
    const twice = async (sel) => { await quiet(); const b = await app.locator(sel).first().boundingBox(); await app.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { clickCount: 2, delay: 80 }); await quiet(); };
    await sw.evaluate(async (l) => { await chrome.storage.local.set({ notices: [] }); await self.shiori.addNotices(l.map((id) => ({ kind: 'restored', id, name: id }))); }, ids);
    await app.waitForFunction(() => document.querySelectorAll('#notices .notice').length === 3);
    await twice('#notices .notice button.x');
    assert.equal(await app.locator('#notices .notice').count(), 2);
    await sw.evaluate(async (l) => { await chrome.storage.local.set({ notices: [] }); await self.shiori.handlers.removeMany({ ids: l }); }, ids);
    await app.evaluate(() => document.querySelector('#menu [data-tab=trash]').click());
    await app.waitForFunction(() => document.querySelectorAll('.trash-item').length === 3);
    await twice('.trash-item button');
    assert.equal(await app.locator('.trash-item').count(), 2);

    await library([{ id: 'PopLive001', name: 'Pop Live', slug: '/manga/pop-live', progress: { chap: 3, ts }, latest: { chap: 9, ts } }]);
    await ctx.route('https://old.example/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Pop Live</title>' }));
    const site = await ctx.newPage(), pop = await ctx.newPage(), says = (n) => pop.waitForFunction((n) => document.querySelector('#current').textContent.includes(`Read ${n} `), n);
    try {
      await site.goto('https://old.example/manga/pop-live');
      const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://old.example/*' }))[0].id), read = (chap) => sw.evaluate((c) => self.shiori.handlers.setProgress({ id: 'PopLive001', chap: c, manual: true }), chap);
      await pop.goto(`${base}/src/popup/popup.html?tab=${tabId}`);
      await says(3); await read(4); await says(4);
      await pop.fill('#current input.chap', '7'); await read(5); await pop.waitForTimeout(300); // what you typed stays
      assert.equal(await pop.inputValue('#current input.chap'), '7');
    } finally { await site.close(); await pop.close(); await ctx.unroute('https://old.example/**'); }
  });

  await t.test('typed settings outlive Sync now and another tab; pages open at their top, and the library where you left it', async () => {
    await library(Array.from({ length: 80 }, (_, i) => ({ id: `ScrollMe${String(i).padStart(2, '0')}` })));
    const to = (tab) => app.evaluate((t) => document.querySelector(t ? `#menu [data-tab=${t}]` : '#folderTabs button[data-folder=""]').click(), tab), f = (n) => `#settings [name=${n}]`;
    await app.evaluate(() => scrollTo(0, 900));
    await to('settings');
    assert.equal(await app.evaluate(() => scrollY), 0);
    await app.waitForTimeout(200);
    await app.fill(f('davUrl'), 'https://typed.example/dav/'); await app.fill(f('token'), 'abcd');
    await app.click('#syncNow'); await app.waitForTimeout(300);
    await to(''); assert.equal(await app.evaluate(() => scrollY), 900);
    await to('settings'); await app.waitForTimeout(300);
    assert.deepEqual([await app.inputValue(f('davUrl')), await app.inputValue(f('token'))], ['https://typed.example/dav/', 'abcd']);
    // Save sends the boxes you changed: another library page's stay
    await app.reload(); await app.waitForFunction(() => document.querySelector('#settings [name=davUrl]').value !== 'https://typed.example/dav/' && !document.querySelector('#tab-settings').hidden);
    await app.waitForTimeout(300);
    await sw.evaluate(() => self.shiori.store.setConfig({ davUrl: '', releaseChecks: true })); await app.fill(f('davUrl'), '');
    await app.click(f('autoSync')); await app.click('#settings button[type=submit]');
    await app.waitForFunction(() => /Saved/.test(document.querySelector('#settingsMsg').textContent));
    assert.equal(await sw.evaluate(async () => (await self.shiori.store.getConfig()).releaseChecks), true);
    await sw.evaluate(() => self.shiori.store.setConfig({ releaseChecks: false, autoSync: false }));
  });

  await t.test('the series window: a wrong year, a tag without a letter and an address you did not Move to are told, not dropped; a cancelled picker is no Escape', async () => {
    const startTs = Date.UTC(2024, 0, 5, 12);
    await library([{ id: 'EditTold01', startTs }]);
    await app.click(tile('EditTold01')); await app.click('#edit button:has-text("Edit details")');
    const field = (label) => app.locator('#edit label').filter({ hasText: label }).locator('input').first(), save = () => app.click('#edit button[type=submit]'), msg = () => app.textContent('#edit .ed-foot [role=status]');
    await field('Add a tag').fill('18+'); await save(); await app.waitForTimeout(200);
    assert.match(await msg(), /needs a letter/); await field('Add a tag').fill('');
    await app.click('#edit .move-open'); await app.fill('#edit .move-panel input', 'https://vortexscans.org/series/new-home'); await save(); await app.waitForTimeout(200);
    assert.match(await msg(), /press Move/); await app.click('#edit .move-panel button:has-text("Cancel")');
    await field('Started').evaluate((el) => { el.value = '20244-03-15'; }); await save(); await app.waitForTimeout(300);
    assert.equal(await app.isVisible('#edit'), true);
    await field('Started').fill('2024-01-05'); await field('Score').fill('9.5');
    await app.evaluate(() => document.querySelector('#edit input[type=file]').dispatchEvent(new Event('cancel', { bubbles: true })));
    await app.keyboard.press('Escape'); await app.waitForTimeout(200);
    assert.equal(await app.isVisible('#edit'), true);
    await save(); await app.waitForFunction(() => !document.querySelector('#edit').open);
    const e = await entry('EditTold01');
    assert.deepEqual([e.startTs, e.score, e.tags], [startTs, 9.5, []]);
  });

  await t.test('the series window: Escape on "Finished before" saves nothing and says so; the button keeps the date', async () => {
    await library([{ id: 'FinishedB4', endTs: 12345 }]);
    await app.click(tile('FinishedB4')); await app.click('#edit button:has-text("Edit details")');
    await app.locator('#edit label').filter({ hasText: 'Folder' }).locator('select').selectOption('4');
    await app.click('#edit button[type=submit]'); await app.waitForSelector('#confirm[open]'); await app.keyboard.press('Escape');
    await app.waitForFunction(() => /Not saved: choose/.test(document.querySelector('#edit .ed-foot').textContent));
    assert.equal((await entry('FinishedB4')).folder, 1);
    await app.click('#edit button[type=submit]'); await app.click('#confirm button[value=cancel]');
    await app.waitForFunction(() => !document.querySelector('#edit').open);
    assert.deepEqual([(await entry('FinishedB4')).folder, (await entry('FinishedB4')).endTs], [4, 12345]);
  });

  await t.test('the page left last time is back before the covers; Sites keeps "Checking…" and the failure when the library changes', async () => {
    await library([{ id: 'SiteTold01', siteId: 'arena', slug: 'told', img: 'local:3:5289df737df57326fcdd22597afb1fac.webp' }]);
    await sw.evaluate(() => { const H = self.shiori.handlers; self.was = { covers: H.covers, checkSite: H.checkSite }; H.covers = () => new Promise(() => {}); H.checkSite = () => new Promise((_, no) => { self.fail = no; }); });
    try {
      await app.evaluate(() => localStorage.setItem('shiori.tab', 'sites')); await app.reload();
      await app.waitForSelector('#tab-sites:not([hidden]) .site');
      const card = '#sites .site [role=status]';
      await app.click('#sites .site button:has-text("Check now")');
      await sw.evaluate(() => self.shiori.handlers.setProgress({ id: 'SiteTold01', chap: 2 })); await app.waitForTimeout(500);
      assert.match(await app.textContent(card), /Checking/);
      await sw.evaluate(() => self.fail(new Error('made up: no answer')));
      await app.waitForFunction((c) => /made up/.test(document.querySelector(c).textContent), card);
      await sw.evaluate(() => self.shiori.handlers.setProgress({ id: 'SiteTold01', chap: 3 })); await app.waitForTimeout(500);
      assert.match(await app.textContent(card), /made up/);
    } finally { await sw.evaluate(() => Object.assign(self.shiori.handlers, self.was)); await app.evaluate(() => localStorage.setItem('shiori.tab', 'library')); await app.reload(); }
  });

  await t.test('a chapter typed or pasted with a comma, 10,5, is 10.5 in every number box, not 105', async () => {
    await library([{ id: 'CommaSer01', name: 'Comma', siteId: 'old.example', slug: '/manga/comma', url: 'https://old.example/manga/comma', progress: { chap: 3, ts: Date.now() - 5000 } }]);
    const type = async (page, sel, text) => { await page.fill(sel, ''); await page.focus(sel); await page.keyboard.type(text); return page.inputValue(sel); };
    const stored = () => sw.evaluate(async () => (await self.shiori.store.getEntry('CommaSer01')).progress.chap);
    await app.evaluate(() => document.querySelector('#addSeries').showModal());
    const box = '#addForm [name=chap]';
    assert.deepEqual([await type(app, box, '10,5'), await type(app, box, '10.5'), await type(app, box, '12')], ['10.5', '10.5', '12']);
    const paste = async (text) => { await app.fill('#addForm [name=name]', text); await app.focus('#addForm [name=name]'); for (const k of ['a', 'c']) await app.keyboard.press(`Control+${k}`); await app.fill(box, ''); await app.focus(box); await app.keyboard.press('Control+v'); return app.inputValue(box); };
    assert.deepEqual([await paste('10,5'), await paste('1,234')], ['10.5', '1234'], 'pasted: a thousands comma is none');
    await app.evaluate(() => { document.querySelector('#addForm').reset(); document.querySelector('#addSeries').close(); });
    await app.click(tile('CommaSer01')); await app.click('#edit button:has-text("Edit details")');
    await app.keyboard.press('Control+a'); await app.keyboard.type('10,5'); await app.click('#edit button[type=submit]'); // (the focus is on its chapter)
    await app.waitForFunction(() => !document.querySelector('#edit').open);
    assert.equal(await stored(), 10.5);
    await ctx.route('https://old.example/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Comma</title>' }));
    const site = await ctx.newPage(), pop = await ctx.newPage();
    try {
      await site.goto('https://old.example/manga/comma');
      await pop.goto(`${base}/src/popup/popup.html?tab=${await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://old.example/*' }))[0].id)}`);
      await pop.waitForSelector('#current input.chap');
      assert.equal(await type(pop, '#current input.chap', '11,5'), '11.5');
    } finally { await site.close(); await pop.close(); await ctx.unroute('https://old.example/**'); }
  });

  await t.test('small things: the focus stays in the notices and on the right one of two titles in the Trash, the table in Stats stays open, a series you have says so', async () => {
    const ts = Date.now() - 5000, change = async (chap) => { await sw.evaluate((c) => self.shiori.handlers.setProgress({ id: 'SmallOne01', chap: c }), chap); await app.waitForTimeout(400); };
    await library([{ id: 'SmallOne01', siteId: 'arena', slug: 'small-one', progress: { chap: 3, ts } }, { id: 'TwinSer001', name: 'Twin', siteId: 'a.example' }, { id: 'TwinSer002', name: 'Twin', siteId: 'b.example' }]);
    const add = (l) => sw.evaluate(async (l) => { await self.shiori.addNotices(l.map((id) => ({ kind: 'restored', id, name: id }))); }, l), nth = () => app.evaluate(() => [...document.querySelectorAll('#notices .notice')].indexOf(document.activeElement.closest('.notice')));
    await sw.evaluate(() => chrome.storage.local.set({ notices: [] }));
    await add(['SmallOne01', 'TwinSer001']); await app.waitForFunction(() => document.querySelectorAll('#notices .notice').length === 2);
    await app.focus('#notices .notice:nth-child(2) .x'); await add(['TwinSer002']); await app.waitForFunction(() => document.querySelectorAll('#notices .notice').length === 3);
    assert.equal(await nth(), 1);
    await app.keyboard.press('Enter'); await app.waitForFunction(() => document.querySelectorAll('#notices .notice').length === 2);
    await app.waitForTimeout(100); assert.equal(await nth(), 0);
    await sw.evaluate(async () => { await chrome.storage.local.set({ notices: [] }); await self.shiori.handlers.removeMany({ ids: ['TwinSer001', 'TwinSer002'] }); });
    await app.evaluate(() => document.querySelector('#menu [data-tab=trash]').click());
    await app.focus('#trash button[aria-label="Delete Twin (b.example) now"]');
    await change(4);
    assert.equal(await app.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Delete Twin (b.example) now');
    await app.evaluate(() => document.querySelector('#menu [data-tab=stats]').click());
    await app.click('.wk-table summary'); await change(5);
    assert.equal(await app.evaluate(() => document.querySelector('.wk-table').open), true);
    await app.evaluate(() => document.querySelector('#folderTabs button[data-folder=""]').click());
    await app.evaluate(() => { document.querySelector('#addSeries').showModal(); });
    await app.fill('#addForm [name=url]', 'https://arenascan.com/manga/small-one/'); await app.fill('#addForm [name=chap]', '77'); await app.click('#addForm button[type=submit]');
    await app.waitForFunction(() => /already in your library.*not saved/.test(document.querySelector('#edit').textContent));
    await app.keyboard.press('Escape');
  });

  await t.test('no console errors on the library page', () => {
    assert.deepEqual(consoleErrors, []);
  });
});
