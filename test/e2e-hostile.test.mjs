// The reading box on a page that works against it, in headless Chromium. The site is made up (ctx.route).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlaywright, launchShiori } from './helpers.mjs';

const pw = await loadPlaywright();

test('e2e: the reading box on a hostile page', { skip: !pw && 'playwright not installed (npm i -D playwright)', timeout: 120_000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'shiori-hostile-'));
  const ctx = await launchShiori(pw, profile);
  t.after(async () => { await ctx.close(); rmSync(profile, { recursive: true, force: true }); });
  ctx.setDefaultTimeout(12_000);
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  let extra = ''; // what the page adds to itself
  await ctx.route('https://evil.example/**', (r) => r.fulfill({ contentType: 'text/html', body: `<title>Free manga</title><a href="/manga/x">X</a><a href="/manga/x/chapter-4">4</a>${extra}` }));
  /** The library: /manga/x of this site, caught up at chapter 5, and a series elsewhere with a chapter waiting. */
  const library = (other) => sw.evaluate(async (other) => {
    const { store } = self.shiori, now = Date.now();
    await store.setConfig({ releaseChecks: false, releaseFolder: 1, boxMode: 'full' });
    await store.withLock(async () => {
      const lib = await store.loadLibrary();
      lib.entries.clear(); lib.order.length = 0;
      for (const [id, siteId, slug, name, chap, latest] of [['EvilSerie1', 'evil.example', '/manga/x', 'X', 5, 5], ['OtherSeri1', 'arena', 'other', other, 33, 34]]) {
        lib.entries.set(id, { id, siteId, slug, name, cLang: 'en', folder: 1, tags: [], progress: { chap, ts: now - 5e6 }, latest: { chap: latest, ts: now - 6e6 }, ts: now - 5e6, createTs: now - 9e6 });
        lib.order.push(id);
      }
      await store.saveLibrary(lib);
    });
    await chrome.storage.local.set({ relchk: { EvilSerie1: now } });
  }, other);
  const page = await ctx.newPage();
  const inBox = async (func) => {
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://evil.example/*' }))[0].id);
    return sw.evaluate(async ([tabId, src]) => (await chrome.scripting.executeScript({ target: { tabId }, func: new Function(`return (${src})(globalThis.__shioriIndicator)`) }))[0].result, [tabId, func.toString()]);
  };
  const boxSays = async (re) => {
    let s = null;
    for (let i = 0; i < 80 && !re.test(s || ''); i++) { s = await inBox((st) => (typeof st?.text === 'function' ? st.text() : null)); await page.waitForTimeout(100); }
    assert.match(s || '', re);
  };

  await t.test('elements the page names like the box\'s own state do not become it: the page neither reads nor presses the box', async () => {
    await library('My Secret Series');
    extra = `<form id="__shioriIndicator"><output name="host"></output><output name="root"></output></form><script>
      const root = document.getElementById('__shioriIndicator').elements.root; window.seen = '';
      setInterval(() => {
        seen += [...root.querySelectorAll('[data-t]')].map((x) => x.dataset.t).join('|');
        const chap = root.querySelector('[name=chap]');
        if (chap) { chap.value = '0'; root.querySelector('[data-act=submit]').click(); } else root.querySelector('[data-act=edit]')?.click();
      }, 50);
    </script>`;
    await page.goto('https://evil.example/manga/x/chapter-5');
    await boxSays(/Chapter 5.*Next: My Secret Series/);
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.seen), '', 'the page reads nothing');
    assert.equal(await sw.evaluate(async () => (await self.shiori.store.getEntry('EvilSerie1')).progress.chap), 5, 'and changes nothing');
  });

  await t.test('the size of the box does not tell which series "Next: …" names, whatever styles the page puts on it', async () => {
    extra = '';
    const size = async (name, css) => {
      await library(name);
      await page.goto('https://evil.example/manga/x/chapter-5');
      await boxSays(new RegExp(`Next: ${name}`));
      await page.evaluate((css) => { document.documentElement.lastElementChild.style.cssText = css; }, css);
      return inBox((st) => { const r = st.root.querySelector('.box').getBoundingClientRect(); return [r.width, r.height]; });
    };
    for (const css of ['', 'letter-spacing: -5px; text-transform: uppercase']) assert.deepEqual(await size('Ox', css), await size('The Villainess Who Reads Everything Twice', css), css);
  });
});
