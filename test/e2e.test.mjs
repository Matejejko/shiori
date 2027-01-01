// Headless Chromium end-to-end: the real extension, real chrome.storage, real UI.
// Skips when Playwright is not installed. The sync part needs an OpenCloud (see sync.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as https } from 'node:https';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { exportFixtures, davEnv, loadPlaywright, launchShiori, backupContent, mangapinContent } from './helpers.mjs';
import { WebDav } from '../src/lib/webdav.js';
import { fromDoc, syncOnce } from '../src/lib/sync.js';
import { Store, MemoryArea } from '../src/lib/store.js';
import { planImport, emptyLibrary, addEntry, setProgress, exportBackup } from '../src/lib/library.js';
import { fakeDav } from './fakedav.mjs';
import { parseExport } from '../src/lib/mangapin.js';
import { SITES } from '../src/lib/sites.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pw = await loadPlaywright();
const env = davEnv();
const fixture = exportFixtures().at(-1); // the real export when present, else the synthetic one
const SITE_FIXTURES = join(root, 'test/fixtures/sites');

test('e2e: extension in headless Chromium', { skip: !pw && 'playwright not installed (npm i -D playwright)', timeout: 600_000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'shiori-e2e-'));
  const ctx = await launchShiori(pw, profile, env);
  const consoleErrors = [];
  const watch = (p, label) => {
    p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`); });
    p.on('pageerror', (e) => consoleErrors.push(`${label}: ${e.message}`));
  };
  t.after(async () => { await ctx.close(); rmSync(profile, { recursive: true, force: true }); });
  // Chrome stops the background ~30 s after its last call: what it held in memory is gone (session storage stays)
  const stopWorker = async (pg) => {
    const cdp = await ctx.newCDPSession(pg);
    const stopped = new Promise((res) => cdp.on('ServiceWorker.workerVersionUpdated', (ev) => {
      if (ev.versions.some((v) => v.scriptURL.startsWith('chrome-extension://') && v.runningStatus === 'stopped')) res();
    }));
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await Promise.race([stopped, new Promise((r) => setTimeout(r, 5000))]);
    await cdp.detach();
  };
  // Shiori's sites.json (new domains, the newest version): this checkout's own file, never the one on GitHub
  let siteListFile = readFileSync(join(root, 'sites.json'), 'utf8');
  await ctx.route('https://raw.githubusercontent.com/Matejejko/shiori/main/sites.json', (r) => r.fulfill({ status: 200, contentType: 'text/plain', body: siteListFile }));

  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = new URL(sw.url()).host;
  const base = `chrome-extension://${id}`;

  await t.test('loads with zero errors and warnings', async () => {
    const page = await ctx.newPage();
    await page.goto(`chrome://extensions/?id=${id}`);
    const info = await page.evaluate((id) => new Promise((r) => chrome.developerPrivate.getExtensionInfo(id, r)), id);
    await page.close();
    assert.deepEqual(info.manifestErrors.map((e) => e.message), []);
    assert.deepEqual(info.runtimeErrors.map((e) => e.message), []);
    assert.deepEqual(info.installWarnings, []);
    // the test browser reaches no real site (see the launch rules)
    assert.equal(await sw.evaluate(() => fetch('https://comix.to/', { cache: 'no-store' }).then((r) => `HTTP ${r.status}`, (e) => e.name)), 'TypeError');
    assert.equal(info.state, 'ENABLED');
  });

  const app = await ctx.newPage();
  watch(app, 'app');
  await app.goto(`${base}/src/app/app.html`);
  const expected = parseExport(fixture.text).entries.length;
  // a Stats tile's value, found by its label (the page's sections can move)
  const statValue = (label) => app.$$eval('#stats .stat-tile', (tiles, l) => tiles.find((t) => t.querySelector('.l')?.textContent === l)?.querySelector('.v')?.textContent ?? null, label);

  await t.test(`import shows ${expected} entries`, async () => {
    // a new library shows how Shiori is used; its first button opens Import / Export
    await app.waitForSelector('#grid .welcome');
    assert.match(await app.textContent('#grid .welcome'), /Welcome to Shiori.*Pin a series.*Read as usual.*New chapters/);
    await app.getByRole('button', { name: 'Import a library' }).click();
    await app.waitForSelector('#tab-io:not([hidden])');
    await app.setInputFiles('#file', fixture.path);
    // "Shiori backup" is the default: a MangaPin file is refused with a hint, not guessed
    await app.waitForSelector('#summary .err-text');
    assert.match(await app.textContent('#summary .err-text'), /MangaPin export/);
    await app.check('input[name=source][value=mangapin]');
    await app.waitForSelector('#summary .summary');
    assert.match(await app.textContent('#summary'), new RegExp(`${expected} entries`));
    await app.click('#summary button');
    await app.waitForSelector('#summary .ok-text');
    assert.match(await app.textContent('#summary .ok-text'), new RegExp(`now has ${expected} entries`));
    await app.click('#folderTabs button[data-folder=""]');
    await app.waitForFunction((n) => document.querySelectorAll('#grid .tile').length === n, expected);
    assert.equal(await app.textContent('#count'), `${expected} / ${expected}`);
    // tag filter: tick two tags -> only series that have both
    const want = parseExport(fixture.text).entries.filter((x) => [60, 81].every((t) => (x.obj.tags || []).includes(t))).length;
    await app.click('#fTag summary');
    await app.check('#fTag input[value="Action"]'); // tags are names (MangaPin's 60 and 81)
    await app.check('#fTag input[value="Fantasy"]');
    await app.waitForFunction((n) => document.querySelectorAll('#grid .tile').length === n, want);
    assert.match(await app.textContent('#fTag summary'), /Action, Fantasy|Fantasy, Action/);
    // the tag filter closes like the selects next to it: a click elsewhere, or Escape
    await app.click('#count');
    assert.equal(await app.$eval('#fTag', (d) => d.open), false);
    await app.click('#fTag summary');
    await app.keyboard.press('Escape');
    assert.equal(await app.$eval('#fTag', (d) => d.open), false);
    // series window: opens on a tile, closes on a click outside it
    await app.click('#grid .tile >> nth=0');
    await app.waitForSelector('dialog#edit[open]');
    await app.mouse.click(5, 5);
    await app.waitForFunction(() => !document.querySelector('dialog#edit').open);
    // delete asks in a styled confirmation; Cancel keeps the series
    const countBefore = await app.textContent('#count');
    await app.click('#grid .tile >> nth=0');
    await app.click('#edit .edit-toggle');
    await app.click('#edit button.danger');
    await app.waitForSelector('dialog#confirm[open]');
    assert.match(await app.textContent('#confirm .c-title'), /^Delete “/);
    await app.click('#confirm button[value=cancel]');
    await app.waitForFunction(() => !document.querySelector('dialog#confirm').open);
    await app.keyboard.press('Escape');
    assert.equal(await app.textContent('#count'), countBefore);
    // unsaved edits: Close asks (Cancel keeps editing); Escape warns once, a second Escape discards
    await app.click('#grid .tile >> nth=0');
    await app.click('#edit .edit-toggle');
    await app.fill('#edit input[type=number][step=any]:not([min])', '7');
    await app.click('#edit button:text-is("Close")');
    await app.waitForSelector('dialog#confirm[open]');
    assert.equal(await app.textContent('#confirm .c-title'), 'Discard your changes?');
    await app.click('#confirm button[value=cancel]');
    assert.equal(await app.$eval('dialog#edit', (d) => d.open), true);
    await app.keyboard.press('Escape');
    assert.equal(await app.$eval('dialog#edit', (d) => d.open), true);
    assert.match(await app.textContent('#edit .ed-foot'), /press Escape again/);
    await app.keyboard.press('Escape');
    await app.waitForFunction(() => !document.querySelector('dialog#edit').open);
    await app.click('#fTag summary');
    await app.uncheck('#fTag input[value="Action"]');
    await app.uncheck('#fTag input[value="Fantasy"]');
    await app.click('#fTag summary');
  });

  await t.test('☰ menu shows the version in use, and opens the Stats page with the library totals', async () => {
    await app.click('#openSettings');
    await app.waitForSelector('#menu:popover-open');
    const { version } = await app.evaluate(async () => (await fetch('/manifest.json')).json());
    assert.equal(await app.textContent('#version', { timeout: 3000 }), `Shiori ${version}`);
    assert.ok(await app.isVisible('#version'));
    await app.click('#menu button[data-tab=stats]');
    await app.waitForSelector('#stats .stat-tile');
    assert.equal(await app.evaluate(() => document.querySelector('#menu').matches(':popover-open')), false);
    const chapters = parseExport(fixture.text).entries.reduce((s, x) => s + (typeof x.obj.progress?.chap === 'number' ? Math.floor(x.obj.progress.chap) : 0), 0);
    assert.equal(await statValue('Chapters read'), chapters.toLocaleString('en-US'));
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('a library page that opens draws its grid once', async () => {
    const pg = await ctx.newPage();
    await pg.addInitScript(() => {
      window.__added = 0;
      new MutationObserver((recs) => { for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && n.classList.contains('tile')) window.__added++; })
        .observe(document, { childList: true, subtree: true });
    });
    await pg.goto(`${base}/src/app/app.html`);
    await pg.waitForSelector('#grid .tile', { state: 'attached' });
    await new Promise((r) => setTimeout(r, 1000)); // (a second draw comes right after the first)
    const [added, shown] = await pg.evaluate(() => [window.__added, document.querySelectorAll('#grid .tile').length]);
    assert.ok(shown > 0);
    assert.equal(added, shown, 'each tile drawn once');
    await pg.close();
  });

  await t.test('a library page is drawn before its covers come (at 5,000 series they took seconds), then they come', async () => {
    await sw.evaluate(() => { self.shiori.realCovers = self.shiori.handlers.covers; self.shiori.handlers.covers = async (m) => { await new Promise((r) => setTimeout(r, 3000)); return self.shiori.realCovers(m); }; });
    const pg = await ctx.newPage();
    try {
      await pg.goto(`${base}/src/app/app.html`);
      await pg.waitForSelector('#grid .tile', { state: 'attached', timeout: 2500 });
      assert.equal(await pg.$('#grid .tile img.art'), null, 'its covers come after');
      await pg.waitForSelector('#grid .tile img.art', { state: 'attached', timeout: 15000 });
    } finally {
      await sw.evaluate(() => { self.shiori.handlers.covers = self.shiori.realCovers; });
      await pg.close();
    }
  });

  await t.test('the library as a list: a row per series with when you last read it, kept on this device; "Last read" sorts by it', async () => {
    await app.click('#viewList');
    await app.waitForSelector('#grid.list .tile');
    assert.deepEqual([await app.getAttribute('#viewGrid', 'aria-pressed'), await app.getAttribute('#viewList', 'aria-pressed')], ['false', 'true']);
    const row = await app.$eval('#grid .tile', (t) => [t.getBoundingClientRect().height, t.querySelector('.spine').getBoundingClientRect().width]);
    assert.ok(row[0] < 100 && row[1] < 60, `a row with a small cover, not a tile (${row[0]} px high, cover ${row[1]} px wide)`);
    const [drawn, far] = await app.$$eval('#grid .tile', (ts) => [ts[0], ts.at(-1)].map((t) => ({ h: Math.round(t.getBoundingClientRect().height), top: t.getBoundingClientRect().top })));
    assert.ok(far.top > app.viewportSize().height, 'the last row is not drawn yet');
    assert.equal(far.h, drawn.h, 'a row not drawn yet keeps a drawn row\'s room: the page doesn\'t jump as you scroll');
    const vp = app.viewportSize();
    await app.setViewportSize({ width: 720, height: vp.height });
    assert.equal(await app.evaluate(() => document.documentElement.scrollWidth), 720, 'no sideways scrolling at 720 px (the view controls wrap)');
    await app.setViewportSize(vp);
    await app.selectOption('#sort', 'read');
    const read = await sw.evaluate(async () => Object.fromEntries([...(await self.shiori.store.loadLibrary()).entries.values()].map((e) => [e.id, e.progress?.ts || 0])));
    const shown = (await app.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.id))).map((id) => read[id]);
    assert.ok(new Set(shown).size > 10, 'the library has reading times to sort by');
    assert.deepEqual(shown, [...shown].sort((a, b) => b - a), 'newest reading first');
    assert.match(await app.textContent('#grid .tile .when'), /^Last read (just now|\d+ (min|h|d) ago)$/);
    await app.reload(); // the choice stays on this device
    await app.waitForSelector('#grid.list .tile');
    await app.click('#viewGrid');
    assert.equal(await app.$eval('#grid', (g) => g.classList.contains('list')), false);
    assert.equal(await app.$eval('#grid .tile .when', (w) => getComputedStyle(w).display), 'none', 'the grid shows its tiles as before');
  });

  await t.test('export through the UI is a Shiori backup holding every imported entry and cover', async () => {
    await app.click('#openSettings'); await app.click('#menu button[data-tab=io]');
    const [dl] = await Promise.all([app.waitForEvent('download'), app.click('#export')]);
    assert.match(dl.suggestedFilename(), /^Shiori-\d{8}\.json$/);
    const text = readFileSync(await dl.path(), 'utf8');
    assert.equal(JSON.parse(text).format, 'shiori-backup');
    assert.ok(backupContent(text) === mangapinContent(fixture.text), 'backup differs from the imported entries/covers');
    const due = await sw.evaluate(async () => (await chrome.storage.local.get('backupDue')).backupDue);
    assert.ok(Math.abs(due - Date.now() - 30 * 864e5) < 60e3, 'an export puts the next backup reminder 30 days out');
    // a big backup comes to the page in parts of 8M characters: an emoji (two of them) may straddle two parts
    await app.evaluate(() => {
      const PART = 8 * 1024 * 1024, text = '"' + 'x'.repeat(PART - 2) + '😀"';
      const rt = chrome.runtime, real = (self.e2eSend = rt.sendMessage).bind(rt);
      Object.defineProperty(rt, 'sendMessage', { configurable: true, writable: true, value: async (m) => (m.type === 'exportFile' ? { ok: true, result: { id: 'big', name: 'Shiori-big.json', size: text.length } }
        : m.type === 'exportPart' ? { ok: true, result: text.slice(m.from, m.to) } : real(m)) });
    });
    let big;
    try { [big] = await Promise.all([app.waitForEvent('download'), app.click('#export')]); } finally {
      await app.evaluate(() => Object.defineProperty(chrome.runtime, 'sendMessage', { configurable: true, writable: true, value: self.e2eSend }));
    }
    assert.equal(readFileSync(await big.path(), 'utf8').slice(-3), '😀"', 'the emoji arrives whole');
  });

  await t.test('pin from the popup, then reading a chapter advances progress', async (t) => {
    // serve a real (saved) Arena Scans series page + a chapter page without touching the network
    // the saved page plus an og:image served by a local HTTP server: the background worker
    // fetches it itself (all network I/O happens there) -> exercises the whole cover path
    const png = Buffer.from(await app.evaluate(async () => {
      const c = new OffscreenCanvas(600, 850);
      const g = c.getContext('2d');
      g.fillStyle = '#336699'; g.fillRect(0, 0, 600, 850);
      g.fillStyle = '#ffcc00'; g.fillRect(50, 50, 500, 300);
      const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let str = ''; for (const x of b) str += String.fromCharCode(x);
      return btoa(str);
    }), 'base64');
    const img = createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); });
    await new Promise((r) => img.listen(0, '127.0.0.1', r));
    t.after(() => img.close());
    const seriesHtml = readFileSync(join(SITE_FIXTURES, 'arena-series.html'), 'utf8')
      .replace('<head>', `<head><meta property="og:image" content="http://covers.e2e.example:${img.address().port}/cover.png">`)
      // genre links on the page, plus a site menu full of genres that must be ignored
      .replace('<body>', '<body><nav><a href="/genres/romance/">Romance</a><a href="/genres/horror/">Horror</a></nav><div class="mgen"><a href="/genres/action/">Action</a><a href="/genres/fantasy/">Fantasy</a><a href="/genres/xyz/">Not a genre</a></div>');
    await ctx.route('https://arenascan.com/**', (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/manga/e2e-seen/') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Seen</title><h1>Seen Series</h1><a href="/e2e-seen-chapter-25/">25</a><a href="/e2e-seen-chapter-24/">24</a><a href="/e2e-seen-chapter-23/">23</a>' });
      if (u.pathname === '/manga/e2e-pin-test/') return route.fulfill({ status: 200, contentType: 'text/html', body: seriesHtml });
      if (/chapter-\d+\/$/.test(u.pathname)) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>chapter</title><h1>Chapter</h1>' });
      return route.fulfill({ status: 404, body: '' });
    });
    const site = await ctx.newPage();
    watch(site, 'site');
    await site.goto('https://arenascan.com/manga/e2e-pin-test/');
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://arenascan.com/*' }))[0].id);

    const popup = await ctx.newPage();
    // also when this step fails: left open in front, they made every click in the later steps take 15 s
    t.after(() => Promise.allSettled([site.close(), popup.close()]));
    watch(popup, 'popup');
    await popup.goto(`${base}/src/popup/popup.html?tab=${tabId}`);
    await popup.waitForSelector('#current form button[type=submit]');
    assert.match(await popup.textContent('#current'), /Arena Scans series/);
    await popup.click('#current form button[type=submit]');
    await popup.waitForFunction(() => /Pinned|Already/.test(document.querySelector('#current')?.textContent || '') || document.querySelector('#current .title')?.textContent?.includes('Portrait'));
    await popup.waitForSelector('#current input.chap'); // the series' own view: it still says Pinned, focus on its chapter box
    assert.match(await popup.textContent('#current'), /Pinned/);
    assert.equal(await popup.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Chapter read');

    const entry = await sw.evaluate(async () => {
      const lib = await self.shiori.store.loadLibrary();
      return [...lib.entries.values()].find((e) => e.siteId === 'arena' && e.slug === 'e2e-pin-test');
    });
    assert.ok(entry, 'pinned entry exists');
    // cover: ~240px wide WebP, keyed local:<bytes>:<md5>.webp exactly like MangaPin
    assert.match(entry.img || '', /^local:\d+:[0-9a-f]{32}\.webp$/);
    const cover = await sw.evaluate(async (key) => {
      const b64 = await self.shiori.store.getCover(key);
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }));
      return { len: bytes.length, magic: String.fromCharCode(...bytes.slice(8, 12)), w: bmp.width, h: bmp.height, b64 };
    }, entry.img);
    assert.equal(cover.magic, 'WEBP');
    assert.equal(cover.w, 240);
    assert.equal(cover.h, 340);
    const [, bytes, md5hex] = /^local:(\d+):([0-9a-f]{32})\.webp$/.exec(entry.img);
    assert.equal(Number(bytes), cover.len);
    assert.equal(createHash('md5').update(Buffer.from(cover.b64, 'base64')).digest('hex'), md5hex);
    assert.equal(entry.name, 'A Portrait of Pride'); // scraped from the page's h1
    assert.match(entry.id, /^[A-Za-z0-9]{10}$/);
    assert.deepEqual(entry.tags, ['Action', 'Fantasy', 'Not a genre']); // every genre of the series, not only MangaPin's; menu genres ignored

    // a chapter counts once its page has been open 5 s (then the tracker saves it): wait up to 10 s
    const entryWhen = async (pred) => {
      for (let i = 0; i < 100; i++) {
        const e = await sw.evaluate(async (id) => (await self.shiori.store.getEntry(id)), entry.id);
        if (pred(e)) return e;
        await new Promise((r) => setTimeout(r, 100));
      }
      return sw.evaluate(async (id) => (await self.shiori.store.getEntry(id)), entry.id);
    };
    const box = () => sw.evaluate(async (id) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: () => {
      const st = globalThis.__shioriIndicator; return st && st.text && st.host && st.host.isConnected ? st.text() : null;
    } }))[0].result, tabId);
    const boxWhen = async (re) => { let s = null; for (let i = 0; i < 150 && !re.test(s || ''); i++) { s = await box(); await new Promise((r) => setTimeout(r, 100)); } return s; };
    const click = (act) => sw.evaluate(async ([id, a]) => chrome.scripting.executeScript({ target: { tabId: id }, func: (x) => globalThis.__shioriIndicator.click(x), args: [a] }), [tabId, act]);
    const progressNow = async () => { await sw.evaluate(async () => { await self.shiori.store.withLock(async () => {}); }); return (await sw.evaluate(async (id) => (await self.shiori.store.getEntry(id)), entry.id)).progress?.chap; };
    // a series you haven't started, opened at chapter 7: a peek or a skip, so the box asks (Save / No)
    await site.bringToFront(); // the popup's tab was in front: a chapter counts only in the tab you look at
    await site.goto('https://arenascan.com/e2e-pin-test-chapter-7/');
    assert.match(await boxWhen(/not saved/), /Reading · not savedChapter 7 · not started yet.*Save ch 7No/); // the folder's name, opened by itself
    assert.equal(await progressNow(), undefined);
    // No: nothing saved, the box gets small (no dot), and a reload does not ask again
    await click('decline');
    const small = async () => { for (let i = 0; i < 50; i++) { const s = await sw.evaluate(async (id) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: () => { const r = globalThis.__shioriIndicator?.root; return r ? { tab: !!r.querySelector('.tab'), dot: !!r.querySelector('.dot') } : null; } }))[0].result, tabId); if (s?.tab) return s; await new Promise((r) => setTimeout(r, 100)); } return null; };
    assert.deepEqual(await small(), { tab: true, dot: false }, 'after No: the small tab, nothing waiting in it');
    await stopWorker(site); // (awake, it would not count a reload of the same address at all)
    await site.reload();
    await site.waitForTimeout(5800);
    assert.deepEqual(await small(), { tab: true, dot: false }, 'a reload does not ask again');
    assert.equal(await progressNow(), undefined, 'No: not saved');
    // chapter 1 then counts by itself, and so does the next one; a skip from there asks again: Save saves it
    await site.goto('https://arenascan.com/e2e-pin-test-chapter-1/');
    assert.equal((await entryWhen((e) => e?.progress?.chap === 1)).progress?.chap, 1);
    await site.goto('https://arenascan.com/e2e-pin-test-chapter-7/');
    assert.match(await boxWhen(/not saved/), /not savedChapter 7 · you were on 1.*Save ch 7No/);
    const [wide, room] = await sw.evaluate(async (id) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: () => { const m = globalThis.__shioriIndicator.root.querySelector('.main'); m.querySelector('.of').dataset.t = ' · you were on 1111.5'; return [m.scrollWidth, m.clientWidth]; } }))[0].result, tabId);
    assert.ok(wide <= room, `the question is cut off: ${wide} > ${room}`);
    await click('confirm');
    assert.equal((await entryWhen((e) => e?.progress?.chap === 7)).progress?.chap, 7);
    await site.goto('https://arenascan.com/e2e-pin-test-chapter-8/');
    assert.equal((await entryWhen((e) => e?.progress?.chap === 8)).progress?.chap, 8, 'the next chapter counts by itself');

    // forward only: going back to chapter 3 does not regress
    await site.goto('https://arenascan.com/e2e-pin-test-chapter-3/');
    await site.waitForTimeout(5500);
    assert.equal(await progressNow(), 8);

    // a chapter far ahead (a skip, or a page script setting any address) is held, not saved, until you press Save
    await site.goto('https://arenascan.com/e2e-pin-test-chapter-40/');
    assert.match(await boxWhen(/not saved/), /Reading · not savedChapter 40 · you were on 8.*Save ch 40No/);
    assert.equal(await progressNow(), 8);
    await click('confirm');
    assert.equal((await entryWhen((e) => e?.progress?.chap === 40)).progress.chap, 40);
    // the newest chapter, read: caught up (once a release check confirmed the newest chapter), and at
    // the end of the page the box offers the next series (a check that finds the chapter: the last step)
    await sw.evaluate(async (id) => { // (the test's own release check could not reach the fake site: its error goes too)
      const { relchk = {}, relerr = {} } = await chrome.storage.local.get(['relchk', 'relerr']);
      relchk[id] = Date.now(); delete relerr[id];
      await chrome.storage.local.set({ relchk, relerr });
      await self.shiori.handlers.savePrefs({ prefs: {} });
    }, entry.id);
    await site.evaluate(() => { document.body.style.minHeight = '4000px'; scrollTo(0, 4000); });
    let caught = null;
    for (let i = 0; i < 50 && !/caught up/.test(caught || ''); i++) { caught = await box(); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(caught, /Reading · caught up ✓Chapter 40.*Next: .+ →/);
    // Next is opened by the background: the page, which sees (and can cancel) its own navigations, never sees it
    const here = (await sw.evaluate(async (id) => chrome.tabs.get(id), tabId)).url;
    await site.evaluate(() => navigation.addEventListener('navigate', (e) => e.preventDefault()));
    const pressed = await sw.evaluate(async (id) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: () => globalThis.__shioriIndicator.click('nextup') }))[0].result, tabId);
    assert.equal(pressed, true, `Next is still there: ${await box()}`);
    let went = here;
    for (let i = 0; i < 50 && went === here; i++) { const tb = await sw.evaluate(async (id) => chrome.tabs.get(id), tabId); went = tb.pendingUrl || tb.url; await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(went !== here && !went.includes('e2e-pin-test'), `Next opened another series (${went})`);
    await site.close();
    await popup.close();

    // Comix renders genres with JS; they come from the embedded #initial-data JSON (saved real page)
    const comixHtml = readFileSync(join(SITE_FIXTURES, 'comix-series.html'), 'utf8');
    await ctx.route('https://comix.to/**', (r) => (new URL(r.request().url()).pathname === '/title/1j7n-not-interested-in-dating'
      ? r.fulfill({ status: 200, contentType: 'text/html', body: comixHtml }) : r.fulfill({ status: 404, body: '' })));
    const cx = await ctx.newPage();
    await cx.goto('https://comix.to/title/1j7n-not-interested-in-dating');
    const cxTab = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://comix.to/*' }))[0].id);
    const r = await sw.evaluate((id) => self.shiori.handlers.pin({ tabId: id }), cxTab);
    const pinned = await sw.evaluate(async (id) => self.shiori.store.getEntry(id), r.id);
    assert.equal(pinned.siteId, 'comix');
    // comix's generic fields only (genres, demographics, formats); its fine-grained `tags` are skipped
    assert.deepEqual(pinned.tags, ['Comedy', 'Romance', 'Josei', 'Long Strip', 'Full Color']);
    await cx.close();

    // read chapter 23 of a series that is not pinned, then pin it from its series page: progress = 23
    const rd = await ctx.newPage();
    await rd.goto('https://arenascan.com/e2e-seen-chapter-23/');
    for (let i = 0; i < 100; i++) {
      const seen = await sw.evaluate(async () => (await chrome.storage.local.get('lib')).lib?.seen || {});
      if (Object.values(seen).some((x) => x.chap === 23)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // Stats counts it before you pin: "incl. unpinned" = pinned chapters + 23
    const statNums = async () => {
      await app.click('#openSettings'); await app.click('#menu button[data-tab=stats]');
      await app.waitForSelector('#stats .stat-tile');
      return [await statValue('Chapters read'), await statValue('Chapters incl. unpinned')].map((x) => Number(x.replace(/[^0-9]/g, '')));
    };
    const [pinnedCh, allCh] = await statNums();
    assert.equal(allCh - pinnedCh, 23);
    await rd.goto('https://arenascan.com/manga/e2e-seen/');
    const rdTab = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://arenascan.com/manga/e2e-seen/' }))[0].id);
    const cur = await sw.evaluate((id) => self.shiori.handlers.currentTab({ tabId: id }), rdTab);
    assert.equal(cur.seen && cur.seen.chap, 23); // the popup can say "You've read up to chapter 23"
    // the page indicator (closed shadow root: read through the extension's isolated world)
    const readIndicator = () => sw.evaluate(async (id) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: () => {
      const st = globalThis.__shioriIndicator; return st && st.text && st.host && st.host.isConnected ? st.text() : null;
    } }))[0].result, rdTab);
    let shown = null;
    for (let i = 0; i < 50 && !/Read up to ch 23/.test(shown || ''); i++) { shown = await readIndicator(); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(shown, /not pinned.*Read up to ch 23.*Continue ch 24.*Pin/); // the next chapter comes from the page's own links
    assert.equal(await rd.evaluate(() => document.documentElement.textContent.includes('Read up to ch')), false, 'the page cannot read the indicator');
    assert.equal(await rd.evaluate(() => { const f = window.find('Read up to'); getSelection().removeAllRanges(); return f; }), false, 'nor search it (window.find looks into closed shadow roots)');
    // in the box (closed shadow root: driven through the extension's isolated world)
    const inBox = (fn, ...args) => sw.evaluate(async ([id, src, args]) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('args', `return (${src})(globalThis.__shioriIndicator, ...args)`), args: [args] }))[0].result, [rdTab, fn.toString(), args]);
    // the next-chapter shortcut goes where Continue would (here: ch 24, from the page's own links)
    await sw.evaluate(async (id) => self.shiori.goNext(await chrome.tabs.get(id)), rdTab);
    await rd.waitForURL('**/e2e-seen-chapter-24/');
    await rd.goBack();
    await rd.waitForURL('**/manga/e2e-seen/');
    shown = null; // wait for the box of this page, not the text read before
    for (let i = 0; i < 50 && !/Read up to ch 23/.test(shown || ''); i++) { shown = await readIndicator(); await new Promise((r) => setTimeout(r, 100)); }
    // Pin opens the bigger form: name, folder, starting chapter (the chapter you reached)
    await inBox((st) => st.click('pin'));
    shown = await readIndicator();
    assert.match(shown, /Pin to Shiori.*Name.*Folder.*Start at chapter \(23 if empty\).*Cancel.*Pin/);
    assert.equal(await inBox((st) => st.root.querySelector('[name=chap]').value), ''); // (a page can search field values)
    // and placeholders: the hints are in the labels, drawn from data-t like all the box's text
    assert.equal(await inBox((st) => [...st.root.querySelectorAll('input')].filter((n) => n.placeholder).length), 0);
    assert.equal(await rd.evaluate(() => window.find('from the page')), false);
    assert.deepEqual(await inBox((st) => [...st.root.querySelectorAll('[name=folder] option')].map((o) => o.textContent).slice(0, 5)), ['Reading', 'Hiatus', 'Planned', 'Completed', 'Dropped']);
    // typing in it never reaches the site's own keyboard shortcuts
    await rd.evaluate(() => { window.__keys = 0; document.addEventListener('keydown', () => { window.__keys++; }); });
    await inBox((st) => { const n = st.root.querySelector('[name=name]'); n.focus(); });
    await rd.keyboard.type('Read Seen Manga'); // typed names are kept as typed (no title cleaning)
    assert.equal(await rd.evaluate(() => window.__keys), 0);
    assert.equal(await inBox((st) => st.root.querySelector('[name=name]').value), 'Read Seen Manga');
    // a chapter with a comma is 10.5, not 105
    await inBox((st) => st.root.querySelector('[name=chap]').focus());
    await rd.keyboard.type('10,5');
    assert.equal(await inBox((st) => { const n = st.root.querySelector('[name=chap]'), v = n.value; n.value = ''; return v; }), '10.5');
    // a refresh from the background meanwhile (any library change redraws open boxes) does not wipe the form
    await sw.evaluate(async () => { const l = await self.shiori.store.loadLibrary(); await self.shiori.handlers.edit({ id: l.order[0], patch: { score: 3 } }); });
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(await inBox((st) => st.root.querySelector('[name=name]')?.value), 'Read Seen Manga');
    await inBox((st, v) => st.set('folder', v), '3');
    // a page's styles for the box (fading, filtering, blending or cutting it away over bait) do nothing to it; fading
    // the whole page does, and then the box gets no click through
    for (const css of ['opacity: 0', 'filter: opacity(0)', 'mix-blend-mode: screen', 'clip-path: inset(50%)', 'visibility: hidden']) {
      const got = await inBox((st, c) => { st.host.style.cssText = c; const s = getComputedStyle(st.host); const r = [s.opacity, s.filter, s.mixBlendMode, s.clipPath, s.visibility]; st.host.style.cssText = ''; return r; }, css);
      assert.deepEqual(got, ['1', 'none', 'normal', 'none', 'visible'], css);
    }
    await rd.evaluate(() => { document.documentElement.style.filter = 'opacity(0)'; });
    await inBox((st) => st.click('submit'));
    assert.match(await readIndicator(), /Hidden by the page/);
    await rd.evaluate(() => { document.documentElement.style.filter = 'invert(0.9) hue-rotate(180deg)'; }); // Dark Reader's filter mode
    await inBox((st) => st.click('submit'));
    for (let i = 0; i < 50 && !/read up toChapter 23/.test(shown || ''); i++) { shown = await readIndicator(); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(shown, /Planned · read up toChapter 23.*Continue ch 24/); // the folder you pinned it to
    await rd.evaluate(() => { document.documentElement.style.filter = ''; });
    const pr = await sw.evaluate((id) => self.shiori.handlers.pin({ tabId: id }), rdTab); // already pinned now
    const seenEntry = await sw.evaluate(async (id) => self.shiori.store.getEntry(id), pr.id);
    assert.equal(seenEntry.progress.chap, 23);
    assert.equal(seenEntry.progress.slug, 'e2e-seen-chapter-23');
    assert.equal(seenEntry.folder, 3); // the folder picked in the box
    assert.equal(seenEntry.startTs, undefined, 'pinned into Planned: not started yet');
    assert.equal(seenEntry.name, 'Read Seen Manga');
    // after pinning, those 23 chapters count as pinned: both totals now agree
    await app.click('#folderTabs button[data-folder=""]'); // leave Stats so it re-renders
    const [pinnedAfter, allAfter] = await statNums();
    assert.equal(pinnedAfter, pinnedCh + 23);
    assert.equal(allAfter, pinnedAfter);
    await app.click('#folderTabs button[data-folder=""]');
    // a change made elsewhere (here: a correction, as from the library) updates the open box
    await sw.evaluate((id) => self.shiori.handlers.setProgress({ id, chap: 30, manual: true }), seenEntry.id);
    for (let i = 0; i < 50 && !/Chapter 30/.test(shown || ''); i++) { shown = await readIndicator(); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(shown, /read up toChapter 30/);
    // Edit sends only what you changed: progress that moved on while the form was open stays
    await inBox((st) => st.click('edit'));
    await sw.evaluate((id) => self.shiori.handlers.setProgress({ id, chap: 31, manual: false }), seenEntry.id);
    await inBox((st) => { st.set('folder', '2'); st.click('submit'); });
    let moved = null;
    for (let i = 0; i < 50; i++) { moved = await sw.evaluate(async (id) => self.shiori.store.getEntry(id), seenEntry.id); if (moved.folder === 2) break; await new Promise((r) => setTimeout(r, 100)); }
    assert.deepEqual([moved.folder, moved.progress.chap], [2, 31]);
    assert.equal(typeof moved.startTs, 'number', 'out of Planned: Started is set');
    // a page script swapping the address to another series under your click: refused, nothing changes
    await new Promise((r) => setTimeout(r, 800));
    const otherBefore = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.slug === 'e2e-pin-test'));
    await inBox((st) => st.click('edit'));
    await inBox((st) => { st.set('folder', '5'); history.replaceState({}, '', '/manga/e2e-pin-test/'); st.click('submit'); }); // swap right under the click
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await sw.evaluate(async (id) => self.shiori.store.getEntry(id), seenEntry.id)).folder, 2);
    const otherAfter = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.slug === 'e2e-pin-test'));
    assert.deepEqual([otherAfter.folder, otherAfter.progress.chap], [otherBefore.folder, otherBefore.progress.chap]);
    await rd.evaluate(() => history.replaceState({}, '', '/manga/e2e-seen/'));
    await new Promise((r) => setTimeout(r, 800));
    await inBox((st) => st.click('cancel'));
    // Edit in the box: folder and chapter of this page's series
    await new Promise((r) => setTimeout(r, 800));
    await inBox((st) => st.click('edit'));
    assert.match(await readIndicator(), /Change in Shiori.*Folder.*Read up to chapter.*Save/);
    assert.equal(await inBox((st) => st.root.querySelector('[name=folder]').value), '2');
    await inBox((st) => { st.set('folder', '4'); st.set('chap', '12'); st.click('submit'); });
    let edited = null;
    for (let i = 0; i < 50; i++) { edited = await sw.evaluate(async (id) => self.shiori.store.getEntry(id), seenEntry.id); if (edited.folder === 4) break; await new Promise((r) => setTimeout(r, 100)); }
    assert.deepEqual([edited.folder, edited.progress.chap], [4, 12]);
    assert.deepEqual([edited.startTs, typeof edited.endTs], [moved.startTs, 'number'], 'into Completed: Finished is set, Started stays');
    for (let i = 0; i < 50 && !/Chapter 12/.test(shown || ''); i++) { shown = await readIndicator(); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(shown, /read up toChapter 12/);
    // the Edit form names your chapter in its label, not in its field: a page can search field values
    await inBox((st) => st.click('edit') || (st.click('expand'), st.click('edit')));
    assert.match(await readIndicator(), /Read up to chapter \(now 12\)/);
    assert.equal(await inBox((st) => st.root.querySelector('[name=chap]').value), '');
    assert.equal(await rd.evaluate(() => { getSelection().removeAllRanges(); return window.find('12', false, false, true); }), false);
    await inBox((st) => st.click('submit')); // nothing typed: nothing changes
    await new Promise((r) => setTimeout(r, 800));
    assert.equal((await sw.evaluate(async (id) => self.shiori.store.getEntry(id), seenEntry.id)).progress.chap, 12);
    // finished before: out of Completed keeps the date; back in, the box asks to keep it or use today
    const refinish = async (answer) => {
      await sw.evaluate((id) => self.shiori.handlers.edit({ id, patch: { folder: 1 } }), seenEntry.id);
      // the box redrawn for the move (it may be the small tab by now: wait on what it was drawn from)
      for (let i = 0; i < 50 && !(await inBox((st) => /"folder":1,.*"finish":/.test(st.sig || ''))); i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal((await sw.evaluate(async (id) => self.shiori.store.getEntry(id), seenEntry.id)).endTs, edited.endTs);
      await inBox((st) => st.click('edit') || (st.click('expand'), st.click('edit'))); // (the box may have got small)
      await inBox((st) => { st.set('folder', '4'); st.click('submit'); });
      assert.match(await readIndicator(), /Finished before, on .*Keep that date\?.*Cancel.*Keep date.*Use today/);
      await inBox((st, a) => st.click(a), answer);
      let out = null;
      for (let i = 0; i < 50; i++) { out = await sw.evaluate(async (id) => self.shiori.store.getEntry(id), seenEntry.id); if (out.folder === 4) break; await new Promise((r) => setTimeout(r, 100)); }
      assert.equal(out.folder, 4);
      return out.endTs;
    };
    assert.equal(await refinish('keepend'), edited.endTs);
    assert.ok(await refinish('newend') > edited.endTs, 'Use today replaces it');
    // three tabs with a box: a library change redraws them from one library load, not one each
    const more = [await ctx.newPage(), await ctx.newPage()];
    for (const p of more) await p.goto('https://arenascan.com/manga/e2e-seen/');
    for (let i = 0; i < 50 && (await sw.evaluate(async () => (await chrome.storage.session.get('boxTabs')).boxTabs?.length || 0)) < 3; i++) await new Promise((r) => setTimeout(r, 100));
    const loads = await sw.evaluate(async (id) => {
      const store = self.shiori.store, real = store.withLock;
      let n = 0;
      store.withLock = function (fn, ...a) { if (String(fn).includes('cfg.pageIndicator')) n++; return real.call(this, fn, ...a); };
      try {
        const score = (await store.getEntry(id)).score === 2 ? 3 : 2; // a change, whatever it was
        await self.shiori.handlers.edit({ id, patch: { score } });
        await new Promise((r) => setTimeout(r, 1500));
      } finally { store.withLock = real; }
      return n;
    }, seenEntry.id);
    assert.ok(loads >= 1 && loads < 3, `${loads} library loads for 3 boxes`);
    for (const p of more) await p.close();
    // the site's own in-page navigation to its main page: no box left behind
    await rd.evaluate(() => history.pushState({}, '', '/'));
    for (let i = 0; i < 30 && shown; i++) { shown = await readIndicator(); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(shown, null);
    await rd.close();
  });

  await t.test('Sync settings → Help: how sync works, setup per cloud, and what works and what does not', async () => {
    await app.click('#openSettings'); await app.click('#menu button[data-tab=settings]');
    await app.click('#syncHelpOpen');
    await app.waitForFunction(() => document.querySelector('dialog#syncHelp').open);
    const text = await app.textContent('#syncHelp');
    for (const part of [/How it works/, /library\.json/, /backups/, /Nextcloud/, /Google Drive, Dropbox, OneDrive/, /If it doesn't work/]) assert.match(text, part);
    assert.ok(await app.$eval('#syncHelp .help-body', (b) => b.scrollHeight > b.clientHeight || b.getBoundingClientRect().bottom <= innerHeight), 'the help scrolls inside the window');
    await app.click('#syncHelp button[aria-label="Close help"]');
    await app.waitForFunction(() => !document.querySelector('dialog#syncHelp').open);
    if (process.env.SHIORI_SHOTS) {
      await app.click('#syncHelpOpen');
      await new Promise((r) => setTimeout(r, 400)); // past the opening animation
      await app.screenshot({ path: process.env.SHIORI_SHOTS + '/sync-help.png' });
      await app.$eval('#syncHelp .help-body', (b) => { b.scrollTop = b.scrollHeight * 0.42; });
      await app.screenshot({ path: process.env.SHIORI_SHOTS + '/sync-help-table.png' });
      await app.keyboard.press('Escape');
      await app.screenshot({ path: process.env.SHIORI_SHOTS + '/sync-settings.png', fullPage: true });
    }
    // Copy diagnostics: shown before it is pasted anywhere; versions and counts, no series names
    await app.click('#copyDiag');
    await app.waitForSelector('#diagText:not([hidden])');
    const diag = await app.inputValue('#diagText');
    assert.match(diag, new RegExp(`^Shiori ${JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')).version.replace(/\./g, '\\.')}\\n`));
    const { size, names } = await sw.evaluate(async () => {
      const lib = await self.shiori.store.loadLibrary();
      return { size: lib.entries.size, names: [...lib.entries.values()].map((e) => e.name).filter((n) => typeof n === 'string' && n.length > 3) };
    });
    assert.match(diag, new RegExp(`Library: ${size} series`));
    assert.ok(names.length > 0);
    for (const n of names) assert.ok(!diag.includes(n), `diagnostics name a series: ${n}`);
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('Sync settings without a server: release checks and their folder save, and the badge counts the new folder', async () => {
    const unreadIn = (folder) => sw.evaluate(async (f) => [...(await self.shiori.store.loadLibrary()).entries.values()]
      .filter((e) => e.folder === f && e.latest?.chap > e.progress?.chap).length, folder);
    const [n1, n2] = [await unreadIn(1), await unreadIn(2)];
    assert.notEqual(n1, n2, 'the test needs folders whose counts differ');
    const save = async (checks, folder) => {
      await app.click('#openSettings'); await app.click('#menu button[data-tab=settings]');
      assert.equal(await app.inputValue('#settings [name=davUrl]'), '');
      await app.setChecked('#settings [name=releaseChecks]', checks);
      await app.selectOption('#settings [name=releaseFolder]', String(folder));
      await app.click('#settings button[type=submit]');
      await app.waitForFunction(() => document.querySelector('#settingsMsg').textContent === 'Saved.');
      const cfg = await sw.evaluate(() => self.shiori.store.getConfig());
      assert.deepEqual([cfg.releaseChecks, cfg.releaseFolder], [checks, folder]);
    };
    const badgeIs = async (n) => {
      let b;
      for (let i = 0; i < 50 && b !== (n ? String(n) : ''); i++) { b = await sw.evaluate(() => chrome.action.getBadgeText({})); await new Promise((r) => setTimeout(r, 100)); }
      assert.equal(b, n ? String(n) : '');
    };
    // the answers come late: what you pick while the form fills in stays, and "Saved." is about this save, not the one before
    await sw.evaluate(() => { const H = self.shiori.handlers, { state, saveSettings } = H; self.shiori.quick = { state, saveSettings }; for (const [n, f] of Object.entries(self.shiori.quick)) H[n] = async (...a) => { await new Promise((r) => setTimeout(r, 150)); return f.apply(H, a); }; });
    try {
      await save(false, 2);
      await badgeIs(n2);
      await save(true, 1);
      await badgeIs(n1);
    } finally { await sw.evaluate(() => Object.assign(self.shiori.handlers, self.shiori.quick)); }
    await app.click('#folderTabs button[data-folder=""]');
    // the popup lists them before their covers come (at 2,000 unread, waiting for all the covers took seconds)
    await sw.evaluate(() => { self.shiori.realCovers = self.shiori.handlers.covers; self.shiori.handlers.covers = async (m) => { await new Promise((r) => setTimeout(r, 5000)); return self.shiori.realCovers(m); }; });
    const pop = await ctx.newPage();
    try {
      await pop.goto(`${base}/src/popup/popup.html`);
      await pop.waitForFunction((n) => document.querySelectorAll('#unread li .title').length === n, n1, { timeout: 4000 });
      assert.equal(await pop.$$eval('#unread img.thumb', (l) => l.length), 0);
      await pop.waitForFunction(() => document.querySelectorAll('#unread img.thumb').length > 0, null, { timeout: 12000 });
      // nothing new: what it says about the checks is what they do (99: a folder with no series)
      for (const [releaseChecks, says] of [[true, /run every 6 h/], [false, /checks are off/]]) {
        await sw.evaluate((c) => self.shiori.store.setConfig(c), { releaseChecks, releaseFolder: 99 });
        await pop.reload();
        await pop.waitForSelector('#unread li');
        assert.match(await pop.textContent('#unread'), says);
      }
    } finally {
      await sw.evaluate(async () => { self.shiori.handlers.covers = self.shiori.realCovers; await self.shiori.store.setConfig({ releaseChecks: true, releaseFolder: 1 }); });
      await pop.close();
    }
  });

  await t.test(`settings + sync writes Shiori/library.json to ${env ? env.name : 'the server'}`, { skip: !env && 'no WebDAV server configured (test/opencloud/start.sh)' }, async () => {
    const dav = new WebDav(env);
    await dav.delete('Shiori').catch(() => {});
    await app.click('#openSettings'); await app.click('#menu button[data-tab=settings]');
    await app.fill('#settings [name=davUrl]', env.url);
    await app.fill('#settings [name=user]', env.user);
    await app.fill('#settings [name=token]', env.token);
    await app.click('#test');
    await app.waitForFunction(() => /Connected|error|HTTP|check/i.test(document.querySelector('#settingsMsg').textContent));
    assert.match(await app.textContent('#settingsMsg'), /Connected/);
    await app.click('#settings button[type=submit]');
    await app.waitForFunction(() => document.querySelector('#settingsMsg').textContent === 'Saved.');
    const r = await sw.evaluate(() => self.shiori.runSync('manual'));
    assert.equal(r.ok, true, JSON.stringify(r));

    const doc = await dav.getText('Shiori/library.json');
    assert.ok(doc, 'library.json exists');
    const lib = fromDoc(doc.text);
    assert.equal(lib.entries.size, expected + 3); // + the series pinned above (Arena, Comix, read-before-pin)
    const covers = await dav.propfind('Shiori/covers/', 1);
    assert.ok(covers.filter((x) => !x.self).length >= parseExport(fixture.text).imgs.size);
    // the token never lands in synced data or in plain settings
    assert.ok(!doc.text.includes(env.token));
    const stored = await sw.evaluate(async () => JSON.stringify(await chrome.storage.local.get('cfg')));
    assert.ok(!stored.includes(env.token));
    // the later steps run without sync, as they do when no server is configured (the backup reminder needs that)
    await sw.evaluate(() => self.shiori.handlers.saveSettings({ cfg: { davUrl: '', user: '' }, token: null }));
    await dav.delete('Shiori').catch(() => {});
  });

  await t.test('moving a series to another site keeps progress and folder, shows the new site', async () => {
    await app.click('#folderTabs button[data-folder=""]');
    // a failed new-chapter check says why in the series window, not only in a tooltip on the tile
    const firstId = await app.getAttribute('#grid .tile >> nth=0', 'data-id');
    await sw.evaluate(async (id) => { const { relerr = {} } = await chrome.storage.local.get('relerr'); relerr[id] = { at: Date.now(), error: 'The site didn’t answer' }; await chrome.storage.local.set({ relerr }); }, firstId);
    await app.reload();
    await app.click('#folderTabs button[data-folder=""]');
    await app.click(`#grid .tile[data-id="${firstId}"]`);
    await app.waitForSelector('dialog#edit[open]');
    assert.match(await app.textContent('#edit .ed-progress'), /Last check failed just now: The site didn’t answer/);
    await sw.evaluate(async (id) => { const { relerr = {} } = await chrome.storage.local.get('relerr'); delete relerr[id]; await chrome.storage.local.set({ relerr }); }, firstId);
    const title = await app.textContent('#edit .ed-title');
    const progress = await app.textContent('#edit .ed-progress .num');
    const folder = await app.textContent('#edit .line .chip >> nth=1');
    await app.click('#edit .edit-toggle');
    // first in the edit form: the site and a visible "Move to another site…"; no URL field to type into
    assert.equal(await app.$('#edit input[type=url]:not([aria-label])'), null, 'no manual series URL field');
    assert.equal(await app.isVisible('#edit input[aria-label="Address of the series on the new site"]'), false);
    await app.click('#edit .move-open');
    assert.equal(await app.isVisible('#edit input[aria-label="Address of the series on the new site"]'), true);
    await app.click('#edit .move-panel button:text-is("Cancel")'); // the keyboard focus goes back to the button that opened it
    assert.equal(await app.evaluate(() => document.activeElement?.className), 'move-open');
    await app.click('#edit .move-open');
    await app.fill('#edit input[aria-label="Address of the series on the new site"]', 'https://manga.example.org/series/moved-here/');
    // Move saves your other edits first; a bad chapter number stops it before anything is saved (the rename here)
    const editId = await app.$eval('#grid .tile >> nth=0', (t) => t.dataset.id);
    await app.fill('#edit label:has-text("Name") input', 'Half saved?');
    await app.fill('#edit label:has-text("Progress (chapter)") input', '-3');
    await app.click('#edit button:text-is("Move")');
    await app.waitForFunction(() => document.activeElement?.validity?.rangeUnderflow); // the browser says so at the field, as for Save
    await app.waitForTimeout(300);
    assert.equal(await app.textContent('#edit .ed-foot [role=status]'), '', 'no move on its way');
    assert.equal((await sw.evaluate((i) => self.shiori.store.getEntry(i), editId)).name, title, 'the rename was not saved');
    await app.fill('#edit label:has-text("Name") input', title);
    await app.fill('#edit label:has-text("Progress (chapter)") input', progress);
    await app.click('#edit button:text-is("Move")');
    await app.waitForFunction(() => document.querySelector('#edit .chip.site')?.textContent === 'manga.example.org');
    assert.equal(await app.textContent('#edit .ed-title'), title);
    assert.equal(await app.textContent('#edit .ed-progress .num'), progress);
    assert.equal(await app.textContent('#edit .line .chip >> nth=1'), folder);
    await app.keyboard.press('Escape');
  });

  await t.test('the series window: a series finished before, moved to Completed again, asks to keep that date or use today', async () => {
    const id = await app.$eval('#grid .tile >> nth=0', (t) => t.dataset.id);
    const was = Date.UTC(2025, 2, 12, 12);
    await sw.evaluate(([i, t]) => self.shiori.handlers.edit({ id: i, patch: { folder: 1, endTs: t } }), [id, was]);
    const open = async () => {
      await new Promise((r) => setTimeout(r, 700)); // the library page reloads after a change
      await app.click(`#grid .tile[data-id="${id}"]`);
      await app.waitForSelector('dialog#edit[open]');
      await app.click('#edit .edit-toggle');
      await app.selectOption('#edit label:has-text("Folder") select', '4');
      await app.click('#edit button[type=submit]');
      await app.waitForSelector('dialog#confirm[open]');
      assert.match(await app.textContent('#confirm .c-body'), /finished this series on .*Keep that date, or use today\?/);
    };
    // Keep (also Escape or a click outside): moved, the date stays
    await open();
    assert.equal(await app.textContent('#confirm button[value=cancel]'), `Keep ${await app.evaluate((t) => new Date(t).toLocaleDateString(), was)}`);
    await app.click('#confirm button[value=cancel]');
    await app.waitForSelector('dialog#edit', { state: 'hidden' });
    let e = await sw.evaluate((i) => self.shiori.store.getEntry(i), id);
    assert.deepEqual([e.folder, e.endTs], [4, was]);
    // Use today: replaced
    await sw.evaluate((i) => self.shiori.handlers.edit({ id: i, patch: { folder: 1 } }), id);
    assert.equal((await sw.evaluate((i) => self.shiori.store.getEntry(i), id)).endTs, was, 'leaving Completed keeps the date');
    const before = Date.now();
    await open();
    await app.click('#confirm .c-ok');
    await app.waitForSelector('dialog#edit', { state: 'hidden' });
    e = await sw.evaluate((i) => self.shiori.store.getEntry(i), id);
    assert.equal(e.folder, 4);
    assert.ok(e.endTs >= before, 'today');
    // the other confirmations still say Cancel
    assert.equal(await app.evaluate(async () => { const { confirmBox } = await import('./shared.js'); const p = confirmBox('t', 'b', 'OK'); const l = document.querySelector('#confirm button[value=cancel]').textContent; document.querySelector('#confirm').close(); await p; return l; }), 'Cancel');
  });

  await t.test('the series window: an emptied Progress is not saved as "nothing changed": it asks for a number, and nothing else is saved yet', async () => {
    const before = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.folder === 1 && e.progress?.chap > 0));
    await app.click(`#grid .tile[data-id="${before.id}"]`);
    await app.waitForSelector('dialog#edit[open]');
    await app.click('#edit .edit-toggle');
    await app.fill('#edit label:has-text("Progress") input', '');
    await app.fill('#edit label:has-text("Score") input', '3');
    await app.click('#edit button[type=submit]');
    await app.waitForFunction(() => /Enter a chapter number/.test(document.querySelector('#edit .ed-foot .small')?.textContent || ''), null, { timeout: 5000 });
    assert.equal(await app.evaluate(() => document.querySelector('#edit').open), true);
    assert.deepEqual(await sw.evaluate((i) => self.shiori.store.getEntry(i), before.id), before);
    await app.keyboard.press('Escape'); await app.keyboard.press('Escape');
    await app.waitForSelector('dialog#edit', { state: 'hidden' });
  });

  await t.test('the series window: a tag another series spells otherwise shows ticked, and stays when you change the tags', async () => {
    // the page's first series is where the tag list takes a spelling from
    const [a, b] = await app.evaluate(async () => (await import('./shared.js')).state.lib.entries.slice(0, 2).map((e) => e.id));
    const was = await sw.evaluate(async (ids) => { const l = await self.shiori.store.loadLibrary(); return ids.map((i) => l.entries.get(i).tags); }, [a, b]);
    const setTags = (tags) => sw.evaluate(([ids, tags]) => self.shiori.store.withLock(async () => { // as an import brings them
      const lib = await self.shiori.store.loadLibrary();
      ids.forEach((i, n) => lib.entries.set(i, { ...lib.entries.get(i), tags: tags[n] }));
      await self.shiori.store.saveLibrary(lib);
    }), [[a, b], tags]);
    await setTags([['Rival Arc'], ['Rival arc']]);
    try {
      await new Promise((r) => setTimeout(r, 700)); // the library page reloads after a change
      await app.click('#folderTabs button[data-folder=""]');
      await app.click(`#grid .tile[data-id="${b}"]`);
      await app.waitForSelector('dialog#edit[open]');
      await app.click('#edit .edit-toggle');
      const ticked = (v) => app.$eval(`#edit .tagpick input[value="${v}"]`, (x) => x.checked).catch(() => 'no such tag');
      assert.equal(await ticked('Rival arc'), true);
      await app.click('#edit .tagpick summary');
      await app.check('#edit .tagpick input[value="Action"]');
      await app.click('#edit button[type=submit]');
      await app.waitForSelector('dialog#edit', { state: 'hidden' });
      assert.deepEqual((await sw.evaluate((i) => self.shiori.store.getEntry(i), b)).tags, ['Rival arc', 'Action']);
    } finally {
      await app.evaluate(() => document.querySelector('dialog#edit[open]')?.close()); // (a step that failed left it open)
      await setTags(was);
    }
  });

  await t.test('the series window opens for a series whose dates an import brought as text or out of range', async () => {
    const id = await app.evaluate(async () => (await import('./shared.js')).state.lib.entries[0].id);
    const was = await sw.evaluate((i) => self.shiori.store.getEntry(i), id);
    const put = (e) => sw.evaluate((e) => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary();
      lib.entries.set(e.id, e);
      await self.shiori.store.saveLibrary(lib);
    }), e);
    await put({ ...was, startTs: '2024-05-31', endTs: 1e20 }); // (MangaPin's importer keeps them)
    try {
      await new Promise((r) => setTimeout(r, 700)); // the library page reloads after a change
      await app.click(`#grid .tile[data-id="${id}"]`);
      await app.waitForSelector('dialog#edit[open]', { timeout: 3000 });
      await app.click('#edit .edit-toggle');
      assert.deepEqual([await app.inputValue('#edit input[type=date] >> nth=0'), await app.inputValue('#edit input[type=date] >> nth=1')], ['', '']);
      await app.keyboard.press('Escape');
      await app.waitForSelector('dialog#edit', { state: 'hidden' });
    } finally {
      await app.evaluate(() => document.querySelector('dialog#edit[open]')?.close()); // (a step that failed left it open)
      await put(was);
    }
  });

  await t.test('a series without a cover gets one uploaded from a file', async () => {
    await app.click('#folderTabs button[data-folder=""]');
    await app.click('#grid .tile >> nth=0');
    await app.waitForSelector('dialog#edit[open]');
    const id = await app.$eval('#edit .ed-title', (el) => el.textContent);
    const png = Buffer.from(await app.evaluate(async () => {
      const c = new OffscreenCanvas(300, 420); const g = c.getContext('2d'); g.fillStyle = '#884422'; g.fillRect(0, 0, 300, 420);
      return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
    }));
    await app.click('#edit .edit-toggle');
    await app.fill('#edit .ed-body input[type=number][step=any]:not([min])', '7'); // an unsaved edit (score)
    await app.setInputFiles('#edit input[type=file]', { name: 'cover.png', mimeType: 'image/png', buffer: png });
    // the cover changes in the open window: still editing, the unsaved score still there
    const t0 = Date.now();
    await app.waitForFunction(() => document.querySelector('#edit .ed-foot .small')?.textContent === 'Cover changed.'); // a sync may be running
    if (Date.now() - t0 > 2000) console.log(`# cover change took ${Date.now() - t0} ms`);
    await app.waitForSelector('dialog#edit[open] .ed-cover img.cover');
    assert.equal(await app.evaluate(() => document.querySelector('#edit').classList.contains('editing')), true);
    assert.equal(await app.inputValue('#edit .ed-body input[type=number][step=any]:not([min])'), '7');
    assert.equal(await app.textContent('#edit .ed-title'), id);
    await Promise.all([app.waitForEvent('filechooser'), app.click('#edit button:has-text("Upload image")')]);
    assert.equal(await app.$eval('#edit input[type=file]', (el) => el.files.length), 0, 'the same file can be picked again');
    await app.keyboard.press('Escape'); // unsaved edits: the first Escape warns
    await app.keyboard.press('Escape');
    await app.waitForFunction(() => !document.querySelector('dialog#edit').open);

    // "Find cover" for the comix series pinned earlier: its page's embedded poster, served locally
    // on the domain Shiori uses for comix now (comix.to is only a legacy host): never the live site
    const cxHost = `https://${SITES.comix.host}`;
    let pageHits = 0;
    await ctx.route(`${cxHost}/title/1j7n-*`, (r) => (pageHits++, r.fulfill({ status: 200, contentType: 'text/html', body: readFileSync(join(SITE_FIXTURES, 'comix-series.html'), 'utf8') })));
    await ctx.route(`${cxHost}/images/**`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
    const comixId = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.siteId === 'comix' && e.slug.startsWith('1j7n'))?.id);
    assert.ok(comixId, 'the comix series pinned earlier');
    const before = await sw.evaluate(async (i) => (await self.shiori.store.getEntry(i)).img, comixId);
    const r = await sw.evaluate((i) => self.shiori.handlers.findCover({ id: i }), comixId);
    const after = await sw.evaluate(async (i) => (await self.shiori.store.getEntry(i)).img, comixId);
    assert.ok(pageHits >= 1, 'the series page came from the route, not the network'); // a release check may fetch it too
    assert.match(after, /^local:\d+:[0-9a-f]{32}\.webp$/);
    assert.equal(after, r.key);
    assert.notEqual(after, before);
  });

  await t.test('Settings: theme and accent for all of Shiori, reading indicator on/off, applied and saved as you pick', async () => {
    const cfgIs = async (want) => { // saved in the background (each pick saves on its own)
      for (let i = 0; i < 50; i++) {
        const c = await sw.evaluate(async () => (await self.shiori.store.getConfig()));
        if (Object.entries(want).every(([k, v]) => c[k] === v)) return c;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('settings not saved: ' + JSON.stringify(want));
    };
    await app.click('#openSettings'); await app.click('#menu button[data-tab=prefs]');
    assert.equal(await app.$('#prefs button[type=submit]'), null, 'no Save button');
    assert.equal(await app.textContent('#shortcutKey'), 'not set'); // you choose the keys (chrome://extensions/shortcuts)
    await app.check('#prefs input[name=theme][value=dark]');
    assert.equal(await app.evaluate(() => document.documentElement.dataset.theme), 'dark', 'applies at once');
    await app.check('#prefs input[name=accent][value="#2563eb"]');
    await app.waitForFunction(() => document.documentElement.style.getPropertyValue('--ai') === '#2563eb');
    const cfg = await cfgIs({ theme: 'dark', accent: '#2563eb', pageIndicator: true });
    assert.deepEqual([cfg.theme, cfg.accent, cfg.pageIndicator], ['dark', '#2563eb', true]);
    await app.waitForFunction(() => document.querySelector('#prefsMsg')?.textContent === 'Saved.');
    // the whole page follows: dark theme forced, the accent on Shiori's buttons
    assert.equal(await app.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(23, 22, 20)');
    assert.equal(await app.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ai').trim()), '#2563eb');
    // the popup too, from its first paint (theme-boot.js reads the cached look)
    const pop = await ctx.newPage();
    await pop.goto(`${base}/src/popup/popup.html`);
    assert.equal(await pop.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.equal(await pop.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ai').trim()), '#2563eb');
    await pop.close();
    // a background still running an older version answers but ignores settings it doesn't know:
    // that must not read as "Saved.", and the page goes back to what is really saved
    await sw.evaluate(() => { self.shiori.realSavePrefs = self.shiori.handlers.savePrefs; self.shiori.handlers.savePrefs = async () => ({ cfg: await self.shiori.store.getConfig() }); });
    await app.click('#openSettings'); await app.click('#menu button[data-tab=prefs]');
    await app.click('#prefs input[name=accent][value="#15803d"]'); // not check(): the page undoes it
    await app.waitForFunction(() => /Reload the extension/.test(document.querySelector('#prefsMsg')?.textContent || ''));
    assert.equal(await app.evaluate(() => document.documentElement.style.getPropertyValue('--ai')), '#2563eb');
    assert.equal(await app.isChecked('#prefs input[name=accent][value="#2563eb"]'), true);
    await sw.evaluate(() => { self.shiori.handlers.savePrefs = self.shiori.realSavePrefs; });
    // Light really is light, also in browsers that darken light websites automatically
    await app.check('#prefs input[name=theme][value=light]');
    await app.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    assert.equal(await app.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light only');
    assert.equal(await app.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(243, 236, 226)');
    await cfgIs({ theme: 'light' });
    // a reload on its way when you pick read the settings from before: landing after the pick, it must not undo it
    await sw.evaluate(() => {
      const h = self.shiori.handlers;
      self.shiori.real = { library: h.library }; self.shiori.asked = 0;
      h.library = async (m) => { self.shiori.asked++; await new Promise((r) => setTimeout(r, 1500)); return self.shiori.real.library(m); };
      chrome.runtime.sendMessage({ type: 'changed', what: 'library' }).catch(() => {});
    });
    await sw.evaluate(() => new Promise((done) => { const t = setInterval(() => { if (self.shiori.asked) { clearInterval(t); done(); } }, 20); }));
    await app.waitForTimeout(300); // its settings have been read; its library is still on the way
    await app.check('#prefs input[name=theme][value=dark]');
    await cfgIs({ theme: 'dark' });
    await app.waitForTimeout(2000);
    assert.equal(await app.evaluate(() => document.documentElement.dataset.theme), 'dark', 'the pick outlives the reload that was on its way');
    await sw.evaluate(() => Object.assign(self.shiori.handlers, self.shiori.real));
    // back to the defaults for the tests after this one
    await app.check('#prefs input[name=theme][value=auto]');
    await app.check('#prefs input[name=accent][value=""]');
    await app.waitForFunction(() => !document.documentElement.dataset.theme && !document.documentElement.style.getPropertyValue('--ai'));
    await cfgIs({ theme: 'auto', accent: '' });
    assert.equal(await app.$$eval('.labels .card[data-kind=folder] .rows .row', (r) => r.length) >= 5, true, 'folder names live here now');
    // a folder name typed but not saved yet survives a look at another tab
    const nameBox = '.labels .card[data-kind=folder] .rows .row:first-child input.grow';
    const was = await app.inputValue(nameBox);
    await app.fill(nameBox, 'Typed not saved');
    await app.click('#settingsNav .tab[data-tab=stats]');
    await app.click('#settingsNav .tab[data-tab=prefs]');
    assert.equal(await app.inputValue(nameBox), 'Typed not saved');
    await app.fill(nameBox, was);
    assert.equal(await app.evaluate(() => !!globalThis.__shioriIndicator), false, 'no indicator box on Shiori\'s own pages');
    await app.uncheck('#prefs input[name=pageIndicator]');
    await cfgIs({ pageIndicator: false });
    await app.check('#prefs input[name=pageIndicator]');
    await cfgIs({ pageIndicator: true });
    await app.click('#folderTabs button[data-folder=""]');
    // a folder name you save wins over the one it replaced, also one another PC stamped with its clock ahead
    const named = await sw.evaluate(async () => {
      const store = self.shiori.store;
      const set = (v) => store.withLock(async () => { const lib = await store.loadLibrary(); lib.labels = { ...lib.labels, folder: { ...lib.labels?.folder, 1: v } }; await store.saveLibrary(lib); });
      const orig = (await store.loadLibrary()).labels?.folder?.[1];
      const ahead = Date.now() + 9 * 60e3; // (sync allows 10 min either way)
      await set({ name: 'From the other PC', ts: ahead });
      await self.shiori.handlers.saveLabels({ labels: { folder: { 1: 'Mine' } }, base: { folder: { 1: 'From the other PC' } } });
      const l = (await store.loadLibrary()).labels.folder[1];
      await set(orig);
      return { name: l.name, wins: l.ts > ahead };
    });
    assert.deepEqual(named, { name: 'Mine', wins: true }, 'the next sync would undo the rename');
  });

  await t.test('Settings: a pick changes only that setting (another library tab, or one opened while the library loads)', async () => {
    const getCfg = () => sw.evaluate(() => self.shiori.store.getConfig());
    const cfgIs = async (k, v) => { for (let i = 0; i < 50 && (await getCfg())[k] !== v; i++) await new Promise((r) => setTimeout(r, 100)); assert.equal((await getCfg())[k], v); };
    const c0 = await getCfg();
    const theme = c0.theme === 'dark' ? 'light' : 'dark', side = c0.boxSide === 'left' ? 'right' : 'left';
    const other = await ctx.newPage(), slow = await ctx.newPage();
    try {
      // a second library tab, its Settings open: the theme you pick in the first is older news there
      await other.goto(`${base}/src/app/app.html`);
      await other.waitForSelector('#folderTabs .tab .count', { state: 'attached' }); // loaded
      await other.click('#openSettings'); await other.click('#menu button[data-tab=prefs]');
      await app.click('#openSettings'); await app.click('#menu button[data-tab=prefs]');
      await app.check(`#prefs input[name=theme][value=${theme}]`);
      await cfgIs('theme', theme);
      await other.check(`#prefs input[name=boxSide][value=${side}]`);
      await cfgIs('boxSide', side);
      assert.equal((await getCfg()).theme, theme, 'the other tab sent its older theme back');
      // opened while a big library still loads: the page shows your settings once it has them, and a Save
      // with the folder list still empty keeps the folder release checks count
      await sw.evaluate(() => self.shiori.store.setConfig({ pageIndicator: true, releaseFolder: 2 }));
      await sw.evaluate(() => { self.shiori.realLibrary = self.shiori.handlers.library; self.shiori.handlers.library = async (m) => { await new Promise((r) => setTimeout(r, 1500)); return self.shiori.realLibrary(m); }; });
      await slow.goto(`${base}/src/app/app.html`);
      await slow.click('#openSettings'); await slow.click('#menu button[data-tab=prefs]');
      await slow.waitForSelector('#folderTabs .tab .count', { state: 'attached' }); // loaded
      assert.equal(await slow.isChecked('#prefs [name=pageIndicator]'), true, 'the form, drawn before the settings came, is drawn again');
      await slow.click('#openSettings'); await slow.click('#menu button[data-tab=settings]');
      await slow.evaluate(() => document.querySelector('#settings [name=releaseFolder]').replaceChildren()); // (as while it loads)
      await slow.click('#settings button[type=submit]');
      await slow.waitForFunction(() => document.querySelector('#settingsMsg').textContent === 'Saved.');
      assert.equal((await getCfg()).releaseFolder, 2);
    } finally {
      await sw.evaluate(() => { if (self.shiori.realLibrary) self.shiori.handlers.library = self.shiori.realLibrary; });
      await other.close(); await slow.close();
      await sw.evaluate((c) => self.shiori.store.setConfig(c), { theme: c0.theme, boxSide: c0.boxSide, releaseFolder: c0.releaseFolder, pageIndicator: c0.pageIndicator });
    }
  });

  await t.test('reading box: a small tab while reading (next chapter one click away), full or on the left when set', async () => {
    const pg = await ctx.newPage();
    await pg.goto('https://arenascan.com/e2e-pin-test-chapter-41/');
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://arenascan.com/e2e-pin-test-chapter-41/' }))[0].id);
    const inTab = (fn, ...args) => sw.evaluate(async ([id, src, args]) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('args', `return (${src})(globalThis.__shioriIndicator, ...args)`), args: [args] }))[0].result, [tabId, fn.toString(), args]);
    const until = async (fn, what) => { for (let i = 0; i < 80; i++) { const v = await inTab(fn).catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('box never showed ' + what); };
    // the small tab on the right edge: ribbon and chapter number
    const r = await until((st) => { const t = st && st.root && st.root.querySelector('.tab'); if (!t) return null; const b = t.getBoundingClientRect(); return { text: st.text(), x: b.x + b.width / 2, y: b.y + b.height / 2, right: innerWidth - b.right }; }, 'the tab');
    assert.equal(r.text, '41');
    assert.ok(r.right < 2, 'on the right edge');
    // the mouse coming near opens it; going away closes it (by distance: no flicker over the edge)
    const isOpen = () => inTab((st) => !!st.root.querySelector('.box'));
    const waitOpen = async (want, what) => { for (let i = 0; i < 40; i++) { if ((await isOpen()) === want) return; await new Promise((res) => setTimeout(res, 50)); } throw new Error(what); };
    await pg.mouse.move(r.x - 300, r.y); await pg.mouse.move(r.x - 30, r.y, { steps: 4 });
    await waitOpen(true, 'opens when the mouse comes near');
    const opened = await inTab((st) => st.text());
    assert.match(opened, /^A Portrait of PrideReading · (reading|saved)Chapter 41/); // the series Shiori matched, by name
    // Undo the automatic save (a peek is not a read): back to 40, the chapter waits for Save ch 41
    const pinId = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.slug === 'e2e-pin-test').id);
    const prog = () => sw.evaluate(async (id) => (await self.shiori.store.getEntry(id)).progress.chap, pinId);
    for (let i = 0; i < 80 && (await prog()) !== 41; i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(await until((st) => /Undo/.test((st.root.querySelector('.box') ? st.text() : '')) || null, 'Undo'), true);
    // a page turn (a reader that puts its page in the address): still this chapter's Undo, at once (not only once
    // the page has counted again, 5 s later)
    await pg.evaluate(() => history.replaceState({}, '', location.pathname + '?page=1'));
    await new Promise((res) => setTimeout(res, 1000)); // (the box is drawn again for that address, small)
    if (!(await isOpen())) { await pg.mouse.move(r.x - 300, r.y); await pg.mouse.move(r.x - 30, r.y, { steps: 4 }); await waitOpen(true, 'reopen after the page turn'); }
    assert.equal(await inTab((st) => /Undo/.test(st.text())), true, 'Undo on another page of the chapter');
    await inTab((st) => st.click('undo'));
    for (let i = 0; i < 50 && (await prog()) !== 40; i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(await prog(), 40);
    assert.match(await until((st) => /not saved/.test(st.text()) && st.text(), 'not saved after Undo'), /not savedChapter 41.*Save ch 41/);
    // a reader changing its own address (?page=2) does not save the chapter you took back
    await pg.evaluate(() => history.replaceState({}, '', location.pathname + '?page=2'));
    await new Promise((res) => setTimeout(res, 6000));
    assert.equal(await prog(), 40, 'an Undone chapter is not saved again by itself');
    await until((st) => /not saved/.test(st.text()) ? true : null, 'not saved after the address change');
    await inTab((st) => st.click('confirm'));
    for (let i = 0; i < 50 && (await prog()) !== 41; i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(await prog(), 41, 'Save after Undo puts it back');
    // Esc closes the open box and gives the keys back to the page
    await until((st) => st.text && !/not saved|Saving/.test(st.text()) ? true : null, 'the saved state');
    if (!(await isOpen())) { await pg.mouse.move(r.x - 300, r.y); await pg.mouse.move(r.x - 30, r.y, { steps: 4 }); await waitOpen(true, 'reopen'); }
    await inTab((st) => st.root.querySelector('[data-act=edit]').focus());
    await pg.keyboard.press('Escape');
    await waitOpen(false, 'Esc closes it');
    assert.equal(await inTab((st) => st.root.activeElement === null), true, 'Esc gives focus back to the page');
    await pg.mouse.move(200, 200, { steps: 4 });
    await pg.mouse.move(r.x - 60, r.y, { steps: 3 }); // still near the open box
    await new Promise((res) => setTimeout(res, 500));
    assert.equal(await isOpen(), true, 'stays open near the box');
    await pg.mouse.move(200, 200, { steps: 4 });
    await waitOpen(false, 'closes when the mouse is away');
    // × closes it and it stays closed under the mouse until the mouse has been away
    await pg.mouse.move(r.x, r.y, { steps: 4 });
    await waitOpen(true, 'opens again');
    const xr = await inTab((st) => { const b = st.root.querySelector('.box > .x').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await pg.mouse.click(xr.x, xr.y); // a real click: focus goes back to the page, so the site's keys work
    await new Promise((res) => setTimeout(res, 500));
    assert.equal(await isOpen(), false, '× is not undone by the mouse still being there');
    assert.equal(await inTab((st) => st.root.activeElement === null), true, 'no focus left in the box after a mouse click');
    await pg.mouse.move(200, 200, { steps: 4 }); await pg.mouse.move(r.x, r.y, { steps: 4 });
    await waitOpen(true, 'opens after the mouse was away');
    // Pin / Edit and Cancel keep the mechanic working
    await inTab((st) => st.click('edit'));
    await inTab((st) => st.click('cancel'));
    await pg.mouse.move(200, 200, { steps: 4 });
    await waitOpen(false, 'closes after Cancel');
    await pg.mouse.move(r.x, r.y, { steps: 4 });
    await waitOpen(true, 'opens after Cancel');
    // Settings: no opening on mouse-near; a click opens, a click elsewhere closes
    await sw.evaluate(() => self.shiori.handlers.savePrefs({ prefs: { boxHover: false } }));
    await pg.mouse.move(200, 200, { steps: 4 });
    await waitOpen(false, 'closes');
    await new Promise((res) => setTimeout(res, 700)); // the redraw with the new setting
    await pg.mouse.move(r.x, r.y, { steps: 4 });
    await new Promise((res) => setTimeout(res, 500));
    assert.equal(await isOpen(), false, 'click only: the mouse near does not open it');
    await inTab((st) => st.click('expand'));
    await waitOpen(true, 'a click opens it');
    await pg.mouse.click(100, 100);
    await waitOpen(false, 'a click elsewhere closes it');
    await sw.evaluate(() => self.shiori.handlers.savePrefs({ prefs: { boxHover: true } }));
    // Settings: always full, on the left
    await sw.evaluate(() => self.shiori.handlers.savePrefs({ prefs: { boxMode: 'full', boxSide: 'left' } }));
    await pg.reload(); // × earlier made it small on that page (it stays small there); a new page starts fresh
    await pg.mouse.move(5, 5);
    const left = await until((st) => { const b = st.root.querySelector('.box:not(.open)'); return b && b.getBoundingClientRect().left < 40 ? b.getBoundingClientRect().left + 1 : null; }, 'the full box on the left');
    assert.ok(left < 41);
    assert.equal(await inTab((st) => !!st.root.querySelector('.tab')), false, 'always full: no tab');
    await sw.evaluate(() => self.shiori.handlers.savePrefs({ prefs: { boxMode: 'compact', boxSide: 'right' } }));
    await pg.close();
  });

  await t.test('reading box main button: next chapter also when re-reading, newest read on a finished series', async () => {
    // a chapter page that links its neighbours (as readers do)
    await ctx.route('https://arenascan.com/e2e-pin-test-chapter-8/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>ch 8</title><a href="/e2e-pin-test-chapter-7/">prev</a><a href="/e2e-pin-test-chapter-9/">next</a>' }));
    const id = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.slug === 'e2e-pin-test').id);
    assert.equal((await sw.evaluate(async (i) => self.shiori.store.getEntry(i), id)).progress.chap, 41); // read up to 41
    const pg = await ctx.newPage();
    await pg.goto('https://arenascan.com/e2e-pin-test-chapter-8/');
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://arenascan.com/e2e-pin-test-chapter-8/' }))[0].id);
    const inTab = (fn) => sw.evaluate(async ([tid, src]) => (await chrome.scripting.executeScript({ target: { tabId: tid }, func: new Function(`return (${src})(globalThis.__shioriIndicator)`) }))[0].result, [tabId, fn.toString()]);
    let next = null;
    for (let i = 0; i < 60 && !next; i++) { next = await inTab((st) => st && st.root && st.root.querySelector('.go')?.getAttribute('href')).catch(() => null); if (!next) await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(next, 'https://arenascan.com/e2e-pin-test-chapter-9/'); // ch 8 re-read: next is 9, not 42
    assert.equal(await inTab((st) => st.root.querySelector('.go').getAttribute('aria-label')), 'Next ch 9');
    // the series page of a series you read to its newest chapter: no button to nowhere, "Newest read"
    await sw.evaluate(async (i) => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary();
      lib.entries.set(i, { ...lib.entries.get(i), progress: { chap: 41, ts: Date.now() }, latest: { chap: 41, ts: Date.now() }, ts: Date.now() });
      await self.shiori.store.saveLibrary(lib);
    }), id);
    await pg.goto('https://arenascan.com/manga/e2e-pin-test/');
    let txt = null;
    for (let i = 0; i < 60 && !/Newest read/.test(txt || ''); i++) { txt = await inTab((st) => st && st.text && st.text()).catch(() => null); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(txt, /read up toChapter 41.*Newest read ✓/);
    await pg.close();
  });

  await t.test('a chapter opened in a background tab counts only once you bring its tab to the front', async () => {
    const id = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.slug === 'e2e-pin-test').id);
    const prog = () => sw.evaluate(async (i) => (await self.shiori.store.getEntry(i)).progress.chap, id);
    await sw.evaluate((i) => self.shiori.handlers.setProgress({ id: i, chap: 10, manual: true }), id); // newest known stays 41
    const bg = await ctx.newPage();
    const front = await ctx.newPage(); // the tab you are reading in
    await bg.goto('https://arenascan.com/e2e-pin-test-chapter-11/'); // e.g. opened with a middle click to read later
    const url = 'https://arenascan.com/e2e-pin-test-chapter-11/';
    assert.equal(await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].active, url), false, 'the chapter tab is in the background');
    await bg.waitForTimeout(6000);
    await sw.evaluate(async () => { await self.shiori.store.withLock(async () => {}); });
    assert.equal(await prog(), 10, 'not read while in the background');
    await bg.bringToFront();
    let chap = null;
    for (let i = 0; i < 100 && chap !== 11; i++) { chap = await prog(); if (chap !== 11) await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(chap, 11, 'read 5 s after its tab came to the front');
    await front.close();
    await bg.close();
  });

  await t.test('a reader that writes its page into the address (#page-N) as you turn pages: the chapter counts after 5 s in front', async () => {
    const id = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.slug === 'e2e-pin-test').id);
    const prog = () => sw.evaluate(async (i) => (await self.shiori.store.getEntry(i)).progress.chap, id);
    const url = 'https://arenascan.com/e2e-pin-test-chapter-12/';
    await ctx.route(url, (r) => r.fulfill({ status: 200, contentType: 'text/html',
      body: '<!doctype html><title>Chapter 12</title><h1>Chapter 12</h1><script>let n = 1; setInterval(() => history.replaceState(null, "", location.pathname + "#page-" + ++n), 1500)</script>' }));
    const pg = await ctx.newPage();
    try {
      await pg.bringToFront();
      await pg.goto(url);
      let chap = null;
      for (let i = 0; i < 100 && chap !== 12; i++) { chap = await prog(); if (chap !== 12) await pg.waitForTimeout(100); }
      assert.equal(chap, 12, `was: never saved (each new #page started the 5 s again); the address is now ${pg.url()}`);
    } finally { await pg.close(); await ctx.unroute(url); }
  });

  await t.test('after you set progress back, the popup and the series window link the chapter after it, not the next one found before', async () => {
    const r = await sw.evaluate(async () => {
      const { store, handlers } = self.shiori, now = Date.now(), id = 'E2eNextBk1';
      await store.withLock(async () => {
        const lib = await store.loadLibrary(), base = lib.entries.get(lib.order[0]);
        lib.entries.set(id, { ...base, id, siteId: 'arena', slug: 'e2e-next-back', url: undefined, name: 'Next back', img: undefined,
          progress: { chap: 50, ts: now - 60e3 }, next: { chap: 51, ts: now - 30e3 }, latest: { chap: 60, ts: now - 30e3 } });
        lib.order.push(id);
        await store.saveLibrary(lib);
      });
      const before = (await handlers.library()).urls[id].next;
      await handlers.setProgress({ id, chap: 40, manual: true }); // you set it back to 40
      const after = (await handlers.library()).urls[id].next;
      await handlers.remove({ id }).catch(() => {});
      return { before, after };
    });
    assert.equal(r.before, 'https://arenascan.com/e2e-next-back-chapter-51/');
    assert.equal(r.after, null, 'was the link to ch 51: reading it saved 51 and undid your correction');
  });

  await t.test('reading box on a manga site Shiori has no adapter for (the page is asked), not on a book', async () => {
    const site = 'https://e2e-anymanga.example';
    const chapLink = (n) => `<a href="/manga/e2e-any/chapter-${n}">Chapter ${n}</a>`;
    await ctx.route(`${site}/**`, (r) => {
      const p = new URL(r.request().url()).pathname;
      const html = (title, body) => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>${title} | Any Scans</title><h1>${title}</h1>${body}` });
      if (p === '/manga/e2e-any') return html('Any Series', [1, 2, 3].map(chapLink).join(''));
      if (p === '/manga/e2e-paged') return html('Paged Series', [52, 51, 50].map((n) => `<a href="/manga/e2e-paged/chapter-${n}">Chapter ${n}</a>`).join('')); // newest first, more on demand
      const m = /^\/manga\/e2e-any\/chapter-(\d+)$/.exec(p);
      if (m) { const n = Number(m[1]); return html(`Any Series Chapter ${n}`, `<a href="/manga/e2e-any">All chapters</a>${n > 1 ? chapLink(n - 1) : ''}${chapLink(n + 1)}`); }
      return r.fulfill({ status: 404, body: '' });
    });
    await ctx.route('https://e2e-book.example/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>The Book</title><a href="/book">Contents</a><a href="/book/chapter-1">1</a><a href="/book/chapter-3">3</a>' }));
    const pg = await ctx.newPage();
    const tabOf = (u) => sw.evaluate(async (x) => (await chrome.tabs.query({ url: x }))[0].id, u);
    const inTab = (tabId, fn) => sw.evaluate(async ([tid, src]) => (await chrome.scripting.executeScript({ target: { tabId: tid }, func: new Function(`return (${src})(globalThis.__shioriIndicator)`) }))[0].result, [tabId, fn.toString()]);
    const until = async (tabId, fn, what) => { for (let i = 0; i < 80; i++) { const v = await inTab(tabId, fn).catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
    // a series page: Start at its first chapter
    await pg.goto(`${site}/manga/e2e-any`);
    const tabId = await tabOf(`${site}/manga/e2e-any`);
    assert.equal(await until(tabId, (st) => st && st.host && st.host.isConnected && st.root.querySelector('.go')?.getAttribute('href'), 'a Start button'), `${site}/manga/e2e-any/chapter-1`);
    // a chapter page: the box, with the next chapter from the page's own links
    await pg.goto(`${site}/manga/e2e-any/chapter-2`);
    assert.equal(await until(tabId, (st) => st && st.host && st.host.isConnected && st.root.querySelector('.go')?.getAttribute('href'), 'a box with a next chapter'), `${site}/manga/e2e-any/chapter-3`);
    // Pin from the box: the series path on that host, starting at this chapter, named from the page
    if (!(await inTab(tabId, (st) => st.click('pin')))) { await inTab(tabId, (st) => st.click('expand')); await until(tabId, (st) => st.click('pin'), 'a Pin button'); }
    await until(tabId, (st) => st.root.querySelector('[name=chap]')?.value === '2', 'the pin form, at chapter 2');
    // Pin with the mouse: the box shows the result, waits while the mouse is on it, then gets small again
    const [px, py] = await inTab(tabId, (st) => { const r = st.root.querySelector('[data-act=submit]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await pg.mouse.click(px, py);
    let e = null;
    for (let i = 0; i < 50 && !e; i++) { e = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((x) => x.siteId === 'e2e-anymanga.example') || null); if (!e) await new Promise((r) => setTimeout(r, 100)); }
    await new Promise((r) => setTimeout(r, 4600));
    assert.equal(await inTab(tabId, (st) => !!st.root.querySelector('.box') && !st.root.querySelector('.tab')), true, 'still open while the mouse is on it');
    await pg.mouse.move(5, 5);
    await until(tabId, (st) => !!st.root.querySelector('.tab') && !st.root.querySelector('.box'), 'small again once the mouse left');
    assert.deepEqual([e.slug, e.name, e.progress.chap, e.url], ['/manga/e2e-any', 'Any Series', 2, `${site}/manga/e2e-any`]); // the address as the site writes it
    assert.deepEqual([e.startTs, e.endTs], [e.createTs, undefined], 'pinned into Reading: started the day it was pinned');
    // the series page is recognised too (pinned now: it says where you are)
    await pg.goto(`${site}/manga/e2e-any`);
    assert.match(await until(tabId, (st) => st && st.host && st.host.isConnected && /Chapter 2|ch 2/.test(st.text()) && st.text(), 'the series page box'), /Any Series/);
    await sw.evaluate((id) => self.shiori.handlers.remove({ id }), e.id);
    // a list that starts later (paged, newest first): the box, but no guessed Start
    await pg.goto(`${site}/manga/e2e-paged`);
    await until(tabId, (st) => location.pathname === '/manga/e2e-paged' && st && st.host && st.host.isConnected, 'the box on the paged series');
    await new Promise((r) => setTimeout(r, 2500)); // past the second look for a next chapter
    assert.equal(await inTab(tabId, (st) => st.root.querySelector('.go')?.getAttribute('href') ?? null), null);
    // a book with chapter-N addresses: no box
    await pg.goto('https://e2e-book.example/book/chapter-2');
    const book = await tabOf('https://e2e-book.example/book/chapter-2');
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(await inTab(book, (st) => !!(st && st.host && st.host.isConnected)), false, 'no box on a book');
    await pg.close();
  });

  await t.test('Settings → Sites: every site with your series, its state, its icon and link, and the domain a built-in one is used on', async () => {
    // comix's home page names its icon: the background fetches it once and keeps it
    const icon = Buffer.from(await app.evaluate(async () => {
      const c = new OffscreenCanvas(96, 96); const g = c.getContext('2d'); g.fillStyle = '#7c3aed'; g.fillRect(0, 0, 96, 96);
      const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let str = ''; for (const x of b) str += String.fromCharCode(x);
      return btoa(str);
    }), 'base64');
    let iconHits = 0;
    await ctx.route('https://comix.ws/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><link rel="icon" sizes="96x96" href="/e2e-icon.png"><title>Comix</title>' }));
    await ctx.route('https://comix.ws/e2e-icon.png', (r) => { iconHits++; r.fulfill({ status: 200, contentType: 'image/png', body: icon }); });
    await ctx.route('https://comix.st/', (r) => r.abort()); // after the switch: no icon there, the kept one stays
    await sw.evaluate(() => chrome.storage.local.remove('siteIcons'));
    await app.click('#openSettings'); await app.click('#menu button[data-tab=sites]');
    await app.waitForSelector('#sites .site');
    const cards = await app.$$eval('#sites .site h2', (n) => n.map((x) => x.textContent));
    assert.ok(cards.includes('Comix'), cards.join(','));
    assert.ok(!cards.includes('my.mangapin.com'), 'MangaPin\'s own reader is not listed');
    const comix = app.locator('#sites .site', { has: app.locator('h2', { hasText: 'Comix' }) });
    assert.match(await comix.textContent(), /comix\.ws ↗.*Last check that worked/);
    assert.deepEqual(await comix.locator('a.site-link').evaluate((a) => [a.href, a.target, a.rel]), ['https://comix.ws/', '_blank', 'noopener noreferrer']);
    await comix.locator('.site-logo img').waitFor({ timeout: 15000 }); // swapped in once fetched, no reload
    assert.equal(iconHits, 1);
    assert.ok(await sw.evaluate(async () => (await chrome.storage.local.get('siteIcons')).siteIcons.comix.img), 'the icon is kept');
    // every card is the same size, actions at the bottom
    const heights = await app.$$eval('#sites .site', (n) => n.map((x) => x.getBoundingClientRect().height));
    assert.ok(heights.length > 1 && heights.every((x) => Math.abs(x - heights[0]) < 1), heights.join(','));
    // switch to another of its domains (synced), then back; the icon stays (it is asked for again on the new domain)
    const linkIs = (host) => app.waitForFunction((x) => [...document.querySelectorAll('#sites .site')].find((c) => c.querySelector('h2').textContent === 'Comix')?.querySelector('.site-link')?.textContent === `${x} ↗`, host);
    await comix.locator('select').selectOption('comix.st');
    await comix.locator('select').focus();
    await app.evaluate(async () => (await import('./sites-view.js')).renderSites()); // drawn again meanwhile (a sync, a release check)
    assert.equal(await comix.locator('select').inputValue(), 'comix.st', 'the pick stays');
    assert.equal(await app.evaluate(() => document.activeElement?.dataset.key), 'domain\ncomix', 'and the focus');
    await comix.locator('button:text-is("Switch")').click();
    await linkIs('comix.st');
    assert.deepEqual(await sw.evaluate(async () => (await self.shiori.store.loadLibrary()).sites.comix.host), 'comix.st');
    if (process.env.SHIORI_SHOTS) await app.screenshot({ path: process.env.SHIORI_SHOTS + '/sites.png', fullPage: true });
    await comix.locator('select').selectOption('comix.ws');
    await comix.locator('button:text-is("Switch")').click();
    await linkIs('comix.ws');
    // a domain that never showed your series is refused
    await assert.rejects(sw.evaluate(() => self.shiori.handlers.switchSite({ siteId: 'comix', host: 'comix-clone.example' })), /not seen your series/);
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('reading box on comix: the next chapter from another group where this one stops (pinned or not), and across a skipped number', async () => {
    const slug = 'zz9x-e2e-groups', base = `https://comix.to/title/${slug}`;
    const link = (cid, n) => `<a href="/title/${slug}/${cid}-chapter-${n}">Ch.${n}</a>`;
    await ctx.route('https://comix.to/**', (r) => {
      const u = new URL(r.request().url());
      const html = (body) => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>Groups</title>${body}` });
      // the list, newest first, 2 per page: group B has 3 and 4, group A 1 and 2
      if (u.pathname === `/title/${slug}`) return html(u.searchParams.get('page') === '2' ? link('222', 2) + link('111', 1) : link('444', 4) + link('333', 3));
      // the end of group A's run, as comix shows it: no next chapter, the newest one in the page data
      if (u.pathname === `/title/${slug}/222-chapter-2`) return html(`<script id="initial-data" type="application/json">{"latestChapterUrl":"${base}/444-chapter-4"}</script><script id="syncData" type="application/json">{"next_chapter_url":""}</script><button disabled>Next</button>`);
      // the end of one group's run with no address for ch 9 anywhere, but comix's reader lists it (its panel
      // builds the list by script and opens a chapter on click, no links)
      if (u.pathname === `/title/${slug}/888-chapter-8`) return html(`<script id="initial-data" type="application/json">{"latestChapterUrl":"${base}/1010-chapter-10"}</script>
        <button aria-label="Chapter list" onclick="document.body.insertAdjacentHTML('beforeend', '<ul><li><button class=rpage-chaplist__item onclick=&quot;location.href=\\'/title/${slug}/1010-chapter-10\\'&quot;><span class=rpage-chaplist__num>Ch.10</span></button></li><li><button class=rpage-chaplist__item onclick=&quot;location.href=\\'/title/${slug}/999-chapter-9\\'&quot;><span class=rpage-chaplist__num>Ch.9</span></button></li><li><button class=rpage-chaplist__item><span class=rpage-chaplist__num>Ch.8</span></button></li></ul>')">list</button>`);
      if (u.pathname === `/title/${slug}/999-chapter-9`) return html('<p>chapter 9</p>');
      // a skipped number (there is no ch 6): the page's own next chapter is ch 7, in comix's page data
      if (u.pathname === `/title/${slug}/555-chapter-5`) return html(`<script id="syncData" type="application/json">{"next_chapter_url":"https:\\/\\/comix.to\\/title\\/${slug}\\/777-chapter-7"}</script>`);
      return r.fallback();
    });
    const pg = await ctx.newPage();
    const inTab = (tabId, fn) => sw.evaluate(async ([tid, src]) => (await chrome.scripting.executeScript({ target: { tabId: tid }, func: new Function(`return (${src})(globalThis.__shioriIndicator)`) }))[0].result, [tabId, fn.toString()]);
    const until = async (tabId, fn, what) => { for (let i = 0; i < 80; i++) { const v = await inTab(tabId, fn).catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
    const go = (tabId, path) => until(tabId, new Function('st', `return location.pathname + location.search === ${JSON.stringify(path)} && st && st.host && st.host.isConnected && (st.root.querySelector('.go') ? st.root.querySelector('.go').getAttribute('href') + ' | ' + st.root.querySelector('.go').getAttribute('aria-label') : 'none')`), `the box on ${path}`); // (runs in the page: no test variables)
    // not pinned, straight to the chapter: no address for ch 3, but ch 4 exists: the box points to the series page
    await pg.goto(`${base}/222-chapter-2`);
    const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, `${base}/222-chapter-2`);
    await go(tabId, `/title/${slug}/222-chapter-2`);
    await new Promise((r) => setTimeout(r, 2500)); // past its second look
    assert.equal(await go(tabId, `/title/${slug}/222-chapter-2`), `https://comix.ws/title/${slug} | More on the series page`); // the series page, on the domain comix is used on now
    // the series page's list (every group) is remembered: Next goes to group B's ch 3
    await pg.goto(base);
    await go(tabId, `/title/${slug}`);
    await pg.goto(`${base}/222-chapter-2`);
    let next = null;
    for (let i = 0; i < 40 && !/333/.test(next || ''); i++) { next = await go(tabId, `/title/${slug}/222-chapter-2`); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(next, `${base}/333-chapter-3 | Next ch 3`);
    // no address for the next chapter, but the reader lists it: Next goes through the reader to ch 9 (not 10)
    await pg.goto(`${base}/888-chapter-8`);
    assert.equal(await go(tabId, `/title/${slug}/888-chapter-8`), `https://comix.ws/title/${slug} | Next chapter (other group)`);
    await inTab(tabId, (st) => st.click('next'));
    await pg.waitForURL(`${base}/999-chapter-9`);
    // a skipped chapter number: the page's own next chapter counts, not "more on the series page"
    await pg.goto(`${base}/555-chapter-5`);
    next = null;
    for (let i = 0; i < 40 && !/777/.test(next || ''); i++) { next = await go(tabId, `/title/${slug}/555-chapter-5`).catch(() => null); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(next, `${base}/777-chapter-7 | Next ch 7`);
    await pg.goto(`${base}/222-chapter-2`);
    // not pinned, read to the newest chapter the series page lists: Newest read, not "Continue from"
    await sw.evaluate(async () => self.shiori.store.withLock(async () => { const lib = await self.shiori.store.loadLibrary(); lib.seen['comix|zz9x'] = { chap: 10, ts: Date.now() }; await self.shiori.store.saveLibrary(lib); }));
    await pg.goto(base);
    let txt = null;
    for (let i = 0; i < 40 && !/Newest read/.test(txt || ''); i++) { txt = await inTab(tabId, () => location.pathname === '/title/zz9x-e2e-groups' && globalThis.__shioriIndicator?.text?.()).catch(() => null); await new Promise((r) => setTimeout(r, 100)); }
    assert.match(txt, /Read up to ch 10.*Newest read ✓/); // ch 10: the newest this series' pages showed (the reader test above)
    await pg.goto(`${base}/222-chapter-2`);
    // pinned now: the same list still counts (kept by series, not by pin)
    const id = 'GroupsE2e1';
    await sw.evaluate(async ([id, slug]) => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary();
      const now = Date.now();
      lib.entries.set(id, { siteId: 'comix', slug, name: 'Groups', progress: { chap: 2, ts: now }, latest: { chap: 4, ts: now }, cLang: 'en', folder: 1, tags: [], ts: now, createTs: now - 1, id });
      lib.meta.set(id, { r: now }); lib.order.push(id);
      await self.shiori.store.saveLibrary(lib);
    }), [id, slug]);
    await pg.reload();
    next = null;
    for (let i = 0; i < 40 && !/333/.test(next || ''); i++) { next = await go(tabId, `/title/${slug}/222-chapter-2`).catch(() => null); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(next, `${base}/333-chapter-3 | Next ch 3`);
    await sw.evaluate((i) => self.shiori.handlers.remove({ id: i }), id);
    await pg.close();
  });

  await t.test('the reading log counted the chapters read in this session', async () => {
    await app.click('#openSettings'); await app.click('#menu button[data-tab=stats]');
    await app.waitForSelector('.wk-col');
    assert.equal(await app.locator('.wk-col').count(), 12);
    const today = Number((await statValue('Today')).replace(/\D/g, ''));
    assert.ok(today >= 1, `today shows ${today}`);
    // by day: 30 columns, today first in the table with today's count; by month: 12; the choice stays
    await app.check('input[name=chart][value=day]');
    assert.equal(await app.locator('.wk-col').count(), 30);
    assert.match(await app.textContent('.wk figcaption'), /per day, last 30 days/);
    assert.deepEqual(await app.$$eval('.wk-table tbody tr:first-child td', (td) => td.map((x) => x.textContent)),
      [await app.evaluate(() => new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' })), String(today)]);
    await app.check('input[name=chart][value=month]');
    assert.equal(await app.locator('.wk-col').count(), 12);
    assert.match(await app.textContent('.wk figcaption'), /per month, last 12 months/);
    await app.reload();
    await app.waitForSelector('.wk-col'); // the page reopens on the tab you left
    assert.equal(await app.isChecked('input[name=chart][value=month]'), true);
    assert.equal(await app.locator('.wk-col').count(), 12);
    await app.check('input[name=chart][value=week]'); // back to the default for the tests after this one
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('notices: one stays above the page until you act; its fix applies', async () => {
    const id = await sw.evaluate(async () => (await self.shiori.store.loadLibrary()).order[0]);
    await sw.evaluate((i) => self.shiori.handlers.setProgress({ id: i, chap: 50, manual: true }), id); // the progress that "came back"
    await sw.evaluate(async (id) => {
      await chrome.storage.local.set({ notices: [{ kind: 'progress', id, name: 'Test series', from: 2, to: 50, nid: 'n1', at: Date.now() }] });
      chrome.runtime.sendMessage({ type: 'noticesChanged' }).catch(() => {});
    }, id);
    await app.waitForSelector('#notices .notice');
    assert.match(await app.textContent('#notices'), /Older progress came back.*Test series: now chapter 50.*was ch 2.*Set back to ch 2/);
    const box = await app.$eval('#notices', (n) => { const r = n.getBoundingClientRect(); return { right: innerWidth - r.right, top: r.top }; });
    assert.ok(box.top < 90 && box.right < 40, 'top right, below the header');
    // a library change redraws the page, not a notice that hasn't changed (it would be read out again)
    await app.$eval('#notices .notice', (n) => { n.dataset.was = '1'; });
    await sw.evaluate(async (i) => { await self.shiori.handlers.edit({ id: i, patch: { score: 4 } }); }, id);
    await app.waitForTimeout(800);
    assert.equal(await app.$eval('#notices .notice', (n) => n.dataset.was), '1');
    await app.click('#notices .notice button:not(.x)');
    await app.waitForFunction(() => !document.querySelector('#notices .notice'));
    assert.equal((await sw.evaluate(async (id) => (await self.shiori.store.getEntry(id)), id)).progress.chap, 2);
    assert.deepEqual(await sw.evaluate(async () => (await chrome.storage.local.get('notices')).notices), []);
    // a fix the background refuses (you read on since the notice) says why, and the notice stays
    await sw.evaluate(async (id) => {
      await chrome.storage.local.set({ notices: [{ kind: 'progress', id, name: 'Test series', from: 1, to: 49, nid: 'n2', at: Date.now() }] });
      chrome.runtime.sendMessage({ type: 'noticesChanged' }).catch(() => {});
    }, id);
    await app.waitForSelector('#notices .notice');
    await app.click('#notices .notice button:not(.x)');
    await app.waitForFunction(() => /Progress changed since this notice: set it in the series window/.test(document.querySelector('#notices')?.textContent || ''), null, { timeout: 5000 });
    assert.equal((await sw.evaluate(async (id) => (await self.shiori.store.getEntry(id)), id)).progress.chap, 2);
    await app.click('#notices .notice button.x');
    await app.waitForFunction(() => !document.querySelector('#notices .notice'));
  });

  await t.test('without sync, a notice asks for a backup: a week after the first series, then every 30 days; its button opens Import / Export', async () => {
    const due = () => sw.evaluate(async () => (await chrome.storage.local.get('backupDue')).backupDue);
    const notices = () => sw.evaluate(async () => (await chrome.storage.local.get('notices')).notices);
    const remind = (at) => sw.evaluate(async (at) => {
      if (at === null) await chrome.storage.local.remove('backupDue'); else await chrome.storage.local.set({ backupDue: at });
      await self.shiori.remindBackup();
    }, at);
    await remind(null); // the first check with series in the library: a week out, no notice yet
    assert.ok(Math.abs(await due() - Date.now() - 7 * 864e5) < 60e3);
    assert.deepEqual(await notices(), []);
    await remind(Date.now() + 60e3); // not due yet
    assert.deepEqual(await notices(), []);
    await remind(Date.now() + 400 * 864e5); // set while the clock ran a year ahead: due now
    assert.ok(Math.abs(await due() - Date.now() - 30 * 864e5) < 60e3);
    assert.equal((await notices()).length, 1);
    await app.waitForSelector('#notices .notice');
    assert.match(await app.textContent('#notices'), /Back up your library.*only in this browser.*Open Import \/ Export/);
    await app.click('#notices .notice button:not(.x)'); // on the library page: switches to Import / Export
    await app.waitForSelector('#tab-io:not([hidden])');
    assert.deepEqual(await notices(), []);
    await app.click('#folderTabs button[data-folder=""]');
    await remind(Date.now() - 1); // from the popup: opens the library on Import / Export
    const pop = await ctx.newPage();
    await pop.goto(`${base}/src/popup/popup.html`);
    await pop.waitForSelector('#notices .notice');
    const [lib] = await Promise.all([ctx.waitForEvent('page'), pop.click('#notices .notice button:not(.x)')]);
    await lib.waitForSelector('#tab-io:not([hidden])');
    assert.deepEqual(await notices(), []);
    await lib.click('#folderTabs button[data-folder=""]'); // the next library page opens on All again
    await lib.close();
    if (!pop.isClosed()) await pop.close();
    await app.bringToFront();
    await remind(Date.now() - 1); // an export however you got there: the reminder goes
    assert.equal((await notices()).length, 1);
    await sw.evaluate(() => self.shiori.handlers.exportFile());
    assert.deepEqual(await notices(), []);
    // two notices at once (the daily checks run side by side): both kept
    await sw.evaluate(() => Promise.all([self.shiori.addNotices([{ kind: 'backup' }]), self.shiori.addNotices([{ kind: 'update', version: '99.0.0' }])]));
    assert.deepEqual((await notices()).map((n) => n.kind).sort(), ['backup', 'update']);
    await sw.evaluate(() => chrome.storage.local.set({ notices: [] }));
  });

  await t.test('a newer Shiori in sites.json: one notice; its button opens the download page; not again once dismissed or installed', async () => {
    assert.deepEqual(await sw.evaluate(() => [['0.6.10', '0.6.9'], ['1.0.0', '0.99.9'], ['0.6.9', '0.6.10'], ['0.6.1', '0.6.1']].map(([a, b]) => self.shiori.newer(a, b))), [true, true, false, false]);
    const mine = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')).version;
    const own = siteListFile;
    const notices = () => sw.evaluate(async () => (await chrome.storage.local.get('notices')).notices);
    const check = async (latest) => {
      siteListFile = JSON.stringify({ ...JSON.parse(own), latest });
      await sw.evaluate(async () => { await chrome.storage.local.remove('siteList'); await self.shiori.checkUpdate(); });
    };
    try {
      for (const v of [mine, '0.0.1', '<b>9</b>', 99]) { await check(v); assert.deepEqual(await notices(), [], `latest: ${v}`); }
      await check('99.0.0');
      await app.waitForSelector('#notices .notice');
      assert.match(await app.textContent('#notices'), new RegExp(`Shiori 99\\.0\\.0 is out.*You have ${mine.replace(/\./g, '\\.')}\\..*same folder.*Open the download page`));
      await sw.evaluate(() => { self.shiori.opened = []; chrome.tabs.onCreated.addListener((tab) => self.shiori.opened.push(tab.pendingUrl || tab.url)); });
      const [rel] = await Promise.all([ctx.waitForEvent('page'), app.click('#notices .notice button:not(.x)')]);
      assert.deepEqual(await sw.evaluate(() => self.shiori.opened), ['https://github.com/Matejejko/shiori/releases']);
      await rel.close();
      await app.bringToFront();
      assert.deepEqual(await notices(), []);
      await check('99.0.0'); // dismissed (or opened): not again for this version
      assert.deepEqual(await notices(), []);
      // sites.json not reachable: what it said last is kept (no empty domain list for a day), asked again in an hour
      await ctx.route('https://raw.githubusercontent.com/Matejejko/shiori/main/sites.json', (r) => r.abort(), { times: 1 });
      const kept = await sw.evaluate(async () => {
        const { siteList: l } = await chrome.storage.local.get('siteList');
        await chrome.storage.local.set({ siteList: { ...l, at: Date.now() - 86400e3 - 1 } });
        await self.shiori.checkUpdate();
        return (await chrome.storage.local.get('siteList')).siteList;
      });
      assert.equal(kept.latest, '99.0.0');
      assert.ok(Array.isArray(kept.sites.comix) && kept.sites.comix.length > 0);
      assert.ok(Math.abs(kept.at - (Date.now() - 23 * 3600e3)) < 60e3);
      // read while the clock ran a month ahead: read again now, not in a month
      const again = await sw.evaluate(async () => {
        const { siteList: l } = await chrome.storage.local.get('siteList');
        await chrome.storage.local.set({ siteList: { ...l, at: Date.now() + 30 * 86400e3 } });
        await self.shiori.checkUpdate();
        return (await chrome.storage.local.get('siteList')).siteList.at;
      });
      assert.ok(Math.abs(again - Date.now()) < 60e3);
      // a notice for the version you now have is not shown
      await sw.evaluate((v) => chrome.storage.local.set({ notices: [{ kind: 'update', version: v, nid: 'u1', at: Date.now() }] }), mine);
      assert.deepEqual(await sw.evaluate(() => self.shiori.handlers.notices()), []);
      await sw.evaluate(() => chrome.storage.local.set({ notices: [] }));
    } finally {
      siteListFile = own;
      await sw.evaluate(() => chrome.storage.local.remove('siteList'));
    }
  });

  await t.test('a sync that fails after its merge still shows what the merge brought back', async () => {
    const kept = await sw.evaluate(() => chrome.storage.local.get(['cfg', 'secret', 'sync']));
    const server = fakeDav();
    let failPut = false;
    await ctx.route('https://dav.test/**', async (route) => {
      const req = route.request();
      if (failPut && req.method() === 'PUT' && req.url().endsWith('/library.json')) return route.fulfill({ status: 500, body: '' });
      const res = await server.fetch(req.url(), { method: req.method(), headers: req.headers(), body: req.postDataBuffer() || undefined });
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
    try {
      await sw.evaluate(([url, user, token]) => self.shiori.handlers.saveSettings({ cfg: { davUrl: url, user, autoSync: false }, token }), [server.root, server.user, server.token]);
      const sync = () => sw.evaluate(() => self.shiori.runSync('manual'));
      let r = null; // a sync still running from an earlier test answers first: ask until this server is the one asked
      for (let i = 0; i < 3 && !(r && r.ok); i++) r = await sync();
      assert.equal(r.ok, true, JSON.stringify(r));
      const [x, y] = await sw.evaluate(async () => (await self.shiori.store.loadLibrary()).order.slice(0, 2));
      const backup = await sw.evaluate(async () => { const { id, size } = await self.shiori.handlers.exportFile(); return self.shiori.handlers.exportPart({ id, from: 0, to: size }); });
      await sw.evaluate((i) => self.shiori.handlers.remove({ id: i }), x);
      assert.equal((await sync()).ok, true);
      // the other device restores it from that backup (Replace)
      const other = new Store(new MemoryArea());
      const dav = new WebDav({ url: server.root, user: server.user, token: server.token, fetch: server.fetch });
      await syncOnce({ store: other, dav });
      const plan = planImport(await other.loadLibrary(), new Set(await other.coverKeys()), backup, 'replace');
      assert.ok(plan.summary.restored.length >= 1);
      await other.putCovers(plan.covers); await other.saveLibrary(plan.lib);
      await syncOnce({ store: other, dav });
      // this device: a change of its own to upload, and the upload fails after the merge brought the series back
      await sw.evaluate((i) => self.shiori.handlers.setProgress({ id: i, chap: 77, manual: true }), y);
      failPut = true;
      assert.equal((await sync()).ok, false);
      assert.ok(await sw.evaluate((i) => self.shiori.store.getEntry(i), x), 'the series is back');
      const notices = await sw.evaluate(async () => (await chrome.storage.local.get('notices')).notices || []);
      assert.ok(notices.some((n) => n.kind === 'restored' && n.id === x), JSON.stringify(notices));
      // its Delete it again: into the trash, as any delete (not gone for good)
      await sw.evaluate((nid) => self.shiori.handlers.notice({ nid, act: 'fix' }), notices.find((n) => n.kind === 'restored' && n.id === x).nid);
      const lib = await sw.evaluate(async (i) => { const l = await self.shiori.store.loadLibrary(); return { live: l.entries.has(i), trashed: !!l.trash?.[i]?.e }; }, x);
      assert.deepEqual(lib, { live: false, trashed: true });
    } finally {
      await ctx.unroute('https://dav.test/**');
      await sw.evaluate((k) => chrome.storage.local.set({ ...k, notices: [] }), kept);
    }
  });

  await t.test('a refused password pauses automatic sync (no knocking that gets the address locked out) until Save or Sync now', async () => {
    const kept = await sw.evaluate(() => chrome.storage.local.get(['cfg', 'secret', 'sync']));
    let logins = 0;
    await ctx.route('https://dav-refuses.example/**', (r) => { logins++; r.fulfill({ status: 401, body: '' }); });
    const save = () => sw.evaluate(() => self.shiori.handlers.saveSettings({ cfg: { davUrl: 'https://dav-refuses.example/dav/', user: 'u', autoSync: true }, token: 'revoked' }));
    try {
      await save();
      const late = Date.now() - 1; // with sync set up, no backup reminder
      assert.equal(await sw.evaluate(async (at) => { await chrome.storage.local.set({ backupDue: at }); await self.shiori.remindBackup(); return (await chrome.storage.local.get('backupDue')).backupDue; }, late), late);
      assert.deepEqual(await sw.evaluate(async () => (await chrome.storage.local.get('notices')).notices), []);
      // a reminder from before sync was set up is not shown any more
      await sw.evaluate(() => chrome.storage.local.set({ notices: [{ kind: 'backup', nid: 'b1', at: Date.now() }] }));
      assert.deepEqual(await sw.evaluate(() => self.shiori.handlers.notices()), []);
      await sw.evaluate(() => chrome.storage.local.set({ notices: [], backupDue: Date.now() + 30 * 864e5 }));
      // a sync still running from an earlier test (old settings) answers first: ask until this server is the one asked
      let r = null;
      for (let i = 0; i < 4 && !(r && r.ok === false); i++) r = await sw.evaluate(() => self.shiori.runSync('alarm'));
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.equal((await sw.evaluate(() => self.shiori.store.getSyncState())).authPaused, true);
      const after = logins;
      assert.deepEqual(await sw.evaluate(() => self.shiori.runSync('alarm')), { skipped: 'password refused' });
      assert.deepEqual(await sw.evaluate(() => self.shiori.runSync('change')), { skipped: 'password refused' });
      assert.equal(logins, after, 'no login while paused');
      await app.click('#openSettings'); await app.click('#menu button[data-tab=settings]');
      await app.waitForFunction(() => /Paused: the server refused the password/.test(document.querySelector('#status').textContent));
      await app.waitForFunction(() => /Sync paused/.test(document.querySelector('#sync').title)); // the top bar: "Sync error", why on hover
      assert.equal((await sw.evaluate(() => self.shiori.runSync('manual'))).ok, false); // Sync now still tries
      assert.ok(logins > after);
      await save(); // Save resumes automatic sync
      assert.equal((await sw.evaluate(() => self.shiori.store.getSyncState())).authPaused, false);
    } finally {
      await sw.evaluate((k) => chrome.storage.local.set(k), kept);
      await ctx.unroute('https://dav-refuses.example/**');
      await app.click('#folderTabs button[data-folder=""]');
    }
  });

  await t.test('the popup and the library open together stay quiet: a request from one is no news to the other', async () => {
    const pop = await ctx.newPage();
    await pop.goto(`${base}/src/popup/popup.html`);
    await pop.waitForTimeout(300);
    const n = await pop.evaluate(() => new Promise((done) => { let n = 0; chrome.runtime.onMessage.addListener(() => { n++; }); setTimeout(() => done(n), 1000); }));
    await pop.close();
    assert.ok(n < 20, `${n} messages in a second`);
  });

  await t.test('release checks stop asking a site that says "too many requests", has stopped answering or fails; its series wait', async () => {
    const hits = { busy: 0, gone: 0, err: 0, drop: 0, big: 0, huge: 0 };
    await ctx.route('https://e2e-busy.example/**', (r) => { hits.busy++; r.fulfill({ status: 429, contentType: 'text/html', body: '<title>Too many requests</title>' }); });
    await ctx.route('https://e2e-gone.example/**', (r) => { hits.gone++; r.abort('connectionrefused'); });
    await ctx.route('https://e2e-err.example/**', (r) => { hits.err++; r.fulfill({ status: 503, contentType: 'text/html', body: '<title>Service unavailable</title>' }); });
    await ctx.route('https://e2e-huge.example/**', (r) => { hits.huge++; r.fulfill({ status: 200, contentType: 'text/html', body: 'x'.repeat(11 * 1024 * 1024) }); });
    // a page cut off after its first bytes, and one that streams on past 10 MB (no length said up front)
    const site = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      if (req.headers.host.startsWith('e2e-drop')) { hits.drop++; res.write('<!doctype html><a href="/manga/s0/chapter-1">1</a>'); setTimeout(() => res.destroy(), 50); return; }
      hits.big++;
      const mb = '<p>' + 'x'.repeat(1024 * 1024) + '</p>';
      for (let i = 0; i < 11; i++) res.write(mb);
      res.end();
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    t.after(() => site.close());
    const local = (host, i) => `http://${host}:${site.address().port}/manga/s${i}`;
    const ids = await sw.evaluate(async (local) => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary();
      const base = lib.entries.get(lib.order[0]), out = [];
      for (const [host, n] of [['e2e-busy.example', 3], ['e2e-gone.example', 5], ['e2e-err.example', 4], ['e2e-drop.example', 4], ['e2e-big.example', 2], ['e2e-huge.example', 1]]) {
        for (let i = 0; i < n; i++) {
          const id = `Bk${host[4]}${host[5]}${i}xxxxx`.slice(0, 10);
          const url = local[host] ? local[host].replace('/s0', `/s${i}`) : `https://${host}/manga/s${i}`;
          lib.entries.set(id, { ...base, id, siteId: host, slug: local[host] ? url : `/manga/s${i}`, url, name: `${host} ${i}`, img: undefined });
          lib.order.push(id); out.push(id);
        }
      }
      await self.shiori.store.saveLibrary(lib);
      return out;
    }), { 'e2e-drop.example': local('e2e-drop.example', 0), 'e2e-big.example': local('e2e-big.example', 0) });
    const r = await sw.evaluate((x) => self.shiori.runReleaseChecks({ ids: x, force: true }), ids);
    assert.deepEqual(hits, { busy: 1, gone: 3, err: 3, drop: 3, big: 2, huge: 1 }, 'one 429; three refused connections, 5xx or cut-off pages in a row: then no more');
    assert.equal(r.checked, 13);
    const error = (i) => r.errors.find((e) => e.id === ids[i]).error;
    assert.match(error(0), /e2e-busy\.example asks Shiori to slow down \(HTTP 429\)/);
    assert.match(error(8), /HTTP 503 from e2e-err\.example/);
    assert.match(error(12), /e2e-drop\.example:\d+ is not answering \(the connection dropped\)/);
    assert.match(error(16), /e2e-big\.example:\d+ sent a page of over 10 MB/);
    assert.match(error(18), /e2e-huge\.example sent a page of over 10 MB/);
    const { relchk = {} } = await sw.evaluate(() => chrome.storage.local.get('relchk'));
    assert.deepEqual(ids.map((i) => !!relchk[i]), [true, false, false, true, true, true, false, false,
      true, true, true, false, true, true, true, false, true, true, true], 'the others stay due for the next run');
    await sw.evaluate(async (x) => { for (const i of x) await self.shiori.handlers.remove({ id: i }).catch(() => {}); }, ids);
  });

  await t.test('a site that sends Shiori on to another of its own domains: a bot check there stops the run as one here does', async () => {
    const challenge = readFileSync(join(SITE_FIXTURES, 'cf-challenge-asura-series-403.html'), 'utf8');
    const { siteHealth } = await sw.evaluate(() => chrome.storage.local.get('siteHealth'));
    const ids = await sw.evaluate(async () => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary(), base = lib.entries.get(lib.order[0]), out = [];
      for (let i = 0; i < 4; i++) {
        const id = `E2eCmxRd${i}x`, slug = `e2e${i}x-redirected-${i}`;
        lib.entries.set(id, { ...base, id, siteId: 'comix', slug, url: `https://comix.ws/title/${slug}`, name: `Redirected ${i}`, img: undefined });
        lib.order.push(id); out.push(id);
      }
      await self.shiori.store.saveLibrary(lib);
      return out;
    }));
    try {
      const r = await sw.evaluate(async ([x, body]) => {
        // comix.ws sends each request on to comix.st, which answers with a bot check. (A redirect routed by the
        // test never reaches the worker's fetch: it fails as "no connection". So the fetch is stood in for.)
        const real = self.fetch, asked = [];
        self.fetch = async (url, opts) => {
          const u = new URL(url);
          if (u.hostname !== 'comix.ws') return real(url, opts);
          asked.push(u.pathname);
          const res = new Response(body, { status: 403, headers: { 'content-type': 'text/html' } });
          Object.defineProperty(res, 'url', { value: `https://comix.st${u.pathname}` });
          Object.defineProperty(res, 'redirected', { value: true });
          return res;
        };
        try { return { ...(await self.shiori.runReleaseChecks({ ids: x, force: true })), asked }; } finally { self.fetch = real; }
      }, [ids, challenge]);
      assert.equal(r.asked.length, 1, `was: every series asked, the bot check read as a series page (${JSON.stringify(r.errors)})`);
      assert.match(r.errors.find((e) => e.id === ids[0]).error, /comix\.ws answered with a bot check/);
    } finally {
      await sw.evaluate(async ([x, h]) => {
        for (const i of x) await self.shiori.handlers.remove({ id: i }).catch(() => {});
        await chrome.storage.local.set({ siteHealth: h || {} });
      }, [ids, siteHealth]);
    }
  });

  await t.test('a site whose bot check stops Shiori is checked through your open tab: with the pass your browser got there, once you open the site', async () => {
    // as Cloudflare does: a page that sets a pass and loads again, after a while (was: Shiori asked during it, and then
    // not again for a minute); without the pass nothing else
    const challenge = readFileSync(join(SITE_FIXTURES, 'cf-challenge-asura-series-403.html'), 'utf8').replace(/<script[\s\S]*?<\/script>|<meta http-equiv[^>]*>/gi, '');
    // (https: a tab on http is never asked, anyone on the way could answer there)
    const dir = mkdtempSync(join(tmpdir(), 'shiori-cert-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=e2e-redirect.example', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
    const server = https({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (req, res) => {
      const html = (code, body, more = {}) => { res.writeHead(code, { 'Content-Type': 'text/html', ...more }); res.end(body); };
      if (req.url === '/pass') return html(302, '', { 'Set-Cookie': 'cf_clearance=1; Path=/; HttpOnly; SameSite=Lax', Location: '/manga/guarded-1' });
      if (!/cf_clearance=1/.test(req.headers.cookie || '')) return html(403, `${challenge}<script>window._cf_chl_opt = {}; setTimeout(() => { location.href = '/pass'; }, 2500);</script>`);
      if (req.url === '/cover.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(readFileSync(join(root, 'icons/128.png'))); }
      const slug = req.url.split('/')[2];
      html(200, `<title>${slug}</title><meta property="og:image" content="/cover.png"><h1>${slug}</h1>${[1, 2, 3].map((c) => `<a href="/manga/${slug}/chapter-${c}">Chapter ${c}</a>`).join('')}`);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const at = `https://e2e-redirect.example:${server.address().port}`;
    const ids = await sw.evaluate(async (at) => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary(), out = [];
      for (const n of [1, 2]) {
        const id = `E2eGuard${n}x`;
        lib.entries.set(id, { id, siteId: 'e2e-redirect.example', slug: `/manga/guarded-${n}`, url: `${at}/manga/guarded-${n}`, name: `Guarded ${n}`, folder: 1, tags: [], cLang: 'en', img: 'x', progress: { chap: 1, ts: 5 }, ts: 5, createTs: 5 });
        lib.order.push(id); out.push(id);
      }
      await self.shiori.store.saveLibrary(lib);
      return out;
    }), at);
    const { cfg } = await sw.evaluate(() => chrome.storage.local.get('cfg'));
    const latest = () => sw.evaluate(async (x) => Promise.all(x.map(async (i) => (await self.shiori.store.getEntry(i)).latest?.chap ?? null)), ids);
    const tab = await ctx.newPage();
    try {
      await sw.evaluate(async (at) => {
        await self.shiori.store.setConfig({ releaseChecks: true, releaseFolder: 1 });
        const real = self.realFetch = self.fetch; // checks ask the site's usual port: here its server's
        self.fetch = (u, o) => real(String(u).replace(/^https?:\/\/e2e-redirect\.example(?=\/)/, at), o);
      }, at);
      const r = await sw.evaluate((x) => self.shiori.runReleaseChecks({ ids: x, force: true }), ids);
      assert.match(r.errors[0].error, /e2e-redirect\.example.* answered with a bot check .*Open the site in a tab/);
      assert.deepEqual(await latest(), [null, null]);
      await tab.goto(`${at}/manga/guarded-1`);
      await tab.waitForSelector('h1:has-text("guarded-1")');
      for (let i = 0; i < 80 && (await latest()).includes(null); i++) await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual(await latest(), [3, 3], 'both, though only one of them was opened');
      const { relerr = {} } = await sw.evaluate(() => chrome.storage.local.get('relerr'));
      assert.deepEqual(ids.filter((i) => relerr[i]), []);
      // its images are behind the check as well (was: "cover fetch failed: HTTP 403")
      const { key } = await sw.evaluate((i) => self.shiori.handlers.findCover({ id: i }), ids[1]);
      assert.equal(await sw.evaluate(async ([i, k]) => (await self.shiori.store.getEntry(i)).img === k, [ids[1], key]), true);
      await tab.goto('about:blank');
      assert.match(await sw.evaluate((i) => self.shiori.handlers.findCover({ id: i }).then(() => 'found', (e) => e.message), ids[1]), /Open the site in a tab/);
    } finally {
      await tab.close(); server.close();
      await sw.evaluate(async ([x, cfg]) => { self.fetch = self.realFetch; for (const i of x) await self.shiori.handlers.remove({ id: i }).catch(() => {}); await chrome.storage.local.set({ cfg }); }, [ids, cfg]);
    }
  });

  await t.test('a check of one series (a pin, the series window) does not wait for a run of many', async () => {
    // after a big import the first run takes an hour (1.5 s between requests to a site): here 3 answers of 2.5 s
    await ctx.route('https://e2e-slow.example/**', async (r) => { await new Promise((res) => setTimeout(res, 2500)); await r.fulfill({ status: 503, contentType: 'text/html', body: '<title>Busy</title>' }); });
    await ctx.route('https://e2e-quick.example/**', (r) => r.fulfill({ status: 503, contentType: 'text/html', body: '<title>Busy</title>' }));
    const ids = await sw.evaluate(async () => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary();
      const base = lib.entries.get(lib.order[0]), out = [];
      for (const [host, n] of [['e2e-slow.example', 3], ['e2e-quick.example', 1]]) {
        for (let i = 0; i < n; i++) {
          const id = `Q${host[4]}${i}xxxxxxx`.slice(0, 10);
          lib.entries.set(id, { ...base, id, siteId: host, slug: `/manga/s${i}`, url: `https://${host}/manga/s${i}`, name: `${host} ${i}`, img: undefined });
          lib.order.push(id); out.push(id);
        }
      }
      await self.shiori.store.saveLibrary(lib);
      return out;
    }));
    const r = await sw.evaluate(async (ids) => {
      const run = self.shiori.runReleaseChecks({ ids: ids.slice(0, 3), force: true });
      await new Promise((res) => setTimeout(res, 300));
      const t0 = Date.now();
      const one = await self.shiori.runReleaseChecks({ ids: [ids[3]], force: true });
      const took = Date.now() - t0;
      const many = await run;
      const { relchk = {} } = await chrome.storage.local.get('relchk');
      return { took, one: one.checked, many: many.checked, noted: ids.filter((i) => relchk[i]).length };
    }, ids);
    assert.ok(r.took < 2000, `the one series waited ${r.took} ms`);
    assert.deepEqual([r.one, r.many, r.noted], [1, 3, 4]); // and each run kept the other's check times
    await sw.evaluate(async (x) => { for (const i of x) await self.shiori.handlers.remove({ id: i }).catch(() => {}); }, ids);
  });

  await t.test('a clock set back an hour does not hold back the next request to a site for an hour', async () => {
    let hits = 0;
    await ctx.route('https://e2e-clock.example/**', (r) => { hits++; return r.fulfill({ status: 503, contentType: 'text/html', body: '<title>Busy</title>' }); });
    const id = await sw.evaluate(async () => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary();
      const base = lib.entries.get(lib.order[0]), id = 'Qclockxxxx';
      lib.entries.set(id, { ...base, id, siteId: 'e2e-clock.example', slug: '/manga/c', url: 'https://e2e-clock.example/manga/c', name: 'clock', img: undefined });
      lib.order.push(id);
      await self.shiori.store.saveLibrary(lib);
      return id;
    }));
    const took = await sw.evaluate(async (id) => {
      await self.shiori.runReleaseChecks({ ids: [id], force: true });
      const real = Date.now;
      Date.now = () => real() - 3600e3; // NTP, or you, set the clock back
      try {
        const t0 = performance.now();
        await Promise.race([self.shiori.runReleaseChecks({ ids: [id], force: true }), new Promise((r) => setTimeout(r, 6000))]);
        return performance.now() - t0;
      } finally { Date.now = real; }
    }, id);
    assert.ok(took < 5000 && hits === 2, `the second request came after ${Math.round(took)} ms (${hits} requests)`);
    await sw.evaluate(async (i) => self.shiori.handlers.remove({ id: i }).catch(() => {}), id);
  });

  await t.test('the chapters pages list are remembered within a budget: session storage is shared with Undo', async () => {
    const r = await sw.evaluate(async () => {
      const chaps = (n, k) => Array.from({ length: n }, (_, i) => ({ chap: i + 1, url: `https://e2e.example/${k}/${i + 1}` }));
      // oldest first: b0, a1, b2 … a9. The names alternate, so a list sorted by name can't pass for one by age
      const listed = [];
      for (let s = 0; s < 10; s++) listed.push([`${'ba'[s % 2]}${s}`, chaps(3000, s)]);
      await chrome.storage.session.set({ listed });
      await self.shiori.rememberListed('new', chaps(5, 'new'), []);
      await self.shiori.rememberListed('a5', chaps(1, 'a5-more'), []); // seen again: the newest now
      const read = async () => { const l = (await chrome.storage.session.get('listed')).listed; await chrome.storage.session.remove('listed'); return l; }, all = await read();
      // long addresses take their room: a page's megabytes left none for Undo
      const long = (n, k, len) => chaps(n, k).map((c) => ({ ...c, url: c.url.padEnd(len, 'x') }));
      for (let s = 0; s < 6; s++) await self.shiori.rememberListed(`l${s}`, long(3000, s, 900), []);
      await self.shiori.rememberListed('huge', long(50, 'h', 200000), []);
      return [...all, ...await read()].map(([k, list]) => `${k}:${list.length}`);
    });
    assert.deepEqual(r, ['a3:3000', 'b4:3000', 'b6:3000', 'a7:3000', 'b8:3000', 'a9:3000', 'new:5', 'a5:3000', 'l4:3000', 'l5:3000'], 'the newest series, 4 MB in all');
  });

  await t.test('a big file goes in parts (one message holds at most 64 MiB): it arrives whole, or says it did not', async () => {
    const r = await sw.evaluate(async () => {
      const h = self.shiori.handlers;
      const first = await h.exportFile();
      const { id, size } = await h.exportFile(), third = Math.ceil(size / 3), parts = []; // (a second export replaces the first)
      const overlap = await Promise.resolve().then(() => h.exportPart({ id: first.id, from: 0, to: 10 })).catch((e) => e.message);
      for (let from = 0; from < size; from += third) parts.push(await h.exportPart({ id, from, to: Math.min(size, from + third) }));
      const text = parts.join('');
      for (let i = 0; i < 3; i++) await h.importPart({ id: 'a', i, part: text.slice(i * third, (i + 1) * third) });
      const inParts = await h.importFile({ upload: 'a', parts: 3, mode: 'merge', source: 'shiori', apply: false });
      const inOne = await h.importFile({ text, mode: 'merge', source: 'shiori', apply: false });
      const errs = [];
      await h.importPart({ id: 'b', i: 0, part: text.slice(0, third) });
      await h.importPart({ id: 'c', i: 1, part: 'x' }).catch((e) => errs.push(e.message)); // another file's part
      await h.importFile({ upload: 'b', parts: 3, mode: 'merge', source: 'shiori', apply: false }).catch((e) => errs.push(e.message)); // one missing
      return { parts: parts.length, same: text.length === size && !!JSON.parse(text).library, entries: inParts.summary.fileEntries, plans: [inParts.summary.planId, inOne.summary.planId], errs, overlap };
    });
    assert.equal(r.overlap, 'Export was interrupted: try again.', 'a part of an export another one replaced is refused, not a piece of the other');
    assert.equal(r.parts, 3);
    assert.ok(r.same, 'an export read in parts is the whole export');
    assert.ok(r.entries > 0);
    assert.equal(r.plans[0], r.plans[1], 'a backup sent in parts plans the same import as one sent whole');
    assert.deepEqual(r.errs, ['The file did not arrive whole: try again.', 'The file did not arrive whole: try again.']);
  });

  await t.test('importing the other browser\'s backup: its reading is no "Older progress came back" notice (only Replace raises it)', async () => {
    // Export / Import between two browsers, no sync: that one read the series to ch 10, this one pinned it later on ch 3
    const now = Date.now();
    const other = emptyLibrary();
    addEntry(other, { siteId: 'arena', slug: 'e2e-two-browsers', name: 'Two browsers', cLang: 'en', folder: 1, tags: [], ts: now - 7200e3, createTs: now - 7200e3, id: 'E2eTwoBr00' }, now - 7200e3);
    setProgress(other, 'E2eTwoBr00', 10, { now: now - 3600e3 });
    const r = await sw.evaluate(async ({ text, now }) => {
      const { store, handlers } = self.shiori;
      await store.withLock(async () => {
        const lib = await store.loadLibrary(), base = lib.entries.get(lib.order[0]);
        lib.entries.set('E2eTwoBr01', { ...base, id: 'E2eTwoBr01', siteId: 'arena', slug: 'e2e-two-browsers', url: undefined, name: 'Two browsers', img: undefined, progress: { chap: 3, ts: now }, createTs: now, ts: now });
        lib.order.push('E2eTwoBr01');
        await store.saveLibrary(lib);
      });
      const kept = (await chrome.storage.local.get('notices')).notices || [];
      await handlers.importFile({ text, mode: 'merge', source: 'shiori', apply: true });
      const e = [...(await store.loadLibrary()).entries.values()].find((x) => x.slug === 'e2e-two-browsers');
      const added = ((await chrome.storage.local.get('notices')).notices || []).filter((n) => !kept.some((k) => k.nid === n.nid));
      await handlers.remove({ id: e.id }).catch(() => {});
      await chrome.storage.local.set({ notices: kept });
      return { chap: e.progress?.chap, added };
    }, { text: exportBackup(other, () => undefined, now - 3600e3), now });
    assert.equal(r.chap, 10, 'the other browser\'s reading is kept');
    assert.deepEqual(r.added, [], 'was: "Older progress came back … (was ch 3)", whose Set back rolled that reading back on both browsers');
  });

  await t.test('the release check that finds the newest chapter confirms it: read it and the box says caught up', async () => {
    const list = '<!doctype html><title>Caught Up Series</title><h1>Caught Up Series</h1>' + [5, 4, 3, 2, 1].map((n) => `<a href="/e2e-caught-chapter-${n}/">Chapter ${n}</a>`).join('');
    await ctx.route('https://arenascan.com/manga/e2e-caught/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: list }));
    const { boxMode } = await sw.evaluate(() => self.shiori.store.getConfig());
    await sw.evaluate(() => self.shiori.handlers.savePrefs({ prefs: { boxMode: 'full' } }));
    const pg = await ctx.newPage();
    await pg.goto('https://arenascan.com/manga/e2e-caught/');
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://arenascan.com/manga/e2e-caught/' }))[0].id);
    const { id: cid } = await sw.evaluate((t) => self.shiori.handlers.pin({ tabId: t }), tabId); // its first check runs now
    let e = null;
    for (let i = 0; i < 100 && e?.latest?.chap !== 5; i++) { e = await sw.evaluate((x) => self.shiori.store.getEntry(x), cid); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(e.latest.chap, 5);
    await pg.bringToFront();
    await pg.goto('https://arenascan.com/e2e-caught-chapter-5/');
    const boxWhen = async (re) => {
      let text = null;
      for (let i = 0; i < 150 && !re.test(text || ''); i++) {
        text = await sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, func: () => {
          const st = globalThis.__shioriIndicator; return st && st.text && st.host && st.host.isConnected ? st.text() : null;
        } }))[0].result, tabId);
        await new Promise((r) => setTimeout(r, 100));
      }
      return text;
    };
    // (pinned from its series page, not started: its newest chapter is a skip, so the box asks first)
    assert.match(await boxWhen(/not saved/), /not savedChapter 5 · not started yet.*Save ch 5/);
    await sw.evaluate((t) => chrome.scripting.executeScript({ target: { tabId: t }, func: () => globalThis.__shioriIndicator.click('confirm') }), tabId);
    assert.match(await boxWhen(/caught up/), /caught up ✓Chapter 5/);
    await pg.close();
    await ctx.unroute('https://arenascan.com/manga/e2e-caught/');
    await sw.evaluate((m) => self.shiori.handlers.savePrefs({ prefs: { boxMode: m || 'compact' } }), boxMode);
  });

  await t.test('a cover lookup is noted before it is made: one the browser stops does not come first in every later run', async () => {
    // only the series pinned in the last step has no cover and no recent try (the others are marked tried just now)
    const cid = await sw.evaluate(async () => {
      const lib = await self.shiori.store.loadLibrary();
      const id = [...lib.entries.values()].find((e) => e.name === 'Caught Up Series' && !e.img)?.id;
      const { coverTry = {} } = await chrome.storage.local.get('coverTry');
      for (const e of lib.entries.values()) if (!e.img && e.id !== id) coverTry[e.id] = Date.now();
      delete coverTry[id];
      await chrome.storage.local.set({ coverTry });
      return id;
    });
    assert.ok(cid, 'the series pinned in the last step, without a cover');
    assert.equal((await sw.evaluate(() => self.shiori.store.getConfig())).releaseChecks, true, 'release checks on (the settings step), so lookups run');
    let noted = null;
    await ctx.route(/^https:\/\/arenascan\.com\/.*e2e-caught/, async (r) => {
      noted ??= await sw.evaluate(async (x) => !!((await chrome.storage.local.get('coverTry')).coverTry || {})[x], cid);
      return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Caught Up Series</title><h1>Caught Up Series</h1>' });
    });
    await sw.evaluate(() => self.shiori.fillMissingCovers());
    await ctx.unroute(/^https:\/\/arenascan\.com\/.*e2e-caught/);
    assert.equal(noted, true, 'the try was saved before the series page was asked');
  });

  await t.test('a skip keeps its Save button after Chrome stops the background and the box is redrawn', async () => {
    const id = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.slug === 'e2e-pin-test').id);
    const e = await sw.evaluate((i) => self.shiori.store.getEntry(i), id);
    const far = Math.floor(Math.max(e.progress.chap, e.latest?.chap ?? 0)) + 30;
    const pg = await ctx.newPage();
    await pg.bringToFront();
    await pg.goto(`https://arenascan.com/e2e-pin-test-chapter-${far}/`);
    const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pg.url());
    const box = () => sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, func: () => {
      const st = globalThis.__shioriIndicator; return st && st.text && st.host && st.host.isConnected ? st.text() : null;
    } }))[0].result, tabId);
    let text = null;
    for (let i = 0; i < 150 && !/Save ch/.test(text || ''); i++) { text = await box(); await pg.waitForTimeout(100); }
    assert.match(text, new RegExp(`not saved.*Save ch ${far}`));
    // Chrome stops the background ~30 s after its last call, and what it held in memory is gone
    const before = text;
    await sw.evaluate(() => { self.e2eBeforeStop = true; });
    await stopWorker(pg);
    // a library change (a sync, an edit) starts it again and redraws the box. (Playwright keeps the same
    // worker object, and its calls wait for the worker to run: a mark left in it tells that it started anew.)
    await app.evaluate(([i, name]) => chrome.runtime.sendMessage({ type: 'edit', id: i, patch: { name } }), [id, 'Far, after a stop']);
    assert.equal(await sw.evaluate(() => self.e2eBeforeStop), undefined, 'the background stopped and started again');
    for (let i = 0; i < 100 && (text === before || text === null); i++) { text = await box(); await pg.waitForTimeout(100); }
    assert.match(text, new RegExp(`not saved.*Save ch ${far}`), `was: ${JSON.stringify(text)}, the small tab without Save (the read was held in the stopped background's memory)`);
    assert.match(text, /Far, after a stop/); // the redraw for the edit
    await sw.evaluate(([i, name]) => self.shiori.handlers.edit({ id: i, patch: { name } }), [id, e.name]);
    await pg.close();
  });

  await t.test('a skip asks you, not the site: a chapter page whose title names another chapter than the site\'s list is not saved, nor is the site asked', async () => {
    // Weeb Central: a chapter's address is an id; its page's title says chapter 999, the series' list says 6
    const S = '01KB7YRNH4N0TQG3M75SB3ZP0T', CID = '01M9DW52MT1RYFCB5Z68S59FQE';
    let lists = 0;
    await ctx.route('https://weebcentral.com/**', (r) => {
      const p = new URL(r.request().url()).pathname;
      if (p === `/chapters/${CID}`) return r.fulfill({ status: 200, contentType: 'text/html', body: `<title>Chapter 999 | Haimiya | Weeb Central</title><a href="/series/${S}">Haimiya</a>` });
      if (p === `/series/${S}/full-chapter-list`) { lists++; return r.fulfill({ status: 200, contentType: 'text/html', body: `<a href="/chapters/${CID}"><span>Chapter 6</span></a>` }); }
      return r.fulfill({ status: 404, body: '' });
    });
    const id = await sw.evaluate(async (S) => self.shiori.store.withLock(async () => {
      const lib = await self.shiori.store.loadLibrary();
      const id = 'WeebLoop01', now = Date.now();
      lib.entries.set(id, { ...lib.entries.get(lib.order[0]), id, siteId: 'weebcentral', slug: S, url: `https://weebcentral.com/series/${S}`, name: 'Haimiya', img: undefined, progress: { chap: 5, ts: now }, latest: { chap: 5, ts: now } });
      lib.order.push(id);
      await self.shiori.store.saveLibrary(lib);
      return id;
    }), S);
    const pg = await ctx.newPage();
    try {
      await pg.bringToFront();
      await pg.goto(`https://weebcentral.com/chapters/${CID}`);
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pg.url());
      let text = null;
      for (let i = 0; i < 150 && !/not saved/.test(text || ''); i++) {
        text = await sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, func: () => globalThis.__shioriIndicator?.text?.() ?? null }))[0].result, tabId);
        await pg.waitForTimeout(100);
      }
      assert.match(text, /not savedChapter 999 · you were on 5.*Save ch 999No/, 'after 5 s in front: the box asks');
      await pg.waitForTimeout(3000);
      assert.equal(lists, 0, `the site was asked ${lists} times (its list can't tell a peek from a read)`);
      assert.equal((await sw.evaluate((i) => self.shiori.store.getEntry(i), id)).progress.chap, 5, 'Save ch 999 in the box decides');
    } finally {
      await pg.close();
      await ctx.unroute('https://weebcentral.com/**');
      await sw.evaluate((i) => self.shiori.handlers.remove({ id: i }), id);
    }
  });

  // two series at chapter 22 of 70 (no next chapter known): A for the reading box, B for the box turned off
  const skipSeries = () => sw.evaluate(async () => self.shiori.store.withLock(async () => {
    const lib = await self.shiori.store.loadLibrary(), base = lib.entries.get(lib.order[0]), now = Date.now();
    for (const [id, slug, name] of [['E2eSkipA01', 'e2e-skip-a', 'Skip A'], ['E2eSkipB01', 'e2e-skip-b', 'Skip B']]) {
      lib.entries.set(id, { ...base, id, siteId: 'arena', slug, url: undefined, name, img: undefined, folder: 1, progress: { chap: 22, ts: now - 60e3 }, latest: { chap: 70, ts: now - 60e3 }, next: undefined });
      if (!lib.order.includes(id)) lib.order.push(id);
    }
    await self.shiori.store.saveLibrary(lib);
  }));
  const chapOf = async (id) => { await sw.evaluate(async () => { await self.shiori.store.withLock(async () => {}); }); return (await sw.evaluate((i) => self.shiori.store.getEntry(i), id))?.progress?.chap; };
  const chapWhen = async (id, want, ms = 10000) => { let c; for (let i = 0; i < ms / 100 && (c = await chapOf(id)) !== want; i++) await new Promise((r) => setTimeout(r, 100)); return c; };

  await t.test('a skip asks first (Save / No): No leaves you where you were, reading on from there counts, and so does the page\'s own next chapter across a missing number', async () => {
    await skipSeries();
    const pg = await ctx.newPage();
    try {
      await pg.bringToFront();
      await pg.goto('https://arenascan.com/e2e-skip-a-chapter-66/');
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pg.url());
      const inBox = (fn, arg) => sw.evaluate(async ([t, src, a]) => (await chrome.scripting.executeScript({ target: { tabId: t }, func: new Function('a', `const st = globalThis.__shioriIndicator; return st && st.root && st.host && st.host.isConnected ? (${src})(st, a) : null`), args: [a] }))[0].result, [tabId, String(fn), arg ?? null]);
      const boxWhen = async (re) => { let s = null; for (let i = 0; i < 150 && !re.test(s || ''); i++) { s = await inBox((st) => st.text()); await pg.waitForTimeout(100); } return s; };
      // at 22, chapter 66 (the site has 70): a skip. The box opens by itself and asks
      assert.match(await boxWhen(/not saved/), /Skip AReading · not savedChapter 66 · you were on 22.*Save ch 66No/);
      assert.equal(await chapOf('E2eSkipA01'), 22);
      // No: not saved, the box gets small, nothing waiting in it (no dot); Save is still in it
      await inBox((st) => st.click('decline'));
      let tab = null;
      for (let i = 0; i < 50 && !tab?.tab; i++) { tab = await inBox((st) => ({ tab: !!st.root.querySelector('.tab'), dot: !!st.root.querySelector('.dot') })); await pg.waitForTimeout(100); }
      assert.deepEqual(tab, { tab: true, dot: false });
      await inBox((st) => st.click('expand'));
      let acts = null;
      for (let i = 0; i < 30 && !acts?.length; i++) { acts = await inBox((st) => [...st.root.querySelectorAll('.box [data-act]')].map((b) => b.dataset.act)); await pg.waitForTimeout(100); }
      assert.ok(acts.includes('confirm') && !acts.includes('decline'), `opened: ${acts}`);
      assert.equal(await chapOf('E2eSkipA01'), 22);
      // back to where you left off: 23 counts by itself
      await pg.goto('https://arenascan.com/e2e-skip-a-chapter-23/');
      assert.equal(await chapWhen('E2eSkipA01', 23), 23);
      // the No was for that visit: 66 again asks again
      await pg.goto('https://arenascan.com/e2e-skip-a-chapter-66/');
      assert.match(await boxWhen(/not saved/), /not savedChapter 66 · you were on 23.*Save ch 66No/);
      // unanswered, it is not saved later by itself either, when it became the next chapter (read up to 65 elsewhere)
      await sw.evaluate(() => self.shiori.handlers.setProgress({ id: 'E2eSkipA01', chap: 65, manual: true }));
      assert.match(await boxWhen(/you were on 65/), /not savedChapter 66 · you were on 65.*Save ch 66No/);
      await pg.waitForTimeout(1500);
      assert.equal(await chapOf('E2eSkipA01'), 65, 'no answer is a No');
      await sw.evaluate(() => self.shiori.handlers.setProgress({ id: 'E2eSkipA01', chap: 23, manual: true }));
      // ch 24's page links ch 26 as its next (the site has no 25): read on through it, nothing asks
      await ctx.route('https://arenascan.com/e2e-skip-a-chapter-24/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Chapter 24</title><link rel="next" href="/e2e-skip-a-chapter-26/"><h1>Chapter 24</h1>' }));
      await pg.goto('https://arenascan.com/e2e-skip-a-chapter-24/');
      assert.equal(await chapWhen('E2eSkipA01', 24), 24);
      let next = null; // the small tab's ›, drawn after the page's next was noted
      for (let i = 0; i < 100 && next !== 'Next ch 26'; i++) { next = await inBox((st) => st.root.querySelector('[data-act=next]')?.title ?? null); await pg.waitForTimeout(100); }
      assert.equal(next, 'Next ch 26');
      // as after a browser restart (the jump noted is gone): back on 24, its Next ch 26 clicked at once also counts
      await sw.evaluate(() => chrome.storage.session.remove('gaps'));
      await pg.reload();
      next = null;
      for (let i = 0; i < 200 && next !== 'Next ch 26'; i++) { next = await inBox((st) => st.root.querySelector('[data-act=next]')?.title ?? null); await pg.waitForTimeout(50); }
      await pg.goto('https://arenascan.com/e2e-skip-a-chapter-26/');
      assert.equal(await chapWhen('E2eSkipA01', 26), 26, 'the page\'s own next chapter is no skip');
    } finally {
      await pg.close();
      await ctx.unroute('https://arenascan.com/e2e-skip-a-chapter-24/');
    }
  });

  await t.test('with the reading box off a skip waits in a notice (Save ch N); one your other computer read up to counts after a sync', async () => {
    await skipSeries();
    const kept = await sw.evaluate(() => chrome.storage.local.get(['cfg', 'secret', 'sync', 'notices']));
    const server = fakeDav();
    await ctx.route('https://dav.test/**', async (route) => {
      const req = route.request();
      const res = await server.fetch(req.url(), { method: req.method(), headers: req.headers(), body: req.postDataBuffer() || undefined });
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
    const pg = await ctx.newPage(), pop = await ctx.newPage();
    const skipped = () => sw.evaluate(async () => (await self.shiori.handlers.notices()).filter((n) => n.kind === 'skipped'));
    try {
      await sw.evaluate(([url, user, token]) => self.shiori.handlers.saveSettings({ cfg: { davUrl: url, user, autoSync: true }, token }), [server.root, server.user, server.token]);
      let r = null; // a sync still running from an earlier test answers first: ask until this server is the one asked
      for (let i = 0; i < 3 && !(r && r.ok); i++) r = await sw.evaluate(() => self.shiori.runSync('manual'));
      assert.equal(r.ok, true, JSON.stringify(r));
      await sw.evaluate(() => self.shiori.store.setConfig({ pageIndicator: false }));
      await pg.waitForTimeout(5500); // the sync the two series' change set off runs now: it must not be what brings the other computer's reading
      // your other computer read Skip B up to 30, and synced
      const other = new Store(new MemoryArea());
      const dav = new WebDav({ url: server.root, user: server.user, token: server.token, fetch: server.fetch });
      await syncOnce({ store: other, dav });
      const lib = await other.loadLibrary();
      assert.ok(setProgress(lib, 'E2eSkipB01', 30, { now: Date.now() }));
      await other.saveLibrary(lib);
      await syncOnce({ store: other, dav });
      assert.equal(await chapOf('E2eSkipB01'), 22, 'this computer has not synced since');
      // here, at 22, chapter 31 is a skip: Shiori syncs first, and then it is the next chapter
      await pg.bringToFront();
      await pg.goto('https://arenascan.com/e2e-skip-b-chapter-31/');
      assert.equal(await chapWhen('E2eSkipB01', 31, 15000), 31);
      assert.deepEqual(await skipped(), []);
      // a skip the sync does not explain: nothing saved, and with no box to ask in, a notice does
      await pg.goto('https://arenascan.com/e2e-skip-b-chapter-40/');
      let list = [];
      for (let i = 0; i < 150 && !list.length; i++) { list = await skipped(); await pg.waitForTimeout(100); }
      assert.deepEqual(list.map((n) => [n.name, n.chap, n.from]), [['Skip B', 40, 31]]);
      assert.equal(await chapOf('E2eSkipB01'), 31);
      // in the popup and the library: Save ch 40 saves it, and the notice goes
      await pop.goto(`${base}/src/popup/popup.html`);
      await pop.waitForSelector('#notices .notice');
      assert.match(await pop.textContent('#notices'), /Skip B: ch 40 not saved.*you are on ch 31.*reading box is off.*Save ch 40/);
      await app.waitForFunction(() => /Skip B: ch 40 not saved/.test(document.querySelector('#notices')?.textContent || ''));
      await pop.click('#notices .notice button:not(.x)');
      assert.equal(await chapWhen('E2eSkipB01', 40), 40);
      for (let i = 0; i < 50 && (await skipped()).length; i++) await pg.waitForTimeout(100);
      assert.deepEqual(await skipped(), []);
      // one you read up to some other way (the series window, another tab) goes by itself
      await pg.goto('https://arenascan.com/e2e-skip-b-chapter-45/');
      for (let i = 0; i < 150 && !(await skipped()).length; i++) await pg.waitForTimeout(100);
      assert.deepEqual((await skipped()).map((n) => n.chap), [45]);
      await sw.evaluate(() => self.shiori.handlers.setProgress({ id: 'E2eSkipB01', chap: 45, manual: true }));
      assert.deepEqual(await skipped(), []);
      await sw.evaluate(() => self.shiori.handlers.setProgress({ id: 'E2eSkipB01', chap: 10, manual: true })); // set back later
      assert.deepEqual(await skipped(), [], 'it does not come back');
    } finally {
      await pg.close(); await pop.close();
      await ctx.unroute('https://dav.test/**');
      await sw.evaluate(async (k) => { await chrome.storage.local.remove(['cfg', 'secret', 'sync', 'notices'].filter((x) => !(x in k))); await chrome.storage.local.set(k); }, kept);
      await sw.evaluate(async () => { for (const id of ['E2eSkipA01', 'E2eSkipB01']) await self.shiori.handlers.remove({ id }).catch(() => {}); });
    }
  });

  await t.test('a skip in a tab opened ahead counts once you come back to it in order, also after a No', async () => {
    await skipSeries();
    const ahead = await ctx.newPage(), here = await ctx.newPage();
    try {
      await ahead.bringToFront();
      await ahead.goto('https://arenascan.com/e2e-skip-a-chapter-24/'); // at 22: a skip
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, ahead.url());
      const text = () => sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, func: () => globalThis.__shioriIndicator?.text?.() ?? null }))[0].result, tabId);
      let s = null;
      for (let i = 0; i < 150 && !/not saved/.test(s || ''); i++) { s = await text(); await ahead.waitForTimeout(100); }
      assert.match(s, /Chapter 24 · you were on 22.*Save ch 24No/);
      await sw.evaluate((t) => chrome.scripting.executeScript({ target: { tabId: t }, func: () => globalThis.__shioriIndicator.click('decline') }), tabId);
      // you read 23 in another tab, then come back to 24's tab: 5 s there, and it counts
      await here.bringToFront();
      await here.goto('https://arenascan.com/e2e-skip-a-chapter-23/');
      assert.equal(await chapWhen('E2eSkipA01', 23), 23);
      await ahead.bringToFront();
      assert.equal(await chapWhen('E2eSkipA01', 24), 24, 'read in order now');
    } finally {
      await ahead.close(); await here.close();
      await sw.evaluate(async () => { for (const id of ['E2eSkipA01', 'E2eSkipB01']) await self.shiori.handlers.remove({ id }).catch(() => {}); });
    }
  });

  await t.test('a skip on a site that doesn\'t let Shiori draw its box waits in a notice', async () => {
    await skipSeries();
    const pg = await ctx.newPage();
    const skipped = () => sw.evaluate(async () => (await self.shiori.handlers.notices()).filter((n) => n.kind === 'skipped'));
    try {
      await pg.goto('https://arenascan.com/e2e-skip-b-chapter-40/');
      await app.bringToFront(); // (its tab counts nothing by itself: the reads below are the test's own)
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pg.url());
      // Chrome's site access "on click", or Firefox without the permission: the box can't be drawn there
      await sw.evaluate(() => {
        const api = globalThis.browser ?? globalThis.chrome, real = api.scripting.executeScript;
        self.e2eRealExec = real;
        api.scripting.executeScript = function (o) { return o?.func?.name === 'renderPageIndicator' ? Promise.reject(new Error('Cannot access contents of the page')) : real.call(this, o); };
      });
      try {
        await sw.evaluate(([t, u]) => self.shiori.trackTab(t, u), [tabId, pg.url()]);
      } finally {
        await sw.evaluate(() => { (globalThis.browser ?? globalThis.chrome).scripting.executeScript = self.e2eRealExec; });
      }
      assert.deepEqual((await skipped()).map((n) => [n.name, n.chap]), [['Skip B', 40]]);
      assert.equal(await chapOf('E2eSkipB01'), 22);
      // its notice says why (the box is on here): not "the reading box is off"
      await app.waitForFunction(() => /Skip B: ch 40 not saved.*this site doesn't let Shiori show it/.test(document.querySelector('#notices')?.textContent || ''), null, { timeout: 5000 });
    } finally {
      await pg.close();
      await sw.evaluate(async () => {
        const { notices = [] } = await chrome.storage.local.get('notices');
        await chrome.storage.local.set({ notices: notices.filter((n) => n.kind !== 'skipped') });
        for (const id of ['E2eSkipA01', 'E2eSkipB01']) await self.shiori.handlers.remove({ id }).catch(() => {});
      });
    }
  });

  await t.test('a skip\'s question goes with its series: deleted, its page no longer asks', async () => {
    await skipSeries();
    const pg = await ctx.newPage();
    try {
      await pg.goto('https://arenascan.com/e2e-skip-a-chapter-40/');
      await app.bringToFront(); // (its tab counts nothing by itself: the read below is the test's own)
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pg.url());
      await sw.evaluate(([t, u]) => self.shiori.trackTab(t, u), [tabId, pg.url()]);
      const box = () => sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, func: () => { const r = globalThis.__shioriIndicator?.root; return { full: !!r?.querySelector('.box'), asks: !!r?.querySelector('[data-act=confirm]') }; } }))[0].result, tabId);
      let b = null;
      for (let i = 0; i < 50 && !b?.asks; i++) { b = await box(); await pg.waitForTimeout(100); }
      assert.deepEqual(b, { full: true, asks: true }, 'asks in the open box');
      await sw.evaluate(() => self.shiori.handlers.remove({ id: 'E2eSkipA01' }));
      for (let i = 0; i < 50 && (b.full || b.asks); i++) { b = await box(); await pg.waitForTimeout(100); }
      assert.deepEqual(b, { full: false, asks: false }, 'deleted: no question, no Save');
    } finally {
      await pg.close();
      await sw.evaluate(async () => {
        const { notices = [] } = await chrome.storage.local.get('notices');
        await chrome.storage.local.set({ notices: notices.filter((n) => n.kind !== 'skipped') });
        for (const id of ['E2eSkipA01', 'E2eSkipB01']) await self.shiori.handlers.remove({ id }).catch(() => {});
      });
    }
  });

  await t.test('two skip notices made in the same millisecond keep their own Save; the 20 notices kept lose skips first; page jumps keep the newest 300 series, of one or two missing numbers', async () => {
    await skipSeries();
    try {
      // 20 notices are kept: skips go first (one per series, and many with the box off), not another kind
      const kept = await sw.evaluate(async () => {
        const { notices: before = [] } = await chrome.storage.local.get('notices');
        await chrome.storage.local.set({ notices: [{ kind: 'restored', id: 'E2eKeptR', name: 'Kept', nid: 'r1', at: 1 }, ...Array.from({ length: 19 }, (_, i) => ({ kind: 'skipped', id: `E2eFake${i}`, name: 'x', chap: 9, url: 'https://arenascan.com/x-chapter-9/', nid: `s${i}`, at: 2 + i }))] });
        try {
          await self.shiori.noteSkip({ id: 'E2eSkipA01', chap: 30 }, 'https://arenascan.com/e2e-skip-a-chapter-30/');
          const { notices } = await chrome.storage.local.get('notices');
          return [notices.length, notices.some((n) => n.kind === 'restored'), notices.some((n) => n.id === 'E2eFake0'), notices.some((n) => n.id === 'E2eSkipA01')];
        } finally { await chrome.storage.local.set({ notices: before }); }
      });
      assert.deepEqual(kept, [20, true, false, true]);
      const r = await sw.evaluate(async () => {
        const real = Date.now;
        Date.now = () => 1.7e12;
        try {
          await self.shiori.noteSkip({ id: 'E2eSkipA01', chap: 50 }, 'https://arenascan.com/e2e-skip-a-chapter-50/');
          await self.shiori.noteSkip({ id: 'E2eSkipB01', chap: 60 }, 'https://arenascan.com/e2e-skip-b-chapter-60/');
        } finally { Date.now = real; }
        const mine = (await self.shiori.handlers.notices()).filter((n) => n.kind === 'skipped');
        await self.shiori.handlers.notice({ nid: mine.find((n) => n.id === 'E2eSkipB01').nid, act: 'fix' }); // Save on Skip B's
        const left = (await self.shiori.handlers.notices()).filter((n) => n.kind === 'skipped').map((n) => n.id);
        const [a, b] = await Promise.all(['E2eSkipA01', 'E2eSkipB01'].map((i) => self.shiori.store.getEntry(i)));
        // page jumps: 301 series noted, newest last (their names run backwards: a store that sorts would keep the wrong ones)
        await chrome.storage.session.remove('gaps');
        for (let i = 300; i >= 0; i--) await self.shiori.rememberGap(`https://arenascan.com/manga/e2e-gap-${String(i).padStart(3, '0')}/`, 1, 3);
        const gaps = (await chrome.storage.session.get('gaps')).gaps;
        const keys = (Array.isArray(gaps) ? gaps.map(([k]) => k) : Object.keys(gaps || {})).join(' ');
        // a next link 18 chapters on (broken, or a page's script) is no gap: reading it asks; two missing numbers are one
        await self.shiori.rememberGap('https://arenascan.com/manga/e2e-gap-far/', 22, 40);
        await self.shiori.rememberGap('https://arenascan.com/manga/e2e-gap-two/', 22, 25);
        const more = JSON.stringify((await chrome.storage.session.get('gaps')).gaps);
        await chrome.storage.session.remove('gaps');
        return { nids: new Set(mine.map((n) => n.nid)).size, left, a: a.progress.chap, b: b.progress.chap, kept: keys.split(' ').length, newest: keys.includes('e2e-gap-000'), oldest: keys.includes('e2e-gap-300'), far: more.includes('e2e-gap-far'), two: more.includes('e2e-gap-two') };
      });
      assert.deepEqual(r, { nids: 2, left: ['E2eSkipA01'], a: 22, b: 60, kept: 300, newest: true, oldest: false, far: false, two: true });
    } finally {
      await sw.evaluate(async () => {
        const { notices = [] } = await chrome.storage.local.get('notices');
        await chrome.storage.local.set({ notices: notices.filter((n) => n.kind !== 'skipped') });
        for (const id of ['E2eSkipA01', 'E2eSkipB01']) await self.shiori.handlers.remove({ id }).catch(() => {});
      });
    }
  });

  await t.test('one series\' check that fails once (a pin, the series window) does not look for its site elsewhere; a site that answers again drops its "moved?" notice', async () => {
    const r = await sw.evaluate(async () => {
      const { store, handlers } = self.shiori, id = 'OneFail001', S = '01KB7YRNH4N0TQG3M75SB3ZP0X';
      await store.withLock(async () => {
        const lib = await store.loadLibrary();
        lib.entries.set(id, { ...lib.entries.get(lib.order[0]), id, siteId: 'weebcentral', slug: S, url: `https://weebcentral.com/series/${S}`, name: 'One fail', img: undefined });
        lib.order.push(id);
        await store.saveLibrary(lib);
      });
      const looked = async () => (await chrome.storage.local.get('siteHealth')).siteHealth?.weebcentral?.looked;
      const before = await looked();
      const res = await self.shiori.runReleaseChecks({ ids: [id], force: true }); // (nothing answers here)
      const after = await looked();
      await handlers.remove({ id });
      return { kind: res.errors[0]?.kind, looked: after !== before };
    });
    assert.deepEqual(r, { kind: 'down', looked: false });
    // the site answers again: its "moved?" notice goes
    const moved = () => sw.evaluate(async () => ((await chrome.storage.local.get('notices')).notices || []).filter((n) => n.kind === 'moved'));
    await ctx.route('https://weebcentral.com/**', (q) => q.fulfill(new URL(q.request().url()).pathname.endsWith('/full-chapter-list')
      ? { status: 200, contentType: 'text/html', body: '<a href="/chapters/01M9DW52MT1RYFCB5Z68S59FQF"><span>Chapter 1</span></a>' } : { status: 404, body: '' }));
    try {
      await sw.evaluate(() => self.shiori.addNotices([{ kind: 'moved', id: 'weebcentral', name: 'Weeb Central', from: 'weebcentral.com', to: 'weebcentral.example', why: 'down' }]));
      assert.equal((await moved()).length, 1);
      const res = await sw.evaluate(async () => {
        const { store, handlers } = self.shiori, id = 'OneFail002', S = '01KB7YRNH4N0TQG3M75SB3ZP0Y';
        await store.withLock(async () => {
          const lib = await store.loadLibrary();
          lib.entries.set(id, { ...lib.entries.get(lib.order[0]), id, siteId: 'weebcentral', slug: S, url: `https://weebcentral.com/series/${S}`, name: 'Answers again', img: undefined });
          lib.order.push(id);
          await store.saveLibrary(lib);
        });
        try { return await self.shiori.runReleaseChecks({ ids: [id], force: true }); } finally { await handlers.remove({ id }); }
      });
      assert.deepEqual(res.errors, []);
      assert.equal((await moved()).length, 0);
    } finally {
      await ctx.unroute('https://weebcentral.com/**');
      for (const n of await moved()) await sw.evaluate((nid) => self.shiori.handlers.notice({ nid }), n.nid); // (else it covers the page's buttons)
    }
  });

  await t.test('a site that fails one release run is not looked for elsewhere (a site down for a moment); failing the next run too, it is', async () => {
    const r = await sw.evaluate(async () => {
      const { store, handlers } = self.shiori, id = 'TwoFail001', S = '01KB7YRNH4N0TQG3M75SB3ZP1A';
      const cfg = await store.getConfig();
      const { relchk: relchk0 = {}, siteHealth: health0 = {} } = await chrome.storage.local.get(['relchk', 'siteHealth']);
      await store.withLock(async () => {
        const lib = await store.loadLibrary();
        lib.entries.set(id, { ...lib.entries.get(lib.order[0]), id, siteId: 'weebcentral', slug: S, url: `https://weebcentral.com/series/${S}`, name: 'Two fails', img: undefined, folder: cfg.releaseFolder });
        lib.order.push(id);
        await store.saveLibrary(lib);
      });
      // a scheduled run with this series the only one due (every other one checked just now), the site never failed before
      const ids = [...(await store.loadLibrary()).entries.keys()];
      const due = async () => chrome.storage.local.set({ relchk: Object.fromEntries(ids.filter((k) => k !== id).map((k) => [k, Date.now()])) });
      const { weebcentral: _, ...rest } = health0;
      await chrome.storage.local.set({ siteHealth: rest });
      const looked = async () => (await chrome.storage.local.get('siteHealth')).siteHealth?.weebcentral?.looked;
      try {
        await due();
        const one = await self.shiori.runReleaseChecks({}); // (nothing answers here)
        const first = await looked();
        await due();
        await self.shiori.runReleaseChecks({});
        return { kind: one.errors?.[0]?.kind, first: first ?? null, second: typeof (await looked()) === 'number' };
      } finally {
        await handlers.remove({ id });
        await chrome.storage.local.set({ relchk: relchk0, siteHealth: health0 });
      }
    });
    assert.deepEqual(r, { kind: 'down', first: null, second: true });
  });

  await t.test('Pin and Move on a series page whose chapters are elsewhere under its name (/x-chapter-3/): that is the series', async () => {
    // MangaThemesia sites, which Shiori has no adapter for: the series at /manga/x/, its chapters at /x-chapter-N/
    const series = (n) => `<!doctype html><title>${n}</title><h1>${n}</h1><a href="/${n}-chapter-2/">Chapter 2</a><a href="/${n}-chapter-1/">Chapter 1</a>`;
    await ctx.route('https://themesia.example/**', (r) => {
      const m = /^\/manga\/([a-z-]+)\/$/.exec(new URL(r.request().url()).pathname);
      return r.fulfill(m ? { status: 200, contentType: 'text/html', body: series(m[1]) } : { status: 404, contentType: 'text/html', body: '<title>Not found</title>' });
    });
    const pg = await ctx.newPage();
    try {
      await pg.goto('https://themesia.example/manga/sun-and-shield/');
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pg.url());
      // the popup's Pin is for the page it showed: the tab gone on to another series meanwhile pins nothing
      const stale = await sw.evaluate((t) => self.shiori.handlers.pin({ tabId: t, folder: 1, url: 'https://themesia.example/manga/moon-and-spear/' }).then(() => 'pinned', (e) => e.message), tabId);
      assert.match(stale, /The page changed/);
      const pinned = await sw.evaluate((t) => self.shiori.handlers.pin({ tabId: t, folder: 1 }), tabId);
      const moved = await sw.evaluate(async () => {
        const { store, handlers } = self.shiori, id = 'MoveElse01';
        await store.withLock(async () => { const lib = await store.loadLibrary(); lib.entries.set(id, { ...lib.entries.get(lib.order[0]), id, slug: 'move-else', name: 'Moon and Spear', img: undefined }); lib.order.push(id); await store.saveLibrary(lib); });
        return handlers.move({ id, url: 'https://themesia.example/manga/moon-and-spear/' });
      });
      const [a, b] = await sw.evaluate((ids) => Promise.all(ids.map((i) => self.shiori.store.getEntry(i))), [pinned.id, moved.id]);
      assert.deepEqual([a.slug, a.url], ['/sun-and-shield', 'https://themesia.example/manga/sun-and-shield/']);
      assert.deepEqual([b.slug, b.url], ['/moon-and-spear', 'https://themesia.example/manga/moon-and-spear/']);
      await sw.evaluate(async (ids) => { for (const i of ids) await self.shiori.handlers.remove({ id: i }); }, [a.id, b.id]);
    } finally { await pg.close(); await ctx.unroute('https://themesia.example/**'); }
  });

  await t.test('Pin refuses a tracker\'s page (MyAnimeList…), as Add series and Move do', async () => {
    await ctx.route('https://myanimelist.net/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Berserk | Manga - MyAnimeList.net</title><h1>Berserk</h1>' }));
    const pg = await ctx.newPage();
    try {
      await pg.goto('https://myanimelist.net/manga/2/Berserk');
      const r = await sw.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ url: 'https://myanimelist.net/*' });
        return self.shiori.handlers.pin({ tabId: tab.id, folder: 1 }).then(async ({ id }) => { await self.shiori.handlers.remove({ id }); return 'pinned'; }, (e) => e.message);
      });
      assert.match(r, /^myanimelist\.net is a tracker/);
    } finally { await pg.close(); await ctx.unroute('https://myanimelist.net/**'); }
  });

  await t.test('Move and Restore: the next chapter you read there before is taken; one further on asks in a notice (Save ch N); Move refuses the home network, a tracker and a page that doesn\'t exist', async () => {
    const page = readFileSync(join(SITE_FIXTURES, 'arena-series.html'), 'utf8');
    await ctx.route('https://arenascan.com/manga/e2e-move-*/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: page }));
    const skipped = () => sw.evaluate(async () => (await self.shiori.handlers.notices()).filter((n) => n.kind === 'skipped').map((n) => [n.name, n.chap, n.from, n.why ?? null, n.nid]));
    const ids = [];
    try {
      const r = await sw.evaluate(async () => {
        const { store, handlers } = self.shiori;
        await store.withLock(async () => {
          const lib = await store.loadLibrary();
          for (const [id, name] of [['E2eMoveA01', 'Move Next'], ['E2eMoveB01', 'Move Far']]) {
            lib.entries.set(id, { ...lib.entries.get(lib.order[0]), id, slug: id.toLowerCase(), name, img: undefined, progress: { chap: 5, ts: Date.now() - 1e6 } });
            lib.order.push(id);
          }
          // read on the new site before moving there (noted as read before pinning): ch 6, the next one; ch 9, further on
          lib.seen['arena|e2e-move-next'] = { chap: 6, slug: 'e2e-move-next-chapter-6', ts: Date.now() };
          lib.seen['arena|e2e-move-far'] = { chap: 9, slug: 'e2e-move-far-chapter-9', ts: Date.now() };
          await store.saveLibrary(lib);
        });
        const refused = [];
        for (const url of ['http://192.168.1.20/manga/x/', 'https://myanimelist.net/manga/2/Berserk', 'https://arenascan.com/manga/gone-series/'])
          refused.push(await handlers.move({ id: 'E2eMoveA01', url }).then(() => 'moved', (e) => e.message));
        const a = await handlers.move({ id: 'E2eMoveA01', url: 'https://arenascan.com/manga/e2e-move-next/' });
        const b = await handlers.move({ id: 'E2eMoveB01', url: 'https://arenascan.com/manga/e2e-move-far/' });
        const [ea, eb] = await Promise.all([a.id, b.id].map((i) => store.getEntry(i)));
        return { refused, ids: [a.id, b.id], chaps: [ea.progress.chap, eb.progress.chap] };
      });
      ids.push(...r.ids);
      assert.match(r.refused[0], /home network/);
      assert.match(r.refused[1], /myanimelist\.net is a tracker/);
      assert.match(r.refused[2], /doesn't exist/);
      assert.deepEqual(r.chaps, [6, 5], 'the next chapter is taken; one further on is not saved without asking');
      let list = await skipped();
      assert.deepEqual(list.map((n) => n.slice(0, 4)), [['Move Far', 9, 5, 'move']]);
      await app.waitForFunction(() => /Move Far: ch 9 not saved.*before you moved the series here/.test(document.querySelector('#notices')?.textContent || ''), null, { timeout: 5000 });
      await sw.evaluate((nid) => self.shiori.handlers.notice({ nid, act: 'fix' }), list[0][4]); // Save ch 9: its address is the series' on the new site
      assert.equal(await chapOf(r.ids[1]), 9);
      // Restore: ch 8 of "Move Next" opened while it was in the trash is further on (it is at 6): asked, not taken
      const back = await sw.evaluate(async (id) => {
        const { store, handlers } = self.shiori;
        await handlers.remove({ id });
        await store.withLock(async () => { const lib = await store.loadLibrary(); lib.seen['arena|e2e-move-next'] = { chap: 8, slug: 'e2e-move-next-chapter-8', ts: Date.now() + 1 }; await store.saveLibrary(lib); });
        const { id: fresh } = await handlers.restore({ id });
        return { id: fresh, chap: (await store.getEntry(fresh)).progress.chap };
      }, r.ids[0]);
      ids.push(back.id);
      assert.equal(back.chap, 6);
      list = await skipped();
      assert.deepEqual(list.map((n) => n.slice(0, 4)), [['Move Next', 8, 6, 'restore']]);
      await app.waitForFunction(() => /Move Next: ch 8 not saved.*while the series was in the trash/.test(document.querySelector('#notices')?.textContent || ''), null, { timeout: 5000 });
    } finally {
      await ctx.unroute('https://arenascan.com/manga/e2e-move-*/');
      await sw.evaluate(async (all) => {
        const { notices = [] } = await chrome.storage.local.get('notices');
        await chrome.storage.local.set({ notices: notices.filter((n) => n.kind !== 'skipped') });
        for (const id of ['E2eMoveA01', 'E2eMoveB01', ...all]) await self.shiori.handlers.remove({ id }).catch(() => {});
        await self.shiori.handlers.purgeTrash();
      }, ids);
    }
  });

  await t.test('CSV: a spreadsheet merges in (new series added, a series you have only moves forward), and Export CSV lists the library', async () => {
    const mine = await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.siteId === 'arena' && e.url && typeof e.progress?.chap === 'number'));
    const csv = ['Title,URL,Status,Chapter',
      `"Renamed, maybe",${mine.url},Dropped,${mine.progress.chap + 5}`,
      'CSV Moon,https://e2e-csv.example/manga/csv-moon/,plan to read,4',
      'No address,,Reading,1'].join('\r\n');
    await app.click('#openSettings'); await app.click('#menu button[data-tab=io]');
    await app.check('input[name=source][value=csv]');
    assert.equal(await app.isDisabled('input[name=mode][value=replace]'), true, 'a CSV only merges');
    await app.setInputFiles('#file', { name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await app.waitForSelector('#summary .summary');
    const facts = await app.$$eval('#summary dl dt', (dts) => Object.fromEntries(dts.map((dt) => [dt.textContent, dt.nextElementSibling.textContent])));
    assert.deepEqual([facts['In file'], facts['Left out'], facts.New, facts.Updated, facts.File], ['2 series', '1 row with no series Shiori can add (see Warnings)', '1', '1', 'CSV']);
    assert.match(await app.textContent('#summary .summary'), /one you have only moves on to a further chapter/, 'not "newer edits win": the file\'s never do');
    await app.click('#summary button:has-text("Merge 2 changes")');
    await app.waitForSelector('#summary .ok-text');
    const [after, moon] = await sw.evaluate(async (id) => { const l = await self.shiori.store.loadLibrary(); return [l.entries.get(id), [...l.entries.values()].find((e) => e.siteId === 'e2e-csv.example')]; }, mine.id);
    assert.deepEqual([after.progress.chap, after.name, after.folder], [mine.progress.chap + 5, mine.name, mine.folder], 'only the chapter moved');
    assert.deepEqual([moon.name, moon.folder, moon.progress.chap], ['CSV Moon', 3, 4]);
    const [dl] = await Promise.all([app.waitForEvent('download'), app.click('#exportCsv')]);
    assert.match(dl.suggestedFilename(), /^Shiori-\d{8}\.csv$/);
    const text = readFileSync(await dl.path(), 'utf8');
    assert.ok(text.startsWith('\ufeffName,Address,Site,Folder,Chapter,'));
    assert.ok(text.includes('CSV Moon,https://e2e-csv.example/manga/csv-moon,e2e-csv.example,Planned,4,'), 'the new series is in it');
    await sw.evaluate(async (id) => { await self.shiori.handlers.remove({ id }); }, moon.id);
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('Import: the same file picked again is read again (a CSV fixed after its dry run); one that can\'t be read says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shiori-csv-')), file = join(dir, 'list.csv');
    const row = (n) => `Series ${n},https://e2e-csv.example/manga/again-${n}/\n`;
    const cdp = await ctx.newCDPSession(app);
    // through the browser, as you pick one: Playwright's own setInputFiles sends "change" for the same file too
    const pick = async (path) => {
      await Promise.all([app.waitForEvent('filechooser'), app.click('#file')]);
      const { root: doc } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#file' });
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [path] });
    };
    const inFile = (n) => app.waitForFunction((t) => document.querySelector('#summary dl dd')?.textContent === t, `${n} series`, { timeout: 5000 });
    try {
      await app.click('#openSettings'); await app.click('#menu button[data-tab=io]');
      await app.check('input[name=source][value=csv]');
      writeFileSync(file, `Name,URL\n${row(1)}`);
      await pick(file);
      await inFile(1);
      writeFileSync(file, `Name,URL\n${row(1)}${row(2)}`);
      await pick(file);
      await inFile(2);
      await pick(join(dir, 'gone.csv'));
      await app.waitForFunction(() => /Cannot read the file/.test(document.querySelector('#summary .err-text')?.textContent || ''), null, { timeout: 5000 });
    } finally {
      await cdp.detach();
      rmSync(dir, { recursive: true, force: true });
      await app.click('#folderTabs button[data-folder=""]');
    }
  });

  await t.test('Add series: by its address on any manga site, named from the page, at the chapter in the address; one you have opens; the home network is refused', async () => {
    const site = 'https://e2e-addmanga.example';
    const pages = {
      '/manga/moon-and-sword': '<!doctype html><title>Read Moon &amp; Sword Manga Online - Addmanga</title><meta property="og:title" content="Moon &amp; Sword"><h1>Moon &amp; Sword Chapter 7</h1>',
      // its chapters at the site's root, as the MangaThemesia theme keeps them
      '/manga/sun-and-shield': '<!doctype html><title>Sun and Shield</title><h1>Sun and Shield</h1><a href="/sun-and-shield-chapter-2/">Chapter 2</a><a href="/sun-and-shield-chapter-1/">Chapter 1</a>',
      '/manga/slow-series': '<!doctype html><title>Slow Series</title><h1>Slow Series</h1>',
      // the name the page shows: not the commented-out heading, no control characters
      '/manga/plain-name': '<!doctype html><!-- <h1>Old Theme Name</h1> --><title>T</title><h1>Plain\u0001 Na&#150;me\u202e</h1>',
    };
    await ctx.route('https://arenascan.com/manga/**', (r) => r.fulfill({ status: 404, contentType: 'text/html', body: '<title>Not found</title>' }));
    await ctx.route(`${site}/**`, async (r) => {
      const page = Object.entries(pages).find(([p]) => new URL(r.request().url()).pathname.startsWith(p));
      if (page?.[0] === '/manga/slow-series') await new Promise((res) => setTimeout(res, 4000)); // time to press Esc and Cancel (2 s was sometimes too short)
      if (new URL(r.request().url()).pathname.startsWith('/manga/gone-series')) return r.fulfill({ status: 403, contentType: 'text/html', body: '<title>Forbidden</title>' });
      return page ? r.fulfill({ status: 200, contentType: 'text/html', body: page[1] }) : r.fulfill({ status: 404, contentType: 'text/html', body: '<title>Not found</title>' });
    });
    const ours = () => sw.evaluate(async (host) => [...(await self.shiori.store.loadLibrary()).entries.values()].filter((e) => e.siteId === host), new URL(site).hostname);
    const add = async (fields) => {
      await app.click('#addOpen');
      for (const [k, v] of Object.entries(fields)) await app.fill(`#addForm [name=${k}]`, v);
      await app.click('#addForm button[type=submit]');
    };
    const closeSeries = async () => { await app.keyboard.press('Escape'); await app.waitForSelector('#edit[open]', { state: 'detached' }).catch(() => {}); };
    const releaseFolder = async (f) => {
      await app.click('#openSettings'); await app.click('#menu button[data-tab=settings]');
      await app.selectOption('#settings [name=releaseFolder]', String(f));
      await app.click('#settings button[type=submit]');
      await app.waitForFunction(() => document.querySelector('#settingsMsg').textContent === 'Saved.');
      await app.click('#folderTabs button[data-folder=""]');
    };
    try {
      const was = await sw.evaluate(async () => (await self.shiori.store.getConfig()).releaseFolder);
      await releaseFolder(was === 2 ? 3 : 2);
      await app.click('#addOpen');
      assert.equal(await app.inputValue('#addForm [name=folder]'), String(was === 2 ? 3 : 2), 'it starts in the release-check folder, as Pin');
      await app.click('#addForm button[value=cancel]');
      await releaseFolder(was);
      await app.click('#folderTabs button[data-folder=""]');
      await add({ url: `${site}/manga/moon-and-sword/chapter-7` });
      await app.waitForSelector('#edit[open]'); // its series window opens
      let mine = await ours();
      assert.equal(mine.length, 1);
      assert.deepEqual([mine[0].name, mine[0].slug, mine[0].progress?.chap, mine[0].folder], ['Moon & Sword', '/manga/moon-and-sword', 7, 1]);
      await closeSeries();
      await add({ url: `${site}/manga/moon-and-sword` }); // the same series, by its own page
      await app.waitForSelector('#edit[open]');
      assert.equal(await app.textContent('#announce'), 'That series is already in your library.');
      assert.equal((await ours()).length, 1, 'not added twice');
      await closeSeries();
      await add({ url: `${site}/manga/sun-and-shield/`, name: 'Sun and Shield' }); // its chapters elsewhere: that is the series, also with a name typed
      await app.waitForSelector('#edit[open]');
      const sun = (await ours()).find((e) => e.name === 'Sun and Shield');
      assert.deepEqual([sun?.slug, sun?.url], ['/sun-and-shield', `${site}/manga/sun-and-shield/`], 'reading /sun-and-shield-chapter-3/ counts');
      await closeSeries();
      await add({ url: `${site}/manga/plain-name` });
      await app.waitForSelector('#edit[open]');
      assert.ok((await ours()).some((e) => e.name === 'Plain Name'), JSON.stringify((await ours()).map((e) => e.name)));
      await closeSeries();
      await add({ url: `${site}/manga/slow-series/` }); // Esc and Cancel while it is being added: it can't be called back, so the dialog stays
      await app.keyboard.press('Escape');
      await app.click('#addForm button[value=cancel]');
      assert.equal(await app.evaluate(() => document.querySelector('#addSeries').open), true, 'still open while adding');
      await app.waitForSelector('#edit[open]'); // then the series opens, as it does without them
      await closeSeries();
      await add({ url: 'http://192.168.1.10/manga/home-made' });
      await app.waitForSelector('#addErr:not([hidden])');
      assert.match(await app.textContent('#addErr'), /home network/);
      await app.fill('#addForm [name=url]', 'https://myanimelist.net/manga/21/Death_Note'); // a tracker's page: refused before anything is asked
      await app.click('#addForm button[type=submit]');
      await app.waitForFunction(() => /is a tracker/.test(document.querySelector('#addErr').textContent));
      await app.fill('#addForm [name=url]', `${site}/manga/`); // the site's list of series: none of them
      await app.click('#addForm button[type=submit]');
      await app.waitForFunction(() => /not a series or chapter page/.test(document.querySelector('#addErr').textContent));
      await app.fill('#addForm [name=url]', 'https://weebcentral.com/chapters/01J76XBCGPAXB5YDDE8YDQQG8M'); // a chapter whose address doesn't say its series
      await app.click('#addForm button[type=submit]');
      await app.waitForFunction(() => /can't tell the series from this chapter/.test(document.querySelector('#addErr').textContent));
      await app.fill('#addForm [name=url]', `${site}/manga/no-such-series`); // a mistyped address (404): not added, even with a name
      await app.fill('#addForm [name=name]', 'No Such Series');
      await app.click('#addForm button[type=submit]');
      await app.waitForFunction(() => /That page doesn't exist \(HTTP 404/.test(document.querySelector('#addErr').textContent));
      await app.evaluate(() => { document.querySelector('#addErr').textContent = ''; });
      await app.fill('#addForm [name=url]', 'https://arenascan.com/manga/no-such-series-e2e/'); // also on a site Shiori knows
      await app.click('#addForm button[type=submit]');
      await app.waitForFunction(() => /That page doesn't exist \(HTTP 404/.test(document.querySelector('#addErr').textContent));
      await app.fill('#addForm [name=name]', '');
      await app.fill('#addForm [name=url]', `${site}/manga/gone-series`); // a page that can't be read (403): the name is asked for
      await app.click('#addForm button[type=submit]');
      await app.waitForFunction(() => /Type its name/.test(document.querySelector('#addErr').textContent));
      await app.fill('#addForm [name=name]', 'Gone Series');
      await app.fill('#addForm [name=chap]', '0');
      await app.selectOption('#addForm [name=folder]', '3');
      await app.click('#addForm button[type=submit]');
      await app.waitForSelector('#edit[open]');
      mine = await ours();
      const gone = mine.find((e) => e.slug === '/manga/gone-series');
      assert.deepEqual([gone?.name, gone?.progress, gone?.folder, gone?.startTs], ['Gone Series', undefined, 3, undefined], 'as typed, in Planned; 0: not started');
      await closeSeries();
    } finally {
      await app.evaluate(() => document.querySelector('#addSeries').open && document.querySelector('#addSeries').close());
      await ctx.unroute(`${site}/**`);
      await ctx.unroute('https://arenascan.com/manga/**');
      await sw.evaluate(async (ids) => { for (const id of ids) await self.shiori.handlers.remove({ id }); }, (await ours()).map((e) => e.id));
    }
  });

  await t.test('Add series: an address the site sends on to the series\' current one (a renamed series, an old link) adds that one', async () => {
    const r = await sw.evaluate(async () => {
      // (a redirect routed by the test never reaches the worker's fetch: the fetch is stood in for)
      const real = self.fetch, site = 'https://renamed.example';
      const page = '<!doctype html><title>Night Walker</title><h1>Night Walker</h1><a href="/manga/night-walker/chapter-2/">Chapter 2</a><a href="/manga/night-walker/chapter-1/">Chapter 1</a>';
      self.fetch = async (url, opts) => {
        const u = new URL(url);
        if (u.hostname !== 'renamed.example') return real(url, opts);
        const res = new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
        const old = u.pathname.startsWith('/manga/nightwalker-old');
        Object.defineProperty(res, 'url', { value: old ? `${site}/manga/night-walker/` : u.href });
        Object.defineProperty(res, 'redirected', { value: old });
        return res;
      };
      try {
        const { id } = await self.shiori.handlers.addByUrl({ url: `${site}/manga/nightwalker-old/`, folder: 1 });
        const e = await self.shiori.store.getEntry(id);
        await self.shiori.handlers.remove({ id });
        // an old chapter's address sent on to the series page: added at that chapter
        const { id: id2 } = await self.shiori.handlers.addByUrl({ url: `${site}/manga/nightwalker-old/chapter-5/`, folder: 1 });
        const e2 = await self.shiori.store.getEntry(id2);
        await self.shiori.handlers.remove({ id: id2 });
        return { slug: e.slug, url: e.url, at: [e2.slug, e2.progress?.chap] };
      } finally { self.fetch = real; }
    });
    assert.deepEqual(r, { slug: '/manga/night-walker', url: 'https://renamed.example/manga/night-walker', at: ['/manga/night-walker', 5] });
  });

  await t.test('the home network: a site that sends Shiori there gets no request through, an answer from there is not read, a sync server there is still asked', async () => {
    const hits = { lan: [], site: [], dav: [] };
    const serve = (fn) => new Promise((r) => { const s = createServer(fn); s.listen(0, '127.0.0.1', () => r(s)); });
    // a router on the home network
    const lan = await serve((req, res) => { hits.lan.push(req.url); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<title>Router admin</title>'); });
    // a manga site (a public name, on this machine by the launch rules) that sends every address on to the router
    const site = await serve((req, res) => { hits.site.push(req.url); res.writeHead(302, { Location: `http://127.0.0.1:${lan.address().port}/admin` }); res.end(); });
    // a sync server on the home network
    const dav = await serve((req, res) => { hits.dav.push(req.method); res.writeHead(404); res.end(); });
    const kept = await sw.evaluate(() => chrome.storage.local.get(['cfg', 'secret', 'sync']));
    const rules = () => sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
    const tryAdd = async () => {
      await app.click('#addOpen');
      await app.fill('#addForm [name=url]', `http://e2e-redirect.example:${site.address().port}/manga/router-series`);
      await app.click('#addForm button[type=submit]');
      await app.waitForSelector('#addErr:not([hidden])');
      const err = await app.textContent('#addErr');
      await app.click('#addForm button[value=cancel]');
      return err;
    };
    try {
      // what Chrome stops is what Shiori calls the home network (privateUrl)
      const { privateUrl } = await import('../src/lib/cover.js');
      const urls = ['http://127.0.0.1:8080/x', 'http://0x7f.1/', 'https://10.1.2.3/', 'https://192.168.0.1/', 'http://169.254.169.254/latest/meta-data/', 'https://172.16.0.1/',
        'https://172.31.255.255/', 'https://172.32.0.1/', 'https://100.64.0.1/', 'https://100.128.0.1/', 'https://0.0.0.0/', 'http://[::1]:3000/', 'http://[fd00::1]/', 'http://localhost:1/',
        'http://router/', 'http://router./admin', 'https://nas.local/', 'https://NAS.Local./x', 'https://a.b.home.arpa/', 'https://x.fritz.box/', 'https://myfritz.box/', 'https://speedport.ip/',
        'https://user:pw@192.168.1.1/', 'https://comix.to/', 'https://example.com/a.local/', 'https://127.0.0.1.nip.io/', 'https://local.example.com/', 'https://manga.box/',
        'https://example.com/?u=http://192.168.1.1/', 'https://fritz.box.example.com/', 'https://192.168.1.1.example.com/',
        'https://x.y.lan./', 'https://a.intranet:8443/', 'https://a.localdomain6/', 'https://www.who.int/', 'https://x.homes/', 'https://a.planet/'];
      const matched = await sw.evaluate((urls) => Promise.all(urls.map(async (url) => (await chrome.declarativeNetRequest.testMatchOutcome({ url, type: 'xmlhttprequest', initiator: `chrome-extension://${chrome.runtime.id}` })).matchedRules.map((m) => m.ruleId))), urls);
      const blocks = (await rules()).filter((r) => r.action.type === 'block').map((r) => r.id);
      assert.equal(blocks.length, 4, 'the rules are set');
      assert.deepEqual(urls.filter((u, i) => (matched[i].length > 0 && matched[i].every((id) => blocks.includes(id))) !== privateUrl(u)), []);
      // Add series on that site: the site is asked, the router never
      assert.match(await tryAdd(), /couldn't read the series name from that page \(e2e-redirect\.example:\d+ is not answering/);
      assert.ok(hits.site.length > 0, 'the site was asked');
      assert.deepEqual(hits.lan, [], 'the router got no request');
      // without the rules (as in Firefox): the router gets the request, but what it answers is not read
      const set = await rules();
      await sw.evaluate((ids) => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids }), set.map((r) => r.id));
      try {
        assert.match(await tryAdd(), /sends Shiori to this machine or the home network \(127\.0\.0\.1:\d+\): Shiori doesn't read it/);
        assert.deepEqual(hits.lan, ['/admin']);
      } finally {
        await sw.evaluate((add) => chrome.declarativeNetRequest.updateSessionRules({ addRules: add }), set);
      }
      // a sync server on the home network: Save asks it, and the router still gets nothing
      hits.lan.length = 0;
      await sw.evaluate((url) => self.shiori.handlers.saveSettings({ cfg: { davUrl: url, user: 'u', autoSync: false }, token: 'app-password' }), `http://127.0.0.1:${dav.address().port}/`);
      assert.ok(hits.dav.includes('PROPFIND'), JSON.stringify(hits.dav));
      assert.match(await tryAdd(), /is not answering/);
      assert.deepEqual(hits.lan, []);
    } finally {
      await app.evaluate(() => document.querySelector('#addSeries').open && document.querySelector('#addSeries').close());
      await sw.evaluate(async (k) => { await chrome.storage.local.remove(['cfg', 'secret', 'sync'].filter((x) => !(x in k))); await chrome.storage.local.set(k); }, kept);
      for (const s of [lan, site, dav]) s.close();
    }
    // the rules follow the settings however they are written: the server saved before is the one let through again
    const allowed = async () => (await rules()).filter((r) => r.action.type === 'allow').map((r) => r.condition.urlFilter);
    const want = kept.cfg?.davUrl ? [`|${new URL(kept.cfg.davUrl).origin}/`] : [];
    for (let i = 0; i < 50 && JSON.stringify(await allowed()) !== JSON.stringify(want); i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(await allowed(), want);
    assert.ok(!(await sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].some((e) => e.name === 'Router admin'))));
  });

  await t.test('Trash: Delete keeps a series 30 days; Restore brings it back with its chapter and cover; Empty trash deletes for good', async () => {
    await sw.evaluate(() => self.shiori.handlers.purgeTrash()); // what earlier steps cleaned up
    const x = await sw.evaluate(async () => { const l = await self.shiori.store.loadLibrary(); const keys = new Set(await self.shiori.store.coverKeys()); return [...l.entries.values()].find((e) => keys.has(e.img) && typeof e.progress?.chap === 'number'); });
    await app.click('#folderTabs button[data-folder=""]');
    await app.click(`#grid .tile[data-id="${x.id}"]`);
    await app.click('#edit .edit-toggle');
    await app.click('#edit button.danger');
    await app.waitForSelector('dialog#confirm[open]');
    assert.match(await app.textContent('#confirm .c-body'), /^It waits 30 days in the trash \(☰ → Trash\)/);
    await app.click('#confirm .c-ok');
    await app.waitForFunction((id) => !document.querySelector(`#grid .tile[data-id="${id}"]`), x.id);
    await sw.evaluate(() => self.shiori.handlers.purgeTrash({ id: '' })); // Delete now on a series whose id is "" (an import can bring one): that one only
    await app.click('#openSettings'); await app.click('#menu button[data-tab=trash]');
    await app.waitForSelector('#trash .trash-item');
    assert.equal(await app.textContent('#trash .trash-item strong'), x.name);
    assert.match(await app.textContent('#trash .trash-item'), /Deleted just now · 30 days left/);
    assert.equal(await app.getAttribute('#trash .trash-item button:text-is("Restore")', 'aria-label'), `Restore ${x.name} (${x.siteId})`); // (which one, to a screen reader)
    await app.click('#trash .trash-item button:text-is("Restore")');
    await app.waitForSelector('#trash p.muted');
    assert.equal(await app.evaluate(() => document.activeElement?.id), 'trash', 'the keyboard focus stays in the list, not back at the page\'s top');
    const back = await sw.evaluate(async (name) => [...(await self.shiori.store.loadLibrary()).entries.values()].find((e) => e.name === name), x.name);
    assert.deepEqual([back.progress.chap, back.img, back.folder, back.tags], [x.progress.chap, x.img, x.folder, x.tags]);
    assert.ok(await sw.evaluate((img) => self.shiori.store.getCover(img), x.img), 'its cover is here');
    await sw.evaluate((id) => self.shiori.handlers.remove({ id }), back.id);
    await app.waitForSelector('#trash .trash-item'); // the page follows the library
    await app.click('#emptyTrash');
    await app.waitForSelector('dialog#confirm[open]');
    // one deleted while you confirm (your other computer's, by a sync): not one you saw, so it stays
    await sw.evaluate(async () => {
      const { store, handlers } = self.shiori;
      await store.withLock(async () => { const lib = await store.loadLibrary(); lib.entries.set('E2eLateDel', { ...lib.entries.get(lib.order[0]), id: 'E2eLateDel', slug: 'e2e-late-del', name: 'Late delete', img: undefined }); lib.order.push('E2eLateDel'); await store.saveLibrary(lib); });
      await handlers.remove({ id: 'E2eLateDel' });
    });
    await app.click('#confirm .c-ok');
    await app.waitForFunction(() => [...document.querySelectorAll('#trash .trash-item strong')].map((n) => n.textContent).join() === 'Late delete');
    assert.deepEqual(await sw.evaluate(async (id) => { const t = (await self.shiori.store.loadLibrary()).trash; return [!!t[id].e, !!t.E2eLateDel?.e]; }, back.id), [false, true]);
    await sw.evaluate(() => self.shiori.handlers.purgeTrash());
    await app.waitForSelector('#trash p.muted');
    await app.click('#folderTabs button[data-folder=""]');
  });

  await t.test('no console errors on extension pages', () => {
    assert.deepEqual(consoleErrors.filter((e) => !/net::ERR_|Failed to load resource/.test(e)), []);
  });
});
