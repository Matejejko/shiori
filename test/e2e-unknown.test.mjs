// Reading on sites Shiori doesn't know, in headless Chromium: followed where the page says its chapter, else saved by hand in
// the popup. A browser of its own, beside e2e.test.mjs. Every site here is made up (ctx.route).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlaywright, launchShiori } from './helpers.mjs';

const pw = await loadPlaywright();

test('e2e: sites Shiori does not know', { skip: !pw && 'playwright not installed (npm i -D playwright)', timeout: 120_000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'shiori-unknown-'));
  const ctx = await launchShiori(pw, profile);
  t.after(async () => { await ctx.close(); rmSync(profile, { recursive: true, force: true }); });
  ctx.setDefaultTimeout(12_000);
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const base = `chrome-extension://${new URL(sw.url()).host}`;
  await sw.evaluate(() => self.shiori.store.setConfig({ releaseChecks: false, autoSync: false }));
  const page = await ctx.newPage(), popup = await ctx.newPage(), errors = [];
  popup.on('pageerror', (e) => errors.push(e.message));
  const tabOf = () => sw.evaluate(async (u) => (await chrome.tabs.query({})).find((x) => x.url === u)?.id, page.url());
  const openPopup = async () => { await popup.goto(`${base}/src/popup/popup.html?tab=${await tabOf()}`); await popup.waitForSelector('#current form'); };
  const all = () => sw.evaluate(async () => [...(await self.shiori.store.loadLibrary()).entries.values()].map((e) => ({ name: e.name, slug: e.slug, url: e.url, chap: e.progress?.chap })));
  const until = async (fn, what) => { let v; for (let i = 0; i < 100; i++) { v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
  const box = async () => sw.evaluate(async (tabId) => (await chrome.scripting.executeScript({ target: { tabId }, func: () => (globalThis.__shioriIndicator?.host?.isConnected ? { text: globalThis.__shioriIndicator.text(), go: globalThis.__shioriIndicator.root.querySelector('.go')?.getAttribute('href') } : null) }))[0].result, await tabOf());
  const clear = () => sw.evaluate(async () => { const { store } = self.shiori; await store.withLock(async () => { const lib = await store.loadLibrary(); lib.entries.clear(); lib.meta.clear(); lib.order.length = 0; await store.saveLibrary(lib); }); });
  const html = (r, title, body = '') => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}` });

  await t.test('chapters with only a number in their address: the box, Pin from the popup at that chapter, and reading on counts', async () => {
    await ctx.route('https://num.example/**', (r) => {
      const n = Number(/^\/manga\/solo\/(\d+)$/.exec(new URL(r.request().url()).pathname)?.[1]);
      return n ? html(r, `Solo Chapter ${n} | Num Manga`, `<a href="/manga/solo">Solo</a><a href="/manga/solo/${n + 1}">Next</a>`) : html(r, 'Solo | Num Manga', '<a href="/manga/solo/6">Chapter 6</a><a href="/manga/solo/5">Chapter 5</a>');
    });
    await page.goto('https://num.example/manga/solo/5');
    assert.equal((await until(async () => { const b = await box(); return b?.go && b; }, 'a box with the next chapter')).go, 'https://num.example/manga/solo/6');
    await openPopup();
    assert.match(await popup.innerText('#current'), /This page: chapter 5/);
    assert.equal(await popup.inputValue('#chapterRead'), '5');
    await popup.click('#current button[type=submit]');
    assert.deepEqual(await until(async () => { const l = await all(); return l.length && l; }, 'pinned'), [{ name: 'Solo', slug: '/manga/solo', url: 'https://num.example/manga/solo', chap: 5 }]);
    await page.bringToFront();
    await page.goto('https://num.example/manga/solo/6');
    await until(async () => (await all())[0].chap === 6, 'chapter 6 counted');
    assert.match((await box()).text, /6/);
  });

  await t.test('a page that says no chapter: typed in the popup, then the next one saved to the same series; a start page is refused', async () => {
    await clear();
    await ctx.route('https://odd.example/**', (r) => html(r, 'Reader', '<p>pictures</p>'));
    await page.goto('https://odd.example/v/abcq');
    await openPopup();
    assert.match(await popup.innerText('#current'), /No chapter found/);
    assert.equal(await popup.locator('#current select[aria-label=Series]').count(), 0); // nothing of this site yet
    await popup.fill('#current input[aria-label=Name]', 'Odd One'); await popup.fill('#chapterRead', '7');
    await popup.screenshot({ path: process.env.SHIORI_SHOT ? `${process.env.SHIORI_SHOT}/popup-new.png` : undefined });
    await popup.click('#current button[type=submit]');
    await until(async () => (await all())[0]?.chap === 7, 'saved by hand');
    assert.equal((await all())[0].name, 'Odd One');
    await page.goto('https://odd.example/v/zzkp');
    await openPopup();
    await popup.selectOption('#current select[aria-label=Series]', { label: 'Odd One (at 7)' });
    assert.equal(await popup.locator('#current input[aria-label=Name]').isVisible(), false);
    await popup.click('#current button[type=submit]');
    assert.match(await popup.innerText('#current form'), /Enter a chapter number/);
    await popup.fill('#chapterRead', '8');
    await popup.screenshot({ path: process.env.SHIORI_SHOT ? `${process.env.SHIORI_SHOT}/popup-have.png` : undefined });
    await popup.click('#current button[type=submit]');
    await until(async () => (await all())[0].chap === 8, 'the next chapter');
    await popup.waitForFunction(() => /Saved/.test(document.querySelector('#current')?.innerText));
    assert.equal((await all()).length, 1);
    await page.goto('https://odd.example/');
    await openPopup();
    await popup.fill('#chapterRead', '1'); await popup.click('#current button[type=submit]');
    await popup.waitForFunction(() => /start page or a list/.test(document.querySelector('#current')?.innerText));
    assert.equal((await all()).length, 1);
  });

  await t.test('typed once where the address has the number: the chapters after it count by themselves', async () => {
    await clear();
    await ctx.route('https://quiet.example/**', (r) => html(r, 'Quiet', '<p>pictures</p>'));
    await page.goto('https://quiet.example/r/solo/5');
    await openPopup();
    await popup.fill('#current input[aria-label=Name]', 'Solo'); await popup.fill('#chapterRead', '5');
    await popup.click('#current button[type=submit]');
    assert.equal((await until(async () => (await all())[0], 'pinned')).slug, '/r/solo');
    await page.bringToFront();
    await page.goto('https://quiet.example/r/solo/6');
    await until(async () => (await all())[0].chap === 6, 'chapter 6 counted');
  });

  await t.test('a site that keeps its page after a #: each chapter counts, and the box follows', async () => {
    await clear();
    await ctx.route('https://hash.example/**', (r) => html(r, 'Hash Manga', `<div id="x"></div><script>
      const draw = () => { const n = Number(/^#\\/manga\\/solo\\/(\\d+)$/.exec(location.hash)?.[1]); document.title = n ? 'Solo Chapter ' + n + ' - Hash Manga' : 'Solo - Hash Manga';
        document.getElementById('x').innerHTML = '<a href="#/manga/solo">Solo</a><a id="next" href="#/manga/solo/' + (n + 1) + '">Next</a>'; };
      addEventListener('hashchange', draw); draw();</script>`));
    await page.goto('https://hash.example/#/manga/solo/5');
    await until(async () => (await box())?.go === 'https://hash.example/#/manga/solo/6', 'the box');
    await openPopup();
    await popup.click('#current button[type=submit]');
    await until(async () => (await all())[0]?.chap === 5, 'pinned');
    assert.equal((await all())[0].url, 'https://hash.example/#/manga/solo');
    await page.bringToFront();
    await page.click('#next');
    await until(async () => (await all())[0].chap === 6, 'chapter 6 counted');
    await until(async () => (await box())?.go === 'https://hash.example/#/manga/solo/7', 'the box at chapter 6');
  });
  assert.deepEqual(errors, []);
});
