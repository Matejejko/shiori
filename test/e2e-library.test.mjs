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
import { setProgress } from '../src/lib/library.js';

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
      await store.setConfig({ releaseChecks: false, releaseFolder: 1 });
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
    return { there, both, read: (id, chap) => there.withLock(async () => { const lib = await there.loadLibrary(); setProgress(lib, id, chap); await there.saveLibrary(lib); }) };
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
      { id: 'OtherOne01', name: 'Sword', tags: ['Action'] },
    ]);
    const shown = () => app.$$eval('#grid .tile', (l) => l.map((x) => x.dataset.id).sort());
    const search = async (text, want) => { await app.fill('#q', text); await app.waitForFunction((n) => document.querySelectorAll('#grid .tile').length === n, want.length); assert.deepEqual(await shown(), want); };
    await search('life', ['NamedLife1', 'TaggedSoL1']);
    await search('drama', ['TaggedSoL1']);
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
    assert.equal(await app.textContent('#moveAllTitle'), 'Move all 7 series from old.example');
    const find = async (url) => { await app.fill('#moveAllForm [name=url]', url); await app.click('#moveAllForm [type=submit]'); };
    const said = (re) => app.waitForFunction((s) => new RegExp(s).test(document.querySelector('#moveAllMsg').textContent), re.source);
    // an example it can't use says why, and nothing is asked for the others
    await find('https://old.example/manga/berserk/'); await said(/on old\.example itself/);
    await find('http://192.168.1.5/manga/berserk/'); await said(/home network/);
    await find('https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92/berserk'); await said(/On MangaDex, every series has its own id/);
    await find(`${at}/manga/numbered-manhwa/`); await said(/“Numbered”: you have no series of that title on old\.example/);
    await find(`${at}/manga/berserk-77`); await said(/a number or an id next to the title/);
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

  await t.test('Sites → Move all: a site that has none of them is not asked for all; Stop and closing the window end the search', async () => {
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
    assert.equal(asked, 10, 'the example (looked at, then as one of them) and 8 others');
    assert.equal(await app.textContent('#moveAllForm [type=submit]'), 'Move 1 series', 'the one that is there can still move');
    // Stop: shows what it has; asks nothing more
    await go();
    await app.waitForFunction(() => /^Looking on .*: 2 of 11/.test(document.querySelector('#moveAllNow').textContent));
    await app.click('#moveAllForm .ghost');
    await said(/^Stopped\. 1 looked for\./);
    await new Promise((r) => setTimeout(r, 3500));
    assert.ok(asked <= 3, `asked ${asked} times`);
    // closing the window too
    await go();
    await app.waitForFunction(() => /^Looking on .*: 2 of 11/.test(document.querySelector('#moveAllNow').textContent));
    await app.keyboard.press('Escape');
    assert.equal(await app.isVisible('#moveAll'), false);
    await new Promise((r) => setTimeout(r, 3500));
    assert.ok(asked <= 3, `asked ${asked} times`);
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('no console errors on the library page', () => {
    assert.deepEqual(consoleErrors, []);
  });
});
