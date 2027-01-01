// Reading on sites Shiori doesn't know, in headless Chromium: followed where the page says its chapter, else saved by hand in
// the popup. A browser of its own, beside e2e.test.mjs. Every site here is made up (ctx.route).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlaywright, launchShiori } from './helpers.mjs';

const pw = await loadPlaywright();

test('e2e: sites Shiori does not know', { skip: !pw && 'playwright not installed (npm i -D playwright)', timeout: 240_000 }, async (t) => {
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

  await t.test('mangadot.net, atsu.moe, chikari.moe as they are (2027-01): the box on both pages, pin, and the next chapter counts', async () => {
    // drawn by script after loading, as they are
    const late = (r, title, body) => html(r, '', `<div id="x"></div><script>setTimeout(() => { document.title = ${JSON.stringify(title)}; document.getElementById('x').innerHTML = ${JSON.stringify(body)}; }, 700)</script>`);
    const path = (r) => new URL(r.request().url()).pathname;
    await ctx.route('https://mangadot.net/**', (r) => {
      const n = Number(/^\/chapter\/36382(\d)$/.exec(path(r))?.[1]) - 1;
      return n ? late(r, `No Mercy — Chapter ${n} | MangaDot`, `<h1>No Mercy — Chapter ${n}</h1><a href="/manga/26226">Ch. ${n}</a><a href="/chapter/36382${n + 2}?source=user"><svg></svg></a><button>Next chapter<br>Ch. ${n + 1}</button>`)
        : late(r, 'No Mercy Manhwa – Read Online | MangaDot', '<h1>No Mercy</h1><a href="/chapter/363822?source=user">Start Reading</a><a href="/chapter/363823?source=user"></a><a href="/group/magusmanga">MagusManga</a>');
    });
    const ids = ['zXH8dd', 'HSrXAc', 'qj63Hi'];
    await ctx.route('https://atsu.moe/**', (r) => {
      const n = ids.indexOf(path(r).split('/')[3]);
      return n >= 0 ? late(r, '', `<a href="/manga/4UIh"><div>Manhwa Info</div><div>Got a Gallery in the Wild</div></a><button>Chapter ${n} / 20</button><button>Previous Chapter<br>Chapter ${n - 1}</button><button>Next Chapter<br>Chapter ${n + 1}</button><button>Chapters</button>`)
        : late(r, 'Got a Gallery in the Wild (Manhwa)', `<h1>Got a Gallery in the Wild</h1>${ids.map((id, i) => `<a href="/read/4UIh/${id}"><div>Chapter ${i}</div><div>Vortex</div><div>9 minutes ago</div></a>`).join('')}`);
    });
    await ctx.route('https://chikari.moe/**', (r) => {
      const n = Number(path(r).split('/')[3]), S = '/series/the-infinite-mage';
      return n ? late(r, `Chapter ${n} · The Infinite Mage · chikari.moe`, `<a href="${S}">The Infinite Mage</a><button>Next</button>`) : late(r, 'The Infinite Mage · chikari.moe', `<h1>The Infinite Mage</h1><a href="${S}/200">200</a><a href="${S}/201">201</a>`);
    });
    for (const [series, first, second, slug, name, n] of [
      ['https://mangadot.net/manga/26226', 'https://mangadot.net/chapter/363822?source=user', 'https://mangadot.net/chapter/363823?source=user', '/manga/26226', 'No Mercy', 1],
      ['https://atsu.moe/manga/4UIh', 'https://atsu.moe/read/4UIh/HSrXAc#rs=p:0', 'https://atsu.moe/read/4UIh/qj63Hi#rs=p:0', '/manga/4UIh', 'Got a Gallery in the Wild', 1],
      ['https://chikari.moe/series/the-infinite-mage', 'https://chikari.moe/series/the-infinite-mage/200', 'https://chikari.moe/series/the-infinite-mage/201', '/series/the-infinite-mage', 'The Infinite Mage', 200],
    ]) {
      await clear();
      await page.bringToFront();
      await page.goto(series); await until(box, `${series}: the box`);
      await page.goto(first); await until(box, `${first}: the box`);
      await openPopup();
      assert.equal(await popup.inputValue('#chapterRead'), String(n), first);
      await popup.click('#current button[type=submit]');
      const e = await until(async () => (await all())[0], 'pinned');
      assert.deepEqual([e.slug, e.chap, e.name], [slug, n, name]);
      await page.bringToFront();
      await page.goto(second);
      await until(async () => (await all())[0].chap === n + 1, `${second} counted`);
      await page.goto(series); await until(box, `${series}: the box of a pinned series`);
      assert.equal((await all()).length, 1);
    }
  });

  await t.test('a double click on the box presses one button: Undo is not saved again by Save, which takes its place', async () => {
    await clear();
    await sw.evaluate(() => self.shiori.store.setConfig({ boxMode: 'full' }));
    await ctx.route('https://twice.example/**', (r) => html(r, `Solo Chapter ${/\d+/.exec(r.request().url())} manga`, '<a href="/manga/solo">Solo</a>'));
    await sw.evaluate(async () => { const { store } = self.shiori; await store.withLock(async () => { const lib = await store.loadLibrary(); lib.entries.set('TwiceSolo1', { id: 'TwiceSolo1', siteId: 'twice.example', slug: '/manga/solo', url: 'https://twice.example/manga/solo', name: 'Solo', folder: 1, tags: [], progress: { chap: 7, ts: 5 }, ts: 5, createTs: 5 }); lib.order.push('TwiceSolo1'); await store.saveLibrary(lib); }); });
    await page.bringToFront();
    await page.goto('https://twice.example/manga/solo/chapter-8');
    await until(async () => (await all())[0].chap === 8, 'chapter 8 counted');
    const undo = async () => sw.evaluate(async (tabId) => (await chrome.scripting.executeScript({ target: { tabId }, func: () => { const r = globalThis.__shioriIndicator?.root.querySelector('[data-act=undo]')?.getBoundingClientRect(); return r ? [r.x + r.width / 2, r.y + r.height / 2] : null; } }))[0].result, await tabOf());
    const at = await until(undo, 'Undo');
    await new Promise((r) => setTimeout(r, 1000)); // (drawn and still)
    const [x, y] = await undo() ?? at;
    await page.mouse.click(x, y);
    await until(async () => (await all())[0].chap === 7, 'undone');
    await page.mouse.down({ clickCount: 2 }); await page.mouse.up({ clickCount: 2 });
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal((await all())[0].chap, 7);
  });
  assert.deepEqual(errors, []);
});
