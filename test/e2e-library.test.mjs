// The library page in headless Chromium: the series window's links, search, selecting many, duplicates, moving a
// whole site. A browser of its own, beside e2e.test.mjs. Every site here is made up (ctx.route).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlaywright, launchShiori } from './helpers.mjs';

const pw = await loadPlaywright();

test('e2e: the library page', { skip: !pw && 'playwright not installed (npm i -D playwright)', timeout: 300_000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'shiori-lib-'));
  const ctx = await launchShiori(pw, profile);
  t.after(async () => { await ctx.close(); rmSync(profile, { recursive: true, force: true }); });
  const consoleErrors = [];
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const base = `chrome-extension://${new URL(sw.url()).host}`;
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

  await t.test('no console errors on the library page', () => {
    assert.deepEqual(consoleErrors, []);
  });
});
