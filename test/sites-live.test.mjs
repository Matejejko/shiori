// Regressions from the 0.4.0 live site audit (saved live responses, 2026-12-03): locked chapters, wrapped APIs, private cover addresses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchChapters, applyChapters } from '../src/lib/releases.js';
import { coverFromResponse } from '../src/lib/adapters.js';

const read = (f) => readFileSync(new URL(`./fixtures/sites/${f}`, import.meta.url), 'utf8');
const serve = (routes) => async (req) => { const f = routes[req.url.replace(/^https:\/\//, '')]; if (!f) throw new Error('unexpected ' + req.url); return read(f); };
const max = (r) => Math.max(...r.chapters.map((c) => c.chap));

test('paid / coin-locked chapters are not counted as out (like asura is_premium)', async () => {
  const th = await fetchChapters({ siteId: 'thunder', slug: 'i-kidnapped-the-youngest-daughter-of-the-sichuan-tang-clan' },
    serve({ 'en-thunderscans.com/comics/i-kidnapped-the-youngest-daughter-of-the-sichuan-tang-clan/': 'thunder-series-locked-29-30.html' }));
  assert.equal(max(th), 28); // 29 and 30 cost coins; 30 is still linked by the "New Chapter" button
  const vx = await fetchChapters({ siteId: 'vortex', slug: 'spend-more-earn-more' }, serve({
    'api.vortexscans.org/api/post?postSlug=spend-more-earn-more': 'vortex-post-api-lastchapter-locked.json',
    'api.vortexscans.org/api/chapters?postId=580&skip=0&take=999&order=desc': 'vortex-chapters-api-locked-30.json',
  }));
  assert.equal(max(vx), 29);
  const ez = await fetchChapters({ siteId: 'ezmanga', slug: 'the-trash-villainess-has-returned' },
    serve({ 'vapi.ezmanga.org/api/v1/series/the-trash-villainess-has-returned/chapters?page=1&perPage=100&sort=desc': 'ezmanga-chapters-api-paid-34.json' }));
  assert.equal(max(ez), 33);
  // reading up to the free ones: nothing new, no "next" pointing at a locked page
  const e = { siteId: 'vortex', slug: 'spend-more-earn-more', latest: { chap: 29, ts: 1 }, progress: { chap: 29, ts: 1 }, folder: 1, ts: 1, id: 'AAAAAAAAAA' };
  assert.equal(applyChapters(e, vx.chapters, 10, { complete: vx.complete }), null);
});

test('asura cover: the series API is sometimes wrapped in {data}', () => {
  const e = { siteId: 'asura', slug: 'only-i-have-an-ex-grade-summon-b60d532c' };
  assert.match(coverFromResponse(e, read('asura-series-api-data-wrapper.json'), 'https://api.asurascans.com/'), /covers\/only-i-have-an-ex-grade-summon\./);
});

test('valir: coin-locked chapters are not out; series over 100 chapters ask for the newest first', async () => {
  const lock = await fetchChapters({ siteId: 'valir', slug: 'loner-loser-necromancer' },
    serve({ 'valirscans.org/series/comic/loner-loser-necromancer?sort=desc': 'valir-series-locked-45-slice.txt' }));
  assert.equal(max(lock), 44); // 45 is locked
  const paged = await fetchChapters({ siteId: 'valir', slug: 'the-remarried-empress' },
    serve({ 'valirscans.org/series/comic/the-remarried-empress?sort=desc': 'valir-series-paged-desc-slice.txt' }));
  assert.equal(max(paged), 252); // newest page first (253 is locked); page 1 ascending stopped at 100
});

test('mangaread: a chapter title starting with digits is not a decimal ("chapter-92-100-seconds" is 92)', async () => {
  const { matchUrl } = await import('../src/lib/adapters.js');
  assert.equal(matchUrl('https://www.mangaread.org/manga/vinland-saga/chapter-92-100-seconds/').chap, 92);
  assert.equal(matchUrl('https://www.mangaread.org/manga/vinland-saga/chapter-92-5/').chap, 92.5);
  assert.equal(matchUrl('https://www.mangaread.org/manga/vinland-saga/chapter-92/').chap, 92);
});

test('cover fetches refuse more local addresses: trailing dots, one-label names, 100.64/10, redirects to them', async () => {
  const { fetchImage } = await import('../src/lib/cover.js');
  const asked = [];
  const ok = async (u) => { asked.push(u); return new Response('x', { status: 200 }); };
  for (const u of ['http://localhost./a', 'http://router.local./a', 'http://intranet/a', 'http://100.64.1.2/a', 'http://100.127.255.1/a', 'http://0.1.2.3/a']) {
    await assert.rejects(fetchImage(u, { fetchImpl: ok }), /local or private/, u);
  }
  assert.deepEqual(asked, []);
  const redirected = async () => { const r = new Response('x', { status: 200 }); Object.defineProperty(r, 'url', { value: 'http://192.168.1.1/x.png' }); return r; };
  await assert.rejects(fetchImage('https://cdn.example/a.webp', { fetchImpl: redirected }), /redirected to a local or private/);
  // real CDNs still pass
  assert.ok(await fetchImage('https://storage.vortexscans.org/upload/a.png', { fetchImpl: ok }));
  assert.ok(await fetchImage('https://100.63.0.1/a.png', { fetchImpl: ok })); // just outside 100.64/10
});
