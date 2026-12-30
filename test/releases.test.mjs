import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChapters, dueEntries, fetchChapters } from '../src/lib/releases.js';
import { emptyLibrary, addEntry, isUnread, setProgress } from '../src/lib/library.js';
import { trackVisit, genericChapter, freshNext } from '../src/lib/tracker.js';

const E = () => ({ siteId: 'arena', slug: 'a-portrait-of-pride', name: 'A Portrait of Pride', latest: { chap: 10, ts: 100, cycle: 2 }, progress: { chap: 8, ts: 90 }, cLang: 'en', folder: 1, tags: [], ts: 100, createTs: 1, id: 'AAAAAAAAAA' });

test('applyChapters: new chapter bumps latest, sets next = first unread, keeps unknown latest fields', () => {
  const out = applyChapters(E(), [{ chap: 9 }, { chap: 10 }, { chap: 11, slug: 'x-11', id: 77 }, { chap: 8.5 }], 500);
  assert.deepEqual(out.latest, { chap: 11, ts: 500, cycle: 2 });
  assert.deepEqual(out.next, { chap: 8.5, ts: 500 });
  assert.equal(out.ts, 500);
  assert.deepEqual(Object.keys(out), ['siteId', 'slug', 'name', 'next', 'latest', 'progress', 'cLang', 'folder', 'tags', 'ts', 'createTs', 'id']);
  assert.ok(isUnread(out));
});

test('applyChapters: nothing new -> null (no ts bump, nothing to sync)', () => {
  const e = { ...E(), next: { chap: 9, ts: 50 } };
  assert.equal(applyChapters(e, [{ chap: 9 }, { chap: 10 }], 500), null);
  assert.equal(applyChapters(e, [], 500), null);
  assert.equal(applyChapters(e, [{ chap: NaN }], 500), null);
});

test('applyChapters never lowers latest (a site that hides old chapters)', () => {
  const out = applyChapters(E(), [{ chap: 3 }, { chap: 4 }], 500);
  assert.equal(out, null);
});

test('dueEntries: only release folder, only known sites, only stale', () => {
  const lib = emptyLibrary();
  addEntry(lib, E());
  addEntry(lib, { ...E(), id: 'BBBBBBBBBB', folder: 2 });
  addEntry(lib, { ...E(), id: 'CCCCCCCCCC', siteId: 'www.webtoon.xyz' });
  addEntry(lib, { ...E(), id: 'DDDDDDDDDD' });
  const now = 10 * 3600e3;
  const due = dueEntries(lib, { folder: 1, checked: { DDDDDDDDDD: now - 3600e3 }, now });
  assert.deepEqual(due.map((e) => e.id), ['AAAAAAAAAA']);
});

test('dueEntries: a check noted while the clock ran ahead does not hold the next one back until then', () => {
  const lib = emptyLibrary();
  addEntry(lib, E());
  const now = 10 * 3600e3, checked = { AAAAAAAAAA: now + 30 * 86400e3 };
  assert.equal(dueEntries(lib, { checked, now }).length, 1);
  assert.equal(dueEntries(lib, { checked, now, interval: 0 }).length, 1, 'Check releases');
  assert.equal(dueEntries(lib, { checked: { AAAAAAAAAA: now }, now, interval: 0 }).length, 1);
});

test('applyChapters: a next chapter whose address the site changed gets the new one; one that still opens there stays', async () => {
  // Thunderscans rotates the number in its addresses: one with an old number is a 404
  const e = { ...E(), siteId: 'thunder', slug: 'x', next: { chap: 9, slug: '0086250808-x-chapter-9', ts: 95 } };
  const list = [{ chap: 9, slug: '0099887766-x-chapter-9' }, { chap: 10, slug: '0099887766-x-chapter-10' }];
  const out = applyChapters(e, list, 500);
  assert.deepEqual(out.next, { chap: 9, slug: '0099887766-x-chapter-9', ts: 500 });
  assert.equal(applyChapters(out, list, 900), null, 'the same list again: nothing to sync');
  // a list of only some chapters can show another upload while the stored one still opens
  assert.equal(applyChapters(e, list, 500, { complete: false }), null);
  // several groups' uploads of one chapter, in any order: the stored one is still there
  const md = { ...E(), siteId: 'mangadex', slug: 'b0b0b0b0-1111-4222-8333-444455556666', next: { chap: 9, slug: 'mine', id: 'mine', ts: 95 } };
  for (const ids of [['mine', 'other'], ['other', 'mine']]) {
    const feed = { total: 3, data: [...ids, 'ten'].map((id) => ({ id, attributes: { chapter: id === 'ten' ? '10' : '9' } })) };
    const r = await fetchChapters(md, async () => JSON.stringify(feed));
    assert.equal(applyChapters(md, r.chapters, 500, { complete: r.complete }), null, ids.join());
    const ro = { ...E(), siteId: 'rolia', slug: 'x', rawId: '7', next: { chap: 9, slug: 'ch9-mine', id: 'mine', ts: 95 } };
    const l = await fetchChapters(ro, async () => JSON.stringify({ chapters: ['ch10-ten', ...ids.map((id) => `ch9-${id}`)].map((s) => ({ chapter: /\d+/.exec(s)[0], url: `https://roliascan.com/read/x/${s}/`, id: s.split('-')[1] })) }));
    assert.deepEqual(l.chapters.map((c) => c.chap), [10, 9]);
    assert.equal(applyChapters(ro, l.chapters, 500, { complete: l.complete }), null, `rolia ${ids.join()}`);
  }
});

test('applyChapters: set back across a missing number (65 -> 63), the next check offers 65 again', () => {
  const lib = emptyLibrary(), id = 'AAAAAAAAAA', list = [{ chap: 63 }, { chap: 65, slug: 'a-portrait-of-pride-chapter-65' }];
  addEntry(lib, applyChapters({ ...E(), progress: { chap: 63, ts: 90 } }, list, 200));
  setProgress(lib, id, 65, { manual: true, now: 300 });
  setProgress(lib, id, 63, { manual: true, now: 400 });
  assert.equal(freshNext(lib.entries.get(id)), false);
  const out = applyChapters(lib.entries.get(id), list, 500);
  assert.equal(freshNext(out), true);
  assert.equal(applyChapters(out, list, 900), null);
  // progress dated ahead (a clock that was wrong): no change on every check until then
  assert.equal(applyChapters({ ...lib.entries.get(id), progress: { chap: 63, ts: 1e6 } }, list, 500), null);
});

test('tracking: forward only, latest follows when reading past it', () => {
  const lib = emptyLibrary();
  addEntry(lib, E());
  assert.equal(trackVisit(lib, 'https://arenascan.com/a-portrait-of-pride-chapter-12/', 1000), 'AAAAAAAAAA');
  const e = lib.entries.get('AAAAAAAAAA');
  assert.equal(e.progress.chap, 12);
  assert.equal(e.latest.chap, 12);
  assert.equal(e.latest.cycle, 2);
  assert.ok(e.ts >= e.progress.ts && e.ts >= e.latest.ts);
  assert.equal(trackVisit(lib, 'https://arenascan.com/a-portrait-of-pride-chapter-5/', 2000), null);
  assert.equal(trackVisit(lib, 'https://arenascan.com/manga/a-portrait-of-pride/', 3000), null);
  assert.equal(trackVisit(lib, 'https://arenascan.com/other-series-chapter-50/', 3000), null);
  assert.equal(lib.entries.get('AAAAAAAAAA').progress.chap, 12);
});

test('tracking: generic site entries match by stored url or slug', () => {
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'www.webtoon.xyz', slug: 'tower-of-god', url: 'https://www.webtoon.xyz/read/tower-of-god/', name: 'ToG', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'GGGGGGGGGG' });
  addEntry(lib, { siteId: 'my.mangapin.com', slug: 'some-thing', name: 'X', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'HHHHHHHHHH' });
  assert.equal(trackVisit(lib, 'https://www.webtoon.xyz/read/tower-of-god/chapter-600/', 10), 'GGGGGGGGGG');
  assert.equal(lib.entries.get('GGGGGGGGGG').progress.chap, 600);
  assert.equal(trackVisit(lib, 'https://my.mangapin.com/some-thing/chapter-10-5', 10), 'HHHHHHHHHH');
  assert.equal(lib.entries.get('HHHHHHHHHH').progress.chap, 10.5);
  assert.equal(trackVisit(lib, 'https://www.webtoon.xyz/read/other/chapter-3/', 11), null);
});

test('genericChapter parses common chapter path forms', () => {
  assert.equal(genericChapter('/manga/x/chapter-10/'), 10);
  assert.equal(genericChapter('/x-chapter-10-5/'), 10.5);
  assert.equal(genericChapter('/read/x/ch-7'), 7);
  assert.equal(genericChapter('/series/x/episode_12'), 12);
  assert.equal(genericChapter('/series/x/'), null);
});

test('a newer latest chapter does not keep the old chapter\'s link fields', async () => {
  const { applyChapters } = await import('../src/lib/releases.js');
  const e = { siteId: 'arena', slug: 's', name: 'n', latest: { chap: 10, slug: 'c-10', id: '99', cycle: 2, ts: 1 }, progress: { chap: 9, ts: 1 }, folder: 1, ts: 1, id: 'AAAAAAAAAA' };
  const out = applyChapters(e, [{ chap: 12, slug: 'c-12' }, { chap: 11, slug: 'c-11' }], 1000);
  assert.deepEqual(out.latest, { cycle: 2, chap: 12, ts: 1000 });
});

test('applyChapters: a next chapter found while the clock ran ahead does not come back at a sync over the one found later', async () => {
  const { mergeEntry } = await import('../src/lib/merge.js');
  const { withField } = await import('../src/lib/mangapin.js');
  const read = (e, chap, ts) => withField(withField(e, 'progress', { chap, ts }), 'ts', Math.max(ts, e.ts));
  const start = { id: 'AAAAAAAAA1', siteId: 'arena', slug: 'x', name: 'X', folder: 1, tags: [], progress: { chap: 5, ts: 10 }, ts: 10, createTs: 10 };
  const ahead = applyChapters(start, [{ chap: 6 }], 9e6);
  const later = applyChapters(read(ahead, 6, 1000), [{ chap: 6 }, { chap: 7 }], 2000);
  assert.equal(later.next.chap, 7);
  assert.ok(later.ts >= later.next.ts);
  assert.equal(mergeEntry(ahead, { r: 10 }, later, { r: 10 }).entry.next.chap, 7);
});

test('applyChapters: a chapter address that is no text (a site\'s JSON may say anything) is left out: nested deep, it stopped every sync', () => {
  let slug = 'x';
  for (let i = 0; i < 5000; i++) slug = [slug];
  const out = applyChapters(E(), [{ chap: 11, slug }], 500);
  assert.deepEqual([out.latest.chap, out.next], [11, { chap: 11, ts: 500 }]);
});
