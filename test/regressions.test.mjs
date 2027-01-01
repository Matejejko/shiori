// Regression tests for the bugs found in the fresh-eyes review (each one reproduced first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as adapters from '../src/lib/adapters.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES, exportFixtures, storeContent, mangapinContent } from './helpers.mjs';
import { Store, MemoryArea } from '../src/lib/store.js';
import { WebDav } from '../src/lib/webdav.js';
import { syncOnce, listBackups, readBackup, fromDoc, toDoc } from '../src/lib/sync.js';
import { planImport, setProgress, deleteEntry, emptyLibrary, addEntry, formPatch, folderDates, editEntry, isUnread, sameTitles, maybeSame, keepOne, trashEntry, restoreEntry } from '../src/lib/library.js';
import { locate, seriesOf, trackVisit, pageInfo, nextUp } from '../src/lib/tracker.js';
import { isBlockedPage } from '../src/lib/releases.js';
import { matchUrl } from '../src/lib/adapters.js';
import { tagSearch } from '../src/lib/labels.js';
import { fakeDav } from './fakedav.mjs';

const fixture = exportFixtures()[0].text;
const server = () => { const s = fakeDav(); return () => new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch }); };
async function importInto(store, text, mode, now) {
  const plan = planImport(await store.loadLibrary(), new Set(await store.coverKeys()), text, mode, now);
  await store.putCovers(plan.covers);
  await store.saveLibrary(plan.lib);
  return plan.summary;
}

test('a second device replace-importing an old export does not revert reading done elsewhere', async () => {
  const dav = server();
  const desktop = new Store(new MemoryArea()), laptop = new Store(new MemoryArea());
  await importInto(desktop, fixture, 'replace', Date.now() - 7 * 86400e3);
  await syncOnce({ store: desktop, dav: dav() });
  // a week of reading on the desktop
  const lib = await desktop.loadLibrary();
  const read = new Map();
  for (const id of lib.order.slice(0, 30)) {
    const c = (lib.entries.get(id).progress?.chap ?? 0) + 5;
    setProgress(lib, id, c); read.set(id, c);
  }
  await desktop.saveLibrary(lib);
  await syncOnce({ store: desktop, dav: dav() });
  // new laptop: "Replace" with the same old export, then sync (the background syncs first;
  // here the laptop has no settings yet, which is the worst case)
  await importInto(laptop, fixture, 'replace');
  await syncOnce({ store: laptop, dav: dav() });
  await syncOnce({ store: desktop, dav: dav() });
  for (const store of [desktop, laptop]) {
    const l = await store.loadLibrary();
    for (const [id, c] of read) assert.equal(l.entries.get(id).progress.chap, c, id);
  }
});

test('replace after pulling the server deletes series that only another device had', async () => {
  const dav = server();
  const a = new Store(new MemoryArea()), b = new Store(new MemoryArea());
  await importInto(a, fixture, 'replace');
  const extra = { siteId: 'arena', slug: 'only-on-a', name: 'Only on A', cLang: 'en', folder: 1, tags: [], ts: Date.now(), createTs: Date.now(), id: 'OnlyOnA123' };
  const la = await a.loadLibrary(); addEntry(la, extra); await a.saveLibrary(la);
  await syncOnce({ store: a, dav: dav() });
  await syncOnce({ store: b, dav: dav() }); // background does this before a replace
  const s = await importInto(b, fixture, 'replace');
  assert.deepEqual(s.removed.map((x) => x.id), ['OnlyOnA123']);
  await syncOnce({ store: b, dav: dav() });
  await syncOnce({ store: a, dav: dav() });
  assert.equal((await a.loadLibrary()).entries.has('OnlyOnA123'), false);
});

test('replace with a reordered export (and fewer covers) survives sync byte-identically', async () => {
  const dav = server();
  const a = new Store(new MemoryArea()), b = new Store(new MemoryArea());
  const t0 = Date.now(); // (an import caps the file's times at its own: they are the past here)
  await importInto(a, fixture, 'replace', t0);
  await syncOnce({ store: a, dav: dav() });
  // newer export: reversed order, one orphan cover added
  const d = JSON.parse(fixture);
  d.entries.reverse();
  const imgs = {};
  for (const e of d.entries) if (e.img in d.imgs && !(e.img in imgs)) imgs[e.img] = d.imgs[e.img];
  const orphan = Object.keys(d.imgs)[0];
  d.imgs = imgs;
  const text = JSON.stringify(d);
  await importInto(a, text, 'replace', t0 + 1000);
  assert.equal(await storeContent(a), mangapinContent(text));
  await syncOnce({ store: a, dav: dav() });
  await syncOnce({ store: b, dav: dav() });
  assert.equal(await storeContent(a), mangapinContent(text));
  assert.equal(await storeContent(b), mangapinContent(text));
  assert.ok(orphan); // (the first cover is still referenced; nothing resurrects)
});

test('merge-import does not resurrect a series deleted here, even with a newer MangaPin ts', async () => {
  const s = new Store(new MemoryArea());
  await importInto(s, fixture, 'replace');
  const lib = await s.loadLibrary();
  const id = lib.order[0];
  deleteEntry(lib, id);
  await s.saveLibrary(lib);
  const d = JSON.parse(fixture);
  d.entries[0].ts = Date.now() + 60e3; // MangaPin bumped it with a release check
  const sum = await importInto(s, JSON.stringify(d), 'merge');
  assert.deepEqual(sum.skippedDeleted.map((x) => x.id), [id]);
  assert.equal((await s.loadLibrary()).entries.has(id), false);
});

test('concurrent cover writes never lose a key from the index', async () => {
  class SlowArea extends MemoryArea {
    async get(k) { await new Promise((r) => setTimeout(r, Math.random() * 3)); return super.get(k); }
    async set(o) { await new Promise((r) => setTimeout(r, Math.random() * 3)); return super.set(o); }
  }
  const s = new Store(new SlowArea());
  await Promise.all(Array.from({ length: 40 }, (_, i) => s.putCovers([[`local:1:${String(i).padStart(32, '0')}.webp`, 'QQ==']])));
  assert.equal((await s.coverKeys()).length, 40);
});

test('editor: an untouched Save is a no-op; tag order is the entry\'s own', () => {
  const e = { name: 'Name ', tags: ['Murim', 'Action'], folder: 1 };
  const shown = { name: 'Name', tags: ['Action', 'Murim'], folder: 1 };
  assert.deepEqual(formPatch(e, shown, { ...shown }), {});
  assert.deepEqual(formPatch(e, shown, { ...shown, tags: ['Action', 'Murim', 'Isekai'] }), { tags: ['Murim', 'Action', 'Isekai'] });
  assert.deepEqual(formPatch(e, shown, { ...shown, tags: ['Murim'] }), { tags: ['Murim'] });
  assert.deepEqual(formPatch(e, shown, { ...shown, folder: 2 }), { folder: 2 });
});

test('editor: a cleared Score, Type or date is saved (a message drops a key whose value is undefined)', () => {
  const e = { name: 'N', tags: [], folder: 1, type: 2, score: 8, startTs: 1, endTs: 2 };
  const shown = { ...e };
  const sent = JSON.parse(JSON.stringify(formPatch(e, shown, { ...shown, type: undefined, score: undefined, startTs: undefined, endTs: undefined })));
  assert.deepEqual(sent, { type: null, score: null, startTs: null, endTs: null }); // the edit handler deletes a null field
});

test('the same title twice: found in any spelling, not across kinds or scripts; keeping one takes the furthest chapter and trashes only what you saw', () => {
  const lib = emptyLibrary(), mk = (id, name, chap, extra = {}) => addEntry(lib, { siteId: 'arena', slug: id.toLowerCase(), name, folder: 1, tags: ['T' + id], cLang: 'en', ts: 1, createTs: 1, id, ...(chap === null ? {} : { progress: { chap, ts: 1 } }), ...extra });
  mk('KeepOne001', 'Café: Solo-Leveling', 5, { score: 7, folder: 2 });
  mk('KeepOne002', 'cafe solo leveling', 12.5, { siteId: 'vortex' });
  mk('KeepOne003', 'CAFÉ SOLO LEVELING!', null, { siteId: 'asura', type: 1 }); // type 1 is a comic, as no type is
  mk('KeepOne004', 'Cafe Solo Leveling', 90, { type: 2 }); // the novel
  mk('KeepOne005', 'バス', 1); mk('KeepOne006', 'ハス', 1); mk('KeepOne007', '!!', 1); mk('KeepOne008', '…', 1);
  assert.deepEqual(sameTitles(lib.entries.values()).map((g) => g.map((e) => e.id)), [['KeepOne001', 'KeepOne002', 'KeepOne003']]);
  const saw = (...ids) => Object.fromEntries(ids.map((id) => [id, lib.entries.get(id)?.name ?? 'Gone']));
  for (const seen of [{ ...saw('KeepOne001'), KeepOne002: 'Another' }, saw('KeepOne001', 'KeepOne009'), { ...saw('KeepOne002'), KeepOne001: 'Another' }]) assert.throws(() => keepOne(lib, 'KeepOne001', seen), /have changed in your library/); // renamed or deleted since the list was drawn
  assert.equal(lib.entries.size, 8);
  assert.equal(keepOne(lib, 'KeepOne001', saw('KeepOne001', 'KeepOne002')), 1);
  const e = lib.entries.get('KeepOne001');
  assert.deepEqual([e.progress.chap, e.progress.slug, e.score, e.folder, e.tags], [12.5, undefined, 7, 2, ['TKeepOne001']]);
  assert.deepEqual([Object.keys(lib.trash), lib.entries.has('KeepOne003'), lib.entries.has('KeepOne004')], [['KeepOne002'], true, true]);
  keepOne(lib, 'KeepOne001', saw('KeepOne001', 'KeepOne003')); // not started: nothing to take over, and no step back
  assert.equal(lib.entries.get('KeepOne001').progress.chap, 12.5);
});

test('maybe the same series: a title one word or two letters off, or nearly the same cover; not another number, kind or a picture many share', () => {
  const e = (id, name, extra = {}) => ({ id, name, ...extra }), pairs = (list, looks) => maybeSame(list, looks).map(({ pair, title, cover }) => [pair.map((x) => x.id).join(), title, cover]);
  const alike = (a, b, extra) => pairs([e('a', a), e('b', b, extra)]).length === 1;
  for (const [a, b] of [['You\u2019re the Last Lamp I Can Carry', "You're the Last Lamp I Carry"], ['The Beginning After the End', 'Beginning After the End'], ['The Blind Regressor', 'The Blind Regresser'], ['Musket Girls Go', 'Muskett Girls Go!!']]) assert.ok(alike(a, b) && alike(b, a), `${a} / ${b}`);
  for (const [a, b] of [['Solo Leveling', 'Solo Leveling: Ragnarok'], ['Overgeared Part 1', 'Overgeared Part 2'], ['Tower of God', 'Tower of God Season 2'], ['Return of the Mount Hua Sect', 'Return of the Blossoming Blade'], ['Bleach', 'Bleach!'], ['Naruto', 'Boruto'], ['', '!!']]) assert.ok(!alike(a, b) && !alike(b, a), `${a} / ${b}`);
  assert.ok(alike('Silver Kettle Two', 'Silver Kettle Too', { type: 1 }) && !alike('Silver Kettle Two', 'Silver Kettle Too', { type: 2 })); // no type is a comic; the novel is another
  // covers: 60 of 256 bits may differ
  const look = (...bits) => { const l = new Uint32Array(8); for (const b of bits) l[b >> 5] |= 1 << (b & 31); return l; }, first = (n) => look(...Array.from({ length: n }, (_, i) => i));
  const two = [e('a', 'Kimi ni Todoke', { img: 'A' }), e('b', 'From Me to You', { img: 'B' })];
  assert.deepEqual(pairs(two, new Map([['A', look()], ['B', first(60)]])), [['a,b', false, true]]);
  assert.deepEqual([pairs(two, new Map([['A', look()], ['B', first(61)]])), pairs(two, new Map([['A', look()], ['B', null]])), pairs(two)], [[], [], []]);
  // a site's logo as the cover of all its series says nothing; a title still does
  const logo = ['Alpha', 'Beta', 'Gamma', 'Delta Force Nine', 'Delta Force Ninex'].map((n) => e(n, n, { img: n }));
  assert.deepEqual(pairs(logo, new Map(logo.map((x) => [x.img, look(1, 2)]))), [['Delta Force Nine,Delta Force Ninex', true, false]]);
  const many = Array.from({ length: 3000 }, (_, i) => e(`m${i}`, `N${i}`, { img: 'logo' })), before = process.memoryUsage().heapUsed;
  assert.deepEqual(pairs(many, new Map([['logo', look()]])), []);
  assert.ok(process.memoryUsage().heapUsed - before < 100e6, 'no 4.5 million pairs kept');
});

test('unread from a number of chapters on: 1 counts any part of one, more counts whole chapters, decimals and all', () => {
  const e = (read, latest) => ({ progress: { chap: read }, latest: { chap: latest } });
  assert.deepEqual([isUnread(e(10, 10.5)), isUnread(e(10, 10)), isUnread(e(11, 10)), isUnread({ latest: { chap: 3 } })], [true, false, false, false]);
  assert.deepEqual([isUnread(e(5, 9), 5), isUnread(e(5, 10), 5), isUnread(e(10, 10.5), 2)], [false, true, false]);
  assert.equal(isUnread(e(1.6, 4.6), 3), true); // 4.6 - 1.6 = 2.9999999999999996
  const lib = emptyLibrary(), mk = (id, read, latest, ts) => addEntry(lib, { siteId: 'arena', slug: id.toLowerCase(), name: id, folder: 1, tags: [], cLang: 'en', ts: 1, createTs: 1, id, progress: { chap: read, ts: 1 }, latest: { chap: latest, ts } });
  mk('FewWaiting', 5, 7, 900); mk('ManyWaitin', 5, 30, 100);
  assert.deepEqual([nextUp(lib, 1, null).name, nextUp(lib, 1, null, 10).name, nextUp(lib, 1, 'ManyWaitin', 10)], ['FewWaiting', 'ManyWaitin', null]);
});

test('search in tags: a tag, or a word in it, starts with what you typed, in any spelling', () => {
  const finds = (typed, tag) => tagSearch(typed)(tag);
  for (const q of ['slice', 'Life', 'slice of l', 'of life', 'sliceof']) assert.equal(finds(q, 'Slice of Life'), true, q);
  for (const q of ['lice', 'ife', 'slice life', '', ' ', '-']) assert.equal(finds(q, 'Slice of Life'), false, q);
  assert.equal(finds('art', 'Martial Arts'), true); // "Arts"
  assert.equal(finds('art', 'Party'), false);
  for (const q of ['sci-fi', 'scifi', 'fiction']) assert.equal(finds(q, 'Science Fiction'), true, q);
  assert.equal(finds('ecole', 'Vie d’École'), true); // accents, and one written with a combining mark
  assert.equal(finds('é', 'E\u0301cole'), true);
  assert.equal(finds('마법', '마법 소녀'), true);
});

test('generic sites: a longer series path is not swallowed by a shorter pinned one', () => {
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'www.webtoon.xyz', slug: '/read/solo-leveling', name: 'SL', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'SoloLevel1' });
  addEntry(lib, { siteId: 'mangasite.example', slug: 'tower', name: 'T', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'TowerTowe1' });
  assert.equal(locate(lib, 'https://www.webtoon.xyz/read/solo-leveling-ragnarok/chapter-60/').entry, null);
  assert.equal(locate(lib, 'https://mangasite.example/manga/tower-of-god/chapter-600').entry, null);
  assert.equal(locate(lib, 'https://www.webtoon.xyz/read/solo-leveling/chapter-60/').match.chap, 60);
  assert.equal(locate(lib, 'https://www.webtoon.xyz/read/solo-leveling-chapter-61/').match.chap, 61);
});

test('a site without built-in support: the chapter you read keeps its address, for "Back to ch N"', () => {
  const lib = emptyLibrary(), site = 'https://e2e-any.example';
  addEntry(lib, { siteId: 'e2e-any.example', slug: '/manga/café', name: 'C', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'GenericBk1' });
  assert.equal(pageInfo(lib, `${site}/manga/caf%C3%A9`).lastUrl, null); // not started
  trackVisit(lib, `${site}/manga/caf%C3%A9/chapter-1/?from=list#p2`, 100);
  assert.deepEqual(lib.entries.get('GenericBk1').progress, { chap: 1, slug: '/manga/caf%C3%A9/chapter-1/', ts: 100 });
  assert.equal(pageInfo(lib, `${site}/manga/caf%C3%A9`).lastUrl, `${site}/manga/caf%C3%A9/chapter-1/`);
  setProgress(lib, 'GenericBk1', 9, { manual: true, now: 200 }); // typed by hand: no address known, none made up
  assert.equal(pageInfo(lib, `${site}/manga/caf%C3%A9`).lastUrl, null);
});

test('thunderscans: a dash-less chapter path resolves against the pinned series', () => {
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'thunder', slug: '0086250808-kaiju-no-8', name: 'K8', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'KaijuNo8XX' });
  const { entry, match } = locate(lib, 'https://en-thunderscans.com/0086250808-kaiju-no-8-12/');
  assert.equal(entry && entry.id, 'KaijuNo8XX');
  assert.equal(match.chap, 12);
  assert.equal(matchUrl('https://en-thunderscans.com/0086250808-kaiju-no-8-12/').chap, 12); // integer-only alone
});

test('Thunder, Arena, King of Shojo: the sequel\'s chapters are not the first part\'s; a chapter listed under another spelling is of the series that listed it', () => {
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'thunder', slug: 'hero', name: 'Hero', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'HeroOne001', next: { chap: 6, slug: 'heroo-chapter-6', ts: 1 } });
  addEntry(lib, { siteId: 'thunder', slug: 'hero-2', name: 'Hero 2', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'HeroTwo002' });
  const at = (p) => { const { entry, match } = locate(lib, `https://en-thunderscans.com/${p}/`); return [entry?.id, match?.chap]; };
  assert.deepEqual(at('hero-2-5'), ['HeroTwo002', 5]);
  assert.deepEqual(at('hero-3'), ['HeroOne001', 3]);
  assert.deepEqual(at('heroo-chapter-6'), ['HeroOne001', 6]);
  assert.equal(at('heroo-chapter-7')[0], undefined); // only the one its list named
});


test('a real page with Cloudflare\'s normal script is not mistaken for a challenge', () => {
  assert.equal(isBlockedPage(readFileSync(join(FIXTURES, 'sites/comix-chapter.html'), 'utf8')), false);
});

test('the app token is never sent over plain http to another machine', () => {
  assert.throws(() => new WebDav({ url: 'http://192.168.1.10/remote.php/webdav/', user: 'u', token: 't' }), /https/);
  assert.ok(new WebDav({ url: 'http://127.0.0.1:9200/remote.php/webdav/', user: 'u', token: 't' }));
});

test('built-in folder names; your own folder names win', async () => {
  const { labelName } = await import('../src/ui/dom.js');
  assert.equal(labelName(null, 'folder', 2), 'Hiatus');
  assert.equal(labelName({ folder: { 2: { name: 'On break', ts: 1 } } }, 'folder', 2), 'On break');
  assert.equal(labelName({ folder: { 2: { name: '', ts: 1 } } }, 'folder', 2), 'Hiatus'); // removed label -> default again
  assert.equal(labelName(null, 'type', 2), 'Novel');
});

test('tags are names: every genre a site lists is kept, cleaned up, one spelling per tag', async () => {
  const { normalizeTags } = await import('../src/lib/labels.js');
  const { MANGAPIN_TAGS } = await import('../src/lib/mangapin.js');
  assert.deepEqual(
    normalizeTags(['Action', ' fantasy ', 'Slice of Life', 'shônen', 'Tower Climbing', 'ACTION', 'acción', 'sci-fi', 'Regression', 'love', '', '42', 60]),
    ['Action', 'Fantasy', 'Slice of Life', 'Shounen', 'Tower Climbing', 'Science Fiction', 'Regression', 'Love']); // numbers are not tags inside Shiori
  assert.equal(MANGAPIN_TAGS[20], '4 Koma'); assert.equal(MANGAPIN_TAGS[30], 'Self Published');
});

test('data from before 0.3 is refused with a clear message, never misread (storage and server)', async () => {
  const { fromDoc } = await import('../src/lib/sync.js');
  const { entryFromMangaPin } = await import('../src/lib/mangapin-import.js');
  const e = { siteId: 'arena', slug: 's', name: 'n', cLang: 'en', folder: 1, tags: [81, 60], ts: 1, createTs: 1, id: 'OldTagsAA1' };
  // browser storage without a version
  const store = new Store(new MemoryArea());
  await store.area.set({ 'e:OldTagsAA1': JSON.stringify(e), lib: { order: ['OldTagsAA1'], meta: {}, tombs: {}, labels: { folder: {} } } });
  await assert.rejects(store.loadLibrary(), /before 0\.3.*reinstall/);
  assert.equal((await new Store(new MemoryArea()).loadLibrary()).entries.size, 0); // a fresh install is fine
  // library.json / snapshots / backups of format 1 and 2
  for (const version of [1, 2]) assert.throws(() => fromDoc(JSON.stringify({ format: 'shiori-library', version, entries: [e] })), /before 0\.3/);
  // the MangaPin import still turns tag numbers into names (the one place that does)
  assert.deepEqual(entryFromMangaPin(e).tags, ['Fantasy', 'Action']);
});

test('reading before pinning: chapter and series pages map to one series; forward only; max 100, 30 days', async () => {
  const { noteSeen, seriesOf, seenKey } = await import('../src/lib/tracker.js');
  const keyOf = (u) => { const s = seriesOf(u); return seenKey(s.siteId, s.slug); };
  // chapter page and series page of the same series give the same key
  assert.equal(keyOf('https://arenascan.com/a-portrait-of-pride-chapter-23/'), keyOf('https://arenascan.com/manga/a-portrait-of-pride/'));
  assert.equal(keyOf('https://en-thunderscans.com/kaiju-chapter-5/'), keyOf('https://en-thunderscans.com/comics/0086250808-kaiju/'));
  assert.equal(keyOf('https://comix.to/title/1j7n-x/9866083-chapter-68'), keyOf('https://comix.to/title/1j7n-x'));
  assert.equal(keyOf('https://www.webtoon.xyz/read/tower-of-god/chapter-600/'), keyOf('https://www.webtoon.xyz/read/tower-of-god/'));
  const seen = {};
  assert.equal(noteSeen(seen, 'https://arenascan.com/a-portrait-of-pride-chapter-23/', 1), true);
  assert.equal(noteSeen(seen, 'https://arenascan.com/a-portrait-of-pride-chapter-9/', 2), false); // going back
  assert.equal(noteSeen(seen, 'https://arenascan.com/manga/a-portrait-of-pride/', 3), false); // series page: no chapter
  assert.deepEqual(seen[keyOf('https://arenascan.com/manga/a-portrait-of-pride/')], { chap: 23, slug: 'a-portrait-of-pride-chapter-23', ts: 1 });
  assert.equal(noteSeen(seen, 'https://www.webtoon.xyz/read/tower-of-god/chapter-600/', 4), true);
  assert.equal(seen[keyOf('https://www.webtoon.xyz/read/tower-of-god/')].chap, 600);
  for (let i = 0; i < 300; i++) noteSeen(seen, `https://arenascan.com/s${i}-chapter-1/`, 10 + i);
  assert.equal(Object.keys(seen).length, 100);
  // reads you never pinned are forgotten after 30 days
  const { seenFor } = await import('../src/lib/tracker.js');
  const day = 86400e3;
  const old = {};
  noteSeen(old, 'https://arenascan.com/a-portrait-of-pride-chapter-23/', 0);
  assert.equal(seenFor(old, 'arena', 'a-portrait-of-pride', 29 * day).chap, 23);
  assert.equal(seenFor(old, 'arena', 'a-portrait-of-pride', 31 * day), null);
  noteSeen(old, 'https://arenascan.com/other-chapter-1/', 31 * day);
  assert.deepEqual(Object.keys(old), ['arena|other']);
});

test('stats: chapters (pinned and with recent unpinned reads), folders, waiting, tops', async () => {
  const { computeStats, MIN_PER_CHAPTER } = await import('../src/lib/stats.js');
  const now = Date.UTC(2026, 10, 25), day = 86400e3;
  const e = (o) => ({ siteId: 'comix', slug: 's', name: 'n', folder: 1, tags: [], ts: 1, createTs: now - 90 * day, id: 'x', ...o });
  const entries = [
    e({ name: 'A', progress: { chap: 120.5, ts: now - day }, latest: { chap: 125, ts: 1 }, tags: ['Fantasy', 'Action'], score: 8 }),
    e({ name: 'B', progress: { chap: 30, ts: now - 30 * day }, latest: { chap: 30, ts: 1 }, folder: 4, tags: ['Fantasy'], endTs: now - day, siteId: 'asura' }),
    e({ name: 'C', folder: 3, latest: { chap: 10, ts: 1 }, createTs: now - 2 * day, score: 6 }),
  ];
  const seen = { 'arena|x': { chap: 23, ts: now - day }, 'arena|old': { chap: 50, ts: now - 40 * day } };
  const s = computeStats(entries, seen, now);
  assert.equal(s.chapters, 150); // 120 + 30 (a half chapter is not a finished chapter)
  assert.equal(s.chaptersAll, 173); // + 23 read before pinning; the 40-day-old one has expired
  assert.equal(s.unpinnedSeries, 1);
  assert.equal(s.hours, (150 * MIN_PER_CHAPTER) / 60);
  assert.deepEqual([...s.folders], [[1, 1], [4, 1], [3, 1]]);
  assert.equal(s.waiting, 4.5);
  assert.equal(s.withNew, 1);
  assert.equal(s.notStarted, 1);
  assert.equal(s.activeWeek, 1);
  assert.equal(s.added30, 1);
  assert.equal(s.finishedYear, 1);
  assert.equal(s.avgScore, 7);
  assert.deepEqual(s.topSites, [['comix', 120], ['asura', 30]]);
  assert.deepEqual(s.topTags[0], ['Fantasy', 2]);
  assert.deepEqual(s.longest, { name: 'A', chap: 120.5 });
});

test('MangaPin content types have names (no type = comic)', async () => {
  const { labelName } = await import('../src/ui/dom.js');
  assert.equal(labelName(null, 'type', 1), 'Comic');
  assert.equal(labelName(null, 'type', 2), 'Novel');
});

test('importing a series you already have under another id replaces it, never duplicates (both modes)', async () => {
  const now = Date.now();
  const ent = (id, chap, ts) => ({ siteId: 'arena', slug: 'xyz', name: 'XYZ', progress: { chap, slug: `xyz-chapter-${chap}`, ts }, cLang: 'en', folder: 1, tags: [], ts, createTs: 1, id });
  for (const mode of ['merge', 'replace']) {
    const store = new Store(new MemoryArea());
    await importInto(store, JSON.stringify({ version: 1, entries: [ent('LocalXyz01', 12, now - 1000)], imgs: {} }), 'replace', now - 1000);
    const s = await importInto(store, JSON.stringify({ version: 1, entries: [ent('FileXyz002', 22, now - 500)], imgs: {} }), mode, now);
    const lib = await store.loadLibrary();
    assert.equal(lib.entries.size, 1, mode);
    const [e] = lib.entries.values();
    assert.equal(e.id, 'FileXyz002', mode); // smallest id survives, same on every device
    assert.equal(e.progress.chap, 22, mode);
    assert.equal(s.added.length, 0, mode);
    assert.equal(s.updated.length, 1, mode);
    assert.equal(s.removed.length, 0, mode);
    assert.deepEqual(lib.order, ['FileXyz002'], mode);
  }
});

test('a device whose clock is far off the server refuses to sync instead of winning every conflict', async () => {
  const s = fakeDav({ clock: () => Date.now() - 3 * 3600e3 }); // server says it is 3 h earlier
  const dav = () => new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch });
  const good = new Store(new MemoryArea());
  await importInto(good, fixture, 'replace', Date.now() - 4 * 3600e3);
  await syncOnce({ store: good, dav: dav(), now: () => Date.now() - 3 * 3600e3 }); // first write: no clock to compare yet
  const ahead = new Store(new MemoryArea());
  await assert.rejects(syncOnce({ store: ahead, dav: dav() }), /clock is 180 min ahead/);
  await syncOnce({ store: good, dav: dav(), now: () => Date.now() - 3 * 3600e3 + 60e3 }); // a minute off is fine
});

test('server snapshots: one per day, the newest 14 are kept', async () => {
  let clock = Date.UTC(2026, 0, 1, 12);
  const now = () => clock;
  const s = fakeDav({ clock: now });
  const dav = new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch });
  const store = new Store(new MemoryArea());
  await importInto(store, fixture, 'replace', clock);
  await syncOnce({ store, dav, now });
  for (let day = 0; day < 20; day++) {
    clock += 86400e3;
    const lib = await store.loadLibrary();
    setProgress(lib, lib.order[0], 100 + day, { now: clock });
    await store.saveLibrary(lib);
    await syncOnce({ store, dav, now });
  }
  const names = [...s.files.keys()].filter((p) => p.includes('/backups/')).map((p) => p.split('/').pop()).sort();
  assert.equal(names.length, 14);
  assert.equal(names.at(-1), `library-${new Date(clock).toISOString().slice(0, 10)}.json`);
});

test('deleting a series drops its cover locally, unless another series uses it', async () => {
  const store = new Store(new MemoryArea());
  await importInto(store, fixture, 'replace', Date.now());
  const lib = await store.loadLibrary();
  const byImg = new Map();
  for (const e of lib.entries.values()) if (typeof e.img === 'string') byImg.set(e.img, [...(byImg.get(e.img) || []), e.id]);
  const keys = new Set(await store.coverKeys());
  const [img, [id]] = [...byImg].find(([k, ids]) => ids.length === 1 && keys.has(k));
  deleteEntry(lib, id);
  await store.saveLibrary(lib);
  const after = new Set(await store.coverKeys());
  assert.equal(after.has(img), false);
  assert.equal(after.size, keys.size - 1);
  assert.equal(await store.getCover(img), undefined);
});

test('moving a series to another site keeps what is yours, drops the dead site, and syncs as one series', async () => {
  const { moveEntry } = await import('../src/lib/library.js');
  const dav = server();
  const a = new Store(new MemoryArea()), b = new Store(new MemoryArea());
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'asura', slug: 'solo-max-b60d532c', name: 'Solo Max', img: 'local:3:00000000000000000000000000000000.webp', latest: { chap: 120, slug: 'c-120', ts: 5 }, next: { chap: 81, slug: 'c-81', ts: 5 }, progress: { chap: 80, slug: 'chapter-80', ts: 4 }, cLang: 'en', folder: 4, tags: ['Manhwa', 'Donghua'], score: 9, ts: 6, createTs: 1, id: 'OldOldOld1' });
  await a.saveLibrary(lib);
  await syncOnce({ store: a, dav: dav() }); await syncOnce({ store: b, dav: dav() });

  const la = await a.loadLibrary();
  const id = moveEntry(la, 'OldOldOld1', { siteId: 'vortex', slug: 'solo-max', url: 'https://vortexscans.org/series/solo-max' }, 1000);
  await a.saveLibrary(la);
  const e = la.entries.get(id);
  assert.deepEqual([e.siteId, e.slug, e.name, e.folder, e.tags, e.score, e.progress.chap, e.createTs, e.img], ['vortex', 'solo-max', 'Solo Max', 4, ['Manhwa', 'Donghua'], 9, 80, 1, 'local:3:00000000000000000000000000000000.webp']);
  assert.equal(e.progress.ts, 4, 'a move is no reading: "Last read" stays');
  const csv = emptyLibrary(); // a CSV without the day: not known, so not today either
  addEntry(csv, { siteId: 'old.example', slug: '/a', name: 'A', progress: { chap: 40, ts: 0 }, ts: 6, id: 'FromCsv001' });
  assert.equal(csv.entries.get(moveEntry(csv, 'FromCsv001', { siteId: 'vortex', slug: 'a' })).progress.ts, 0);
  assert.equal(e.latest, undefined); assert.equal(e.next, undefined); assert.equal(e.progress.slug, undefined);
  assert.equal(la.entries.has('OldOldOld1'), false);
  assert.equal(la.order[0], id);

  // device b still on the old site: reads there after the move, then syncs -> one series, on the new site
  const lb = await b.loadLibrary(); setProgress(lb, 'OldOldOld1', 81, { now: 2000 }); await b.saveLibrary(lb);
  await syncOnce({ store: a, dav: dav() }); await syncOnce({ store: b, dav: dav() }); await syncOnce({ store: a, dav: dav() });
  for (const s of [a, b]) {
    const l = await s.loadLibrary();
    assert.deepEqual([...l.entries.keys()], [id]);
    assert.equal(l.entries.get(id).siteId, 'vortex');
    assert.equal(l.entries.get(id).latest, undefined, 'the dead site\'s latest chapter does not come back');
  }
  assert.throws(() => moveEntry(la, id, { siteId: 'vortex', slug: 'solo-max' }), /already on that site/);
});

test('a bare server address finds the WebDAV folder; a non-WebDAV address explains itself', async () => {
  const { findDavRoot } = await import('../src/lib/webdav.js');
  const s = fakeDav(); // serves https://dav.test/remote.php/webdav/
  const o = { user: s.user, token: s.token, fetch: s.fetch };
  assert.equal(await findDavRoot({ url: 'https://dav.test', ...o }), 'https://dav.test/remote.php/webdav/');
  assert.equal(await findDavRoot({ url: s.root, ...o }), s.root);
  const f405 = async () => new Response('', { status: 405 });
  await assert.rejects(findDavRoot({ url: 'https://x.test/', user: 'u', token: 't', fetch: f405 }), /not a WebDAV folder.*WebDAV address from your cloud/);
  await assert.rejects(findDavRoot({ url: 'https://dav.test/', user: s.user, token: 'wrong', fetch: s.fetch }), /refused this username and app password/);
});

test('reading a series unpinned on one device: pinning it on the other starts at that chapter', async () => {
  const { noteSeen, seenFor } = await import('../src/lib/tracker.js');
  const dav = server();
  const a = new Store(new MemoryArea()), b = new Store(new MemoryArea());
  const la = await a.loadLibrary();
  assert.equal(noteSeen(la.seen, 'https://arenascan.com/e2e-seen-chapter-23/'), true);
  await a.saveLibrary(la);
  await syncOnce({ store: a, dav: dav() }); await syncOnce({ store: b, dav: dav() });
  const lb = await b.loadLibrary();
  assert.equal(seenFor(lb.seen, 'arena', 'e2e-seen').chap, 23);
  // an older install kept it outside the library: it is picked up and then moved in
  const old = new Store(new MemoryArea());
  await old.area.set({ seen: { 'arena|legacy': { chap: 4, ts: Date.now() } } });
  const lo = await old.loadLibrary();
  assert.equal(lo.seen['arena|legacy'].chap, 4);
  await old.saveLibrary(lo);
  assert.equal((await old.area.get('seen')).seen, undefined);
  assert.equal((await old.loadLibrary()).seen['arena|legacy'].chap, 4);
});

test('import audit: folded ids merge, the dry run lists every delete, a re-pinned series stays fresh', async () => {
  const { mergeLibraries } = await import('../src/lib/merge.js');
  const mk = (id, chap, ts, extra = {}) => ({ siteId: 'arena', slug: 'alpha', name: 'Alpha', progress: { chap, ts }, cLang: 'en', folder: 1, tags: [], ts, createTs: 1, id, ...extra });
  const mp = (entries) => JSON.stringify({ version: 1, entries, imgs: {} });
  // 1: the MangaPin copy was folded into the Shiori one; a newer MangaPin export still brings its reading
  let lib = emptyLibrary(); addEntry(lib, mk('Aaaaaaaaaa', 100, 1000));
  lib = planImport(lib, new Set(), mp([mk('MangaPin01', 110, 2000)]), 'merge', 3000, 'mangapin').lib;
  assert.deepEqual([...lib.entries.keys()], ['Aaaaaaaaaa']);
  const again = planImport(lib, new Set(), mp([mk('MangaPin01', 140, 4000)]), 'merge', 5000, 'mangapin');
  assert.deepEqual(again.summary.skippedDeleted, []);
  assert.equal(again.lib.entries.get('Aaaaaaaaaa').progress.chap, 140);
  // 2: a backup's deletes are listed in a merge dry run
  const here = emptyLibrary(); addEntry(here, mk('Bbbbbbbbbb', 5, 1000, { slug: 'beta', name: 'Beta' }));
  const there = structuredClone(here); deleteEntry(there, 'Bbbbbbbbbb', 2000);
  const { exportBackup } = await import('../src/lib/library.js');
  const plan = planImport(here, new Set(), exportBackup(there, () => undefined, 2500), 'merge', 3000, 'shiori');
  assert.deepEqual(plan.summary.removed.map((x) => x.id), ['Bbbbbbbbbb']);
  assert.equal(plan.lib.entries.size, 0);
  // 3: delete at ch50 to start over, pin again at ch3: a stale copy of the deleted id brings nothing back
  const dev = emptyLibrary(); addEntry(dev, mk('Oldoldold1', 50, 1000));
  const stale = structuredClone(dev);
  deleteEntry(dev, 'Oldoldold1', 2000); addEntry(dev, mk('Newnewnew1', 3, 3000));
  const m = mergeLibraries(stale, dev);
  assert.deepEqual([...m.entries.keys()], ['Newnewnew1']);
  assert.equal(m.entries.get('Newnewnew1').progress.chap, 3);
  // 4: entries without a usable slug are each their own series in a replace
  const nos = emptyLibrary();
  for (const id of ['Nnnnnnnnn1', 'Nnnnnnnnn2', 'Nnnnnnnnn3']) addEntry(nos, { siteId: 'kagane', slug: '', name: id, cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id });
  const rep = planImport(nos, new Set(), mp([{ ...nos.entries.get('Nnnnnnnnn1') }]), 'replace', 5000, 'mangapin');
  assert.deepEqual([...rep.lib.entries.keys()], ['Nnnnnnnnn1']);
  assert.deepEqual(rep.summary.removed.map((x) => x.id).sort(), ['Nnnnnnnnn2', 'Nnnnnnnnn3']);
});

test('merge: an empty latest/next is order-free', async () => {
  const { mergeEntry } = await import('../src/lib/merge.js');
  const a = { siteId: 's', slug: 'x', name: 'n', latest: null, folder: 1, ts: 5, id: 'AAAAAAAAAA' };
  const b = { siteId: 's', slug: 'x', name: 'n', folder: 1, ts: 5, id: 'AAAAAAAAAA' };
  assert.equal(JSON.stringify(mergeEntry(a, null, b, null).entry), JSON.stringify(mergeEntry(b, null, a, null).entry));
});

test('the first upload also checks the clock (the server is empty, its 404 still has a Date)', async () => {
  const s = fakeDav({ clock: () => Date.now() - 3 * 3600e3 });
  const dav = new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch });
  const store = new Store(new MemoryArea());
  await importInto(store, fixture, 'replace', Date.now());
  await assert.rejects(syncOnce({ store, dav }), /clock is 180 min ahead/);
  assert.equal([...s.files.keys()].some((p) => p.endsWith('library.json')), false);
});

test('unknown sites: .html chapter pages are chapters; a reader page number is not part of the series', async () => {
  const { genericChapter, seriesOf } = await import('../src/lib/tracker.js');
  assert.equal(genericChapter('/manga/title/chapter-12.html'), 12);
  assert.equal(genericChapter('/manga/title/chapter-12.5'), 12.5);
  assert.equal(seriesOf('https://read.example/manga/title/chapter-5/2').slug, '/manga/title');
  assert.equal(seriesOf('https://read.example/manga/title/chapter-6/').slug, '/manga/title');
});

test('any manga site: series and chapter pages are recognised from the page; books, home and listing pages are not', async () => {
  const { genericPage, genericCandidate, pageInfo, readTarget, seriesOf, locate } = await import('../src/lib/tracker.js');
  const pages = JSON.parse(readFileSync(join(FIXTURES, 'sites/generic-pages.json'), 'utf8')); // manganato, kunmanga, nyxscans (2026-12-04)
  for (const [k, p] of Object.entries(pages)) assert.equal(genericPage(p.url, p), !k.startsWith('nato'), k); // manganato is built in since 0.5.0
  assert.equal(seriesOf(pages['nato-chapter'].url).siteId, 'manganato');
  // a book with chapter-N addresses that link to each other: no manga words, no box
  const book = { text: 'The Rust Programming Language', links: ['https://doc.example/book/chapter-1', 'https://doc.example/book/chapter-3', 'https://doc.example/book'] };
  assert.equal(genericPage('https://doc.example/book/chapter-2', book), false);
  assert.equal(genericPage('https://doc.example/book/chapter-2', { ...book, text: 'Read manga free' }), true);
  // a listing page: its chapter links belong to other series
  assert.equal(genericPage('https://www.kunmanga.online/manga-list/latest', { text: 'Manga', links: pages['kun-series'].links }), false);
  // a series page needs two of its own chapters (one is a "latest" box anywhere)
  const one = { text: 'Manga', links: ['https://m.example/manga/x/chapter-1'] };
  assert.equal(genericPage('https://m.example/manga/x', one), false);
  assert.equal(genericPage('https://m.example/manga/x', { ...one, links: [...one.links, 'https://m.example/manga/x/chapter-2'] }), true);
  // known sites keep their adapters; the home page is never a series
  assert.equal(genericPage('https://arenascan.com/manga/x/', { text: 'manga', links: ['https://arenascan.com/x-chapter-1/', 'https://arenascan.com/x-chapter-2/'] }), false);
  assert.equal(genericCandidate('https://m.example/'), false);
  assert.equal(genericCandidate('https://m.example/about'), false); // no chapter number, no manga words: the page is not even asked
  assert.equal(genericCandidate('https://m.example/about', 'Some Scans'), true);
  assert.equal(genericCandidate('https://m.example/x/chapter-3'), true);
  // "chapter/N" addresses; a bare chapter id ("/chapter/3355938") is no series
  assert.deepEqual(seriesOf('https://m.example/comics/abc/chapter/26'), { siteId: 'm.example', slug: '/comics/abc', chap: 26, chapSlug: '/comics/abc/chapter/26', generic: true });
  assert.equal(seriesOf('https://m.example/chapter/3355938').slug, '/');
  const lib = emptyLibrary();
  assert.equal(pageInfo(lib, pages['nyx-chapter'].url), null); // not without asking the page
  assert.deepEqual(pageInfo(lib, pages['nyx-chapter'].url, { generic: true }), { state: 'new', read: null, here: 96 });
  assert.deepEqual(readTarget(lib, pages['nyx-chapter'].url, pages['nyx-chapter'].links, 96), { chap: 97, url: 'https://nyxscans.com/series/accidental-love/chapter-97' });
  addEntry(lib, { siteId: 'm.example', slug: '/comics/abc', name: 'Abc', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'GenericAb1' });
  assert.equal(locate(lib, 'https://m.example/comics/abc/chapter/26/').match.chap, 26);
});

test('release checks on any site: its series page as the site writes it, this series\' own links, no guessed next', async () => {
  const { fetchChapters, applyChapters, canCheck, dueEntries } = await import('../src/lib/releases.js');
  const { chapterUrl } = await import('../src/lib/adapters.js');
  const pages = JSON.parse(readFileSync(join(FIXTURES, 'sites/generic-pages.json'), 'utf8'));
  const html = (k) => pages[k].links.map((u) => `<a href="${u}">x</a>`).join('');
  const mk = (siteId, slug, read) => ({ siteId, slug, name: 'S', cLang: 'en', folder: 1, tags: [], progress: { chap: read, ts: 1 }, ts: 1, createTs: 1, id: 'Generic001' });
  const run = async (e, k) => { let asked; const r = await fetchChapters(e, async (req) => { asked = req.url; return html(k); }); return { asked, r, e2: applyChapters(e, r.chapters, 5, { complete: r.complete }) }; };
  let { asked, r, e2 } = await run(mk('nyxscans.com', '/series/accidental-love', 77), 'nyx-series');
  assert.equal(asked, 'https://nyxscans.com/series/accidental-love'); // no "/" added: kunmanga and nyx redirect that to plain http
  assert.equal(r.complete, false); // a page may list only some chapters: never a guessed next
  assert.deepEqual([e2.latest.chap, e2.next], [98, { chap: 77.1, slug: '/series/accidental-love/chapter-77.1', ts: 5 }]);
  assert.equal(chapterUrl(e2, e2.next), 'https://nyxscans.com/series/accidental-love/chapter-77.1'); // Continue links there
  ({ r } = await run(mk('www.kunmanga.online', '/manga/first-class-seat-to-the-abyss', 10), 'kun-series'));
  assert.deepEqual(r.chapters.map((c) => c.chap).sort((a, b) => a - b), [1, 11, 12]);
  // the page's other series (sidebars, latest updates) are not this one's chapters
  ({ r } = await run(mk('www.kunmanga.online', '/manga/not-on-this-page', 1), 'kun-series'));
  assert.deepEqual(r.chapters, []);
  // due like any series in the release folder; MangaPin's own reader (an app page) is never asked
  const lib = emptyLibrary();
  addEntry(lib, mk('nyxscans.com', '/series/accidental-love', 77));
  assert.deepEqual(dueEntries(lib, { folder: 1 }).map((e) => e.id), ['Generic001']);
  assert.equal(canCheck(mk('my.mangapin.com', '/read/some-title/', 1)), false);
  assert.equal(canCheck(mk('some.site', 'no-path', 1)), false); // nothing to fetch
});

test('release checks on any site never ask this machine or the home network (the address comes from a file or a sync)', async () => {
  const { fetchChapters, canCheck } = await import('../src/lib/releases.js');
  const { privateUrl } = await import('../src/lib/cover.js');
  const crafted = [
    { siteId: 'router.lan', slug: 'http://192.168.0.1/cgi-bin/reboot' },
    { siteId: 'nas.local', slug: '/admin/delete' },
    { siteId: 'fritz.box', slug: '/x' },
    { siteId: 'some.site', slug: 'no-path', url: 'http://10.0.0.5/x' },
  ];
  for (const e of crafted) {
    assert.equal(canCheck({ ...e, folder: 1 }), false, e.siteId);
    let asked = null;
    await assert.rejects(fetchChapters({ ...e, id: 'Xxxxxxxxx1' }, async (r) => { asked = r.url; return ''; }), /not supported/);
    assert.equal(asked, null, e.siteId);
  }
  assert.equal(privateUrl('https://fritz.box/'), true);
  assert.equal(canCheck({ siteId: 'nyxscans.com', slug: '/series/x' }), true); // a real site still is
});

test('a site that moved: the chosen domain builds every address, the old one is still recognised and rebuilt', async () => {
  const { setSiteHosts, seriesUrl, chapterUrl, matchUrl, liveUrl, getAdapter } = await import('../src/lib/adapters.js');
  const { mergeSites } = await import('../src/lib/merge.js');
  const { libFromDoc, docOf } = await import('../src/lib/sync.js');
  try {
    setSiteHosts({ comix: { host: 'comix.st', ts: 5 } });
    const e = { siteId: 'comix', slug: '1j7n-not-interested-in-dating' };
    assert.equal(seriesUrl(e), 'https://comix.st/title/1j7n-not-interested-in-dating');
    assert.equal(chapterUrl(e, { chap: 5, slug: '123-chapter-5' }), 'https://comix.st/title/1j7n-not-interested-in-dating/123-chapter-5');
    assert.equal(matchUrl('https://comix.to/title/1j7n-not-interested-in-dating/123-chapter-5').siteId, 'comix'); // old links in your history still count
    assert.equal(matchUrl('https://comix.st/title/1j7n-not-interested-in-dating').slug, '1j7n-not-interested-in-dating');
    assert.equal(liveUrl('comix', 'https://comix.to/title/1j7n-not-interested-in-dating'), 'https://comix.st/title/1j7n-not-interested-in-dating');
    assert.equal(liveUrl('comix', 'https://example.org/x'), null); // not a series page there: rebuilt from the slug instead (an import may say anything)
    assert.equal(liveUrl('comix', 'https://comix.st/logout?all=1'), null);
    assert.equal(liveUrl('some.site', 'https://some.site/x'), 'https://some.site/x'); // a site Shiori doesn't know: as stored
    setSiteHosts({ comix: { host: 'not a host', ts: 1 }, nosuchsite: { host: 'a.b', ts: 1 } });
    assert.equal(getAdapter('comix').host, 'comix.ws'); // ignored: nothing changes
    // a crafted library.json or import can't send a site to another domain, nor to the home network
    for (const host of ['comix-login.evil.example', 'nas.local', '192.168.0.1', 'comix.lan']) {
      setSiteHosts({ comix: { host, ts: 9e12 } });
      assert.equal(getAdapter('comix').host, 'comix.ws', host);
    }
    setSiteHosts({ manganato: { host: 'www.saiyanmanga.com', ts: 1 }, comix: { host: 'comix.li', ts: 1 } }); // its own ones: yes
    assert.deepEqual([getAdapter('manganato').host, getAdapter('comix').host], ['www.saiyanmanga.com', 'comix.li']);
  } finally { setSiteHosts({}); }
  // the newest choice wins on every device; malformed values are dropped
  const a = { comix: { host: 'comix.ws', ts: 1 } }, b = { comix: { host: 'comix.st', ts: 2 }, x: { host: 5, ts: 1 }, __proto__: null };
  assert.deepEqual(mergeSites(a, b), { comix: { host: 'comix.st', ts: 2 } });
  assert.deepEqual(mergeSites(b, a), mergeSites(a, b));
  // library.json 4 carries it; a 3 has none
  const lib = emptyLibrary(); lib.sites = { comix: { host: 'comix.st', ts: 2 } };
  assert.deepEqual(libFromDoc(JSON.parse(JSON.stringify(docOf(lib)))).sites, lib.sites);
  assert.deepEqual(libFromDoc({ format: 'shiori-library', version: 3, entries: [] }).sites, {});
});

test('a series pinned on a site before Shiori knew it is adopted by the built-in site (an edit that syncs)', async () => {
  const { adoptKnown } = await import('../src/lib/library.js');
  const { locate } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'arenascan.com', slug: '/manga/a-portrait-of-pride/', name: 'P', cLang: 'en', folder: 1, tags: [], progress: { chap: 3, ts: 1 }, ts: 1, createTs: 1, id: 'Adopted001' });
  addEntry(lib, { siteId: 'some.site', slug: '/manga/x', name: 'X', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'Generic002' });
  assert.equal(adoptKnown(lib, 100), 1);
  const e = lib.entries.get('Adopted001');
  assert.deepEqual([e.siteId, e.slug, e.progress.chap], ['arena', 'a-portrait-of-pride', 3]);
  assert.ok(lib.meta.get('Adopted001').f?.siteId === 100 || lib.meta.get('Adopted001').r === 100); // edit time: it syncs
  assert.equal(locate(lib, 'https://arenascan.com/a-portrait-of-pride-chapter-4/').entry.id, 'Adopted001');
  assert.equal(lib.entries.get('Generic002').siteId, 'some.site'); // no built-in site for it
  assert.equal(adoptKnown(lib, 200), 0); // once
});

test('site moves: why a check failed, the site\'s other domains in its own pages, verified with your series', async () => {
  const { failKind, hostsIn, candidates, showsSeries, verified, siteState, moveNotice, isFamily } = await import('../src/lib/sitehealth.js');
  const res = (url, status = 200, redirected = false) => ({ url, status, redirected });
  const series = 'https://comix.to/title/grxr9-an-extra-stole-the-male-leads';
  assert.equal(failKind({ requested: series }), 'down'); // no answer at all
  assert.equal(failKind({ requested: series, res: res('https://comix.to/user/domain-move', 200, true), text: '' }), 'moved'); // comix, 2026-12
  assert.equal(failKind({ requested: series, res: res('https://elsewhere.example/', 200, true), text: '' }), 'moved');
  assert.equal(failKind({ requested: series, res: res(series, 403), text: '<title>Just a moment...</title>' }), 'blocked');
  const cfPage = '<title>x.example | Connection timed out</title><div id="cf-error-details" class="p-0">';
  assert.deepEqual([522, 530, 429, 403].map((s) => failKind({ requested: series, res: res(series, s), text: cfPage })), ['error', 'error', 'busy', 'blocked']);
  assert.equal(failKind({ requested: series, res: res(series, 503), text: '<title>Just a moment...</title><script>window._cf_chl_opt={}</script>' }), 'blocked');
  assert.equal(failKind({ requested: series, res: res(series, 404), text: '' }), 'missing');
  assert.equal(failKind({ requested: series, res: res(series, 429), text: '' }), 'busy'); // too many requests: stop asking it this run
  assert.equal(failKind({ requested: series, res: res(series, 200), text: '<html>' }), null);
  // a redirect within the site to the series' current address is no move
  assert.equal(failKind({ requested: 'https://x.example/comics/a-domain-story/', res: res('https://x.example/comics/0123456789-a-domain-story/', 200, true), text: '' }), null);
  // comix's own pages: the "we moved" page and mycomix.info (saved 2026-12-09)
  const move = readFileSync(join(FIXTURES, 'sites/comix-domain-move.html'), 'utf8');
  assert.deepEqual(hostsIn('comix', move).sort(), ['comix.li', 'comix.st', 'comix.ws']);
  assert.equal(isFamily('comix', 'discord.gg'), false);
  assert.equal(isFamily('comix', 'comix.lan'), false); // never the home network
  const found = candidates('comix', { pages: [move], listed: ['comix.st', 'bad host', '192.168.0.1', 'tracker.example'] });
  assert.ok(!found.includes('tracker.example')); // sites.json: only domains of the site's name
  assert.ok(!found.includes('comix.ws') && found.includes('comix.st') && found.includes('comix.li')); // not the one in use, no junk
  // verified on a domain: its page names the series (2 of 3, or the only one)
  const e = { name: 'An Extra Stole the Male Leads' };
  assert.equal(showsSeries('<title>An Extra Stole the Male Leads - Comix</title>', e), true);
  assert.equal(showsSeries('<title>Just a moment...</title> An Extra Stole the Male Leads', e), false);
  assert.equal(showsSeries('<title>Parked domain</title>', e), false);
  assert.equal(verified(2, 3), true); assert.equal(verified(1, 3), false); assert.equal(verified(1, 1), true); assert.equal(verified(0, 0), false);
  // the state the Sites page shows, and the notice
  const now = 10_000;
  const gone = { ok: 1000, fail: { at: 2000, kind: 'moved', error: 'x' } };
  assert.equal(siteState(gone).state, 'gone');
  const moved = { ...gone, found: [{ host: 'comix.st', at: 3000, checked: 3, of: 3 }, { host: 'comix.li', at: 3000, checked: 1, of: 3 }] };
  assert.deepEqual(siteState(moved), { state: 'moved', since: 2000, to: 'comix.st', found: moved.found[0] });
  assert.deepEqual(moveNotice('comix', moved, now), { kind: 'moved', id: 'comix', name: 'Comix', from: 'comix.ws', to: 'comix.st', checked: 3, of: 3, why: 'moved' });
  assert.equal(moveNotice('comix', { ...moved, dismissed: { host: 'comix.st', at: now - 1000 } }, now), null); // "not now" this week
  assert.equal(siteState({ ok: 3000, fail: { at: 2000, kind: 'down' } }).state, 'ok'); // worked since
  assert.equal(siteState({ fail: { at: 2000, kind: 'blocked' } }).state, 'blocked');
  assert.equal(siteState({ visit: 5 }).state, 'ok');
});

test('new sites: MangaNato (its listed domains), Weeb Central, MangaDex, MangaFire', async () => {
  const { matchUrl, extractChapters, chapterUrl, seriesUrl, chaptersOnPage, learnChapters, setLearntChapters } = await import('../src/lib/adapters.js');
  const { locate } = await import('../src/lib/tracker.js');
  const fx = (f) => readFileSync(join(FIXTURES, 'sites', f), 'utf8');
  // MangaNato: one site on several domains, chapters from its API (saved 2026-12-10), half chapters "chapter-148-5"
  for (const h of ['www.manganato.gg', 'www.natomanga.com', 'www.mangakakalot.gg', 'www.nelomanga.net', 'www.saiyanmanga.com']) assert.equal(matchUrl(`https://${h}/manga/a-game-that-saves-humankind/chapter-148-5`).chap, 148.5, h);
  assert.equal(matchUrl('https://manganato.example/manga/a-game-that-saves-humankind/chapter-148-5'), null); // anyone can own that one: only once you switch to it
  const nato = { siteId: 'manganato', slug: 'a-game-that-saves-humankind' };
  const r = extractChapters(nato, fx('manganato-chapters-api.json'), {});
  assert.deepEqual(r.chapters.map((c) => c.chap), [155, 154, 153, 152, 148.5]);
  assert.equal(r.complete, true);
  assert.equal(chapterUrl(nato, r.chapters[4]), 'https://www.manganato.gg/manga/a-game-that-saves-humankind/chapter-148-5');
  // Weeb Central: a chapter address is an id only; its page (title, series link) says which series and chapter
  const wc = JSON.parse(fx('weebcentral-chapter-page.json'));
  try {
    setLearntChapters({});
    assert.equal(matchUrl(wc.url).slug, null);
    const got = chaptersOnPage(wc.url, wc);
    assert.deepEqual(got, [{ id: '01M9DW52MT1RYFCB5Z68S59FQE', slug: '01KB7YRNH4N0TQG3M75SB3ZP0T', chap: 51.1 }]);
    learnChapters('weebcentral', got);
    assert.deepEqual([matchUrl(wc.url).slug, matchUrl(wc.url).chap], ['01KB7YRNH4N0TQG3M75SB3ZP0T', 51.1]);
    const lib = emptyLibrary();
    addEntry(lib, { siteId: 'weebcentral', slug: '01KB7YRNH4N0TQG3M75SB3ZP0T', name: 'Haimiya', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'Weebcent01' });
    assert.equal(locate(lib, wc.url).match.chap, 51.1); // tracked like any chapter now
    // its full chapter list (saved slice): numbers and ids, and the next chapter's address
    const wl = extractChapters({ siteId: 'weebcentral', slug: '01KB7YRNH4N0TQG3M75SB3ZP0T' }, fx('weebcentral-full-chapter-list-slice.html'), {});
    assert.deepEqual(wl.chapters.map((c) => [c.chap, c.id]), [[51.1, '01M9DW52MT1RYFCB5Z68S59FQE'], [50, '01M8VQB58483M61VDNT2P0GY0B'], [49, '01M7QQCCT8ADEE2T9C5VQ3CTQG']]);
    assert.equal(chapterUrl({ siteId: 'weebcentral', slug: 'x' }, { chap: 50, id: '01M8VQB58483M61VDNT2P0GY0B' }), 'https://weebcentral.com/chapters/01M8VQB58483M61VDNT2P0GY0B');
    assert.equal(seriesUrl({ siteId: 'weebcentral', slug: '01KB7YRNH4N0TQG3M75SB3ZP0T' }), 'https://weebcentral.com/series/01KB7YRNH4N0TQG3M75SB3ZP0T');
    // a series page teaches its chapter links too; another series' chapters on it are not this one's
    const page = { title: 'Haimiya', links: [['https://weebcentral.com/chapters/01M8VQB58483M61VDNT2P0GY0B', 'Chapter 50'], ['https://weebcentral.com/series/01KB7YRNH4N0TQG3M75SB3ZP0T', '']] };
    assert.deepEqual(chaptersOnPage('https://weebcentral.com/series/01KB7YRNH4N0TQG3M75SB3ZP0T/haimiya', page), [{ id: '01M8VQB58483M61VDNT2P0GY0B', slug: '01KB7YRNH4N0TQG3M75SB3ZP0T', chap: 50 }]);
    // MangaFire: the series is in the address, the number only in the page title
    const mf = 'https://mangafire.to/title/ro8ro-all-class-awakening-god-slayer/chapter/od1j1qx';
    assert.deepEqual(chaptersOnPage(mf, { title: 'All-Class Awakening: God Slayer - Chapter 174', links: [] }), [{ id: 'od1j1qx', slug: 'ro8ro-all-class-awakening-god-slayer', chap: 174 }]);
    assert.deepEqual(chaptersOnPage(mf, { title: 'MangaFire', links: [] }), []); // not drawn yet: nothing learnt, nothing guessed
    // the home page lists chapters of many series: they are nobody's there (they were all the first one's, and reading one counted for it)
    const [A, B, C] = ['A', 'B', 'C'].map((x) => `01J76XY7E9FNDZ1DBBM6PBJPF${x}`), at = 'https://weebcentral.com', id = (x) => `01J76XZ1Q2ABCDEFGHJKMNP${x}`;
    const home = { title: 'Weeb Central', links: [[A, 'A45'], [B, 'B45'], [C, 'C12']].flatMap(([s, c]) => [[`${at}/series/${s}/x`, ''], [`${at}/chapters/${id(c)}`, `Chapter ${c.slice(1)}`]]) };
    assert.deepEqual(chaptersOnPage(`${at}/`, home), []);
    assert.deepEqual(chaptersOnPage(`${at}/series/${C}/x`, home), [{ id: id('C12'), slug: C, chap: 12 }]); // still on screen after a click inside the site
    // learnt wrong before: the chapter's own page puts it right
    learnChapters('weebcentral', [{ id: id('B45'), slug: A, chap: 45 }]);
    const own = { title: 'Chapter 45 | B | Weeb Central', links: [[`${at}/series/${B}/b`, 'B']] };
    assert.deepEqual(chaptersOnPage(`${at}/chapters/${id('B45')}`, own), [{ id: id('B45'), slug: B, chap: 45 }]);
    // "next" inside the page: the title is still the last chapter's, so not believed until it has stood for a while
    learnChapters('weebcentral', [{ id: id('B45'), slug: B, chap: 45 }]);
    assert.deepEqual(chaptersOnPage(`${at}/chapters/${id('B46')}`, own), []);
    assert.equal(chaptersOnPage(`${at}/chapters/${id('B46')}`, { ...own, title: 'Chapter 46 | B' })[0].chap, 46);
    assert.equal(chaptersOnPage(`${at}/chapters/${id('B4X')}`, { ...own, sure: true })[0].chap, 45); // another group's upload of it
  } finally { setLearntChapters({}); }
  // MangaDex: its public API (a sample in its documented shape: this server can't reach it), English
  const md = { siteId: 'mangadex', slug: 'b0b0b0b0-1111-4222-8333-444455556666' };
  const dx = extractChapters(md, fx('mangadex-feed-documented.json'), {});
  assert.deepEqual(dx.chapters.map((c) => c.chap), [12, 11.5, 11]); // a oneshot without a number is left out
  assert.equal(chapterUrl(md, dx.chapters[0]), 'https://mangadex.org/chapter/a1b2c3d4-0000-4000-8000-000000000012');
  assert.equal(matchUrl('https://mangadex.org/chapter/a1b2c3d4-0000-4000-8000-000000000012/3').cid, 'a1b2c3d4-0000-4000-8000-000000000012');
});

test('site moves: the search itself, on comix\'s real move page, with a fake web', async () => {
  const { findDomains, moveNotice } = await import('../src/lib/sitehealth.js');
  const move = readFileSync(join(FIXTURES, 'sites/comix-domain-move.html'), 'utf8');
  const asked = [];
  const web = {
    'https://mycomix.info/': move, // the site's own domain list (the same links as its move page)
    'https://comix.st/title/grxr9-an-extra-stole-the-male-leads': '<title>An Extra Stole the Male Leads - Comix</title>',
    'https://comix.st/title/1j7n-not-interested-in-dating': '<title>Not Interested in Dating - Comix</title>',
    'https://comix.li/title/grxr9-an-extra-stole-the-male-leads': '<title>Just a moment...</title>', // a bot check: not counted
  };
  const fetchText = async ({ url }) => { asked.push(url); if (url in web) return web[url]; throw Object.assign(new Error('no'), { kind: 'missing' }); };
  const mk = (id, slug, name) => ({ id, siteId: 'comix', slug, name });
  const entries = [mk('A', 'grxr9-an-extra-stole-the-male-leads', 'An Extra Stole the Male Leads'), mk('B', '1j7n-not-interested-in-dating', 'Not Interested in Dating'), { id: 'C', siteId: 'arena', slug: 'x', name: 'Other site' }];
  const found = await findDomains('comix', { entries, pages: ['https://mycomix.info/'], listed: ['nas.local'], fetchText, now: () => 5 });
  assert.deepEqual(found, [
    { host: 'comix.st', at: 5, checked: 2, of: 2 },
    { host: 'comix.li', at: 5, checked: 0, of: 2 },
  ]); // comix.ws is the one in use; nas.local is never asked
  assert.ok(!asked.some((u) => u.includes('nas.local') || u.includes('/title/x')), asked.join(' ')); // nor the other site's series
  const n = moveNotice('comix', { ok: 1, fail: { at: 2, kind: 'moved' }, found });
  assert.deepEqual([n.to, n.checked, n.of], ['comix.st', 2, 2]);
});

test('site moves: a parked domain that echoes the address asked ("/title/r0k1-berserk is not here") shows no series', async () => {
  const { findDomains } = await import('../src/lib/sitehealth.js');
  const entries = [['a', 'r0k1-berserk', 'Berserk'], ['b', 'x9a2-vagabond', 'Vagabond'], ['c', 'q7c3-monster', 'Monster']].map(([id, slug, name]) => ({ id, siteId: 'comix', slug, name }));
  const fetchText = async ({ url }) => {
    const u = new URL(url);
    if (u.hostname === 'comix.li') return `<title>comix.li may be for sale</title><p>The page you asked for (${u.pathname}) is not here: ${decodeURIComponent(u.href)}</p>`;
    if (u.hostname === 'comix.st') return `<title>${entries.find((e) => u.pathname.endsWith(e.slug)).name} - Comix</title><link rel="canonical" href="${u.href}">`; // a real one names it, and its own address
    throw Object.assign(new Error('no'), { kind: 'down' });
  };
  const found = await findDomains('comix', { entries, listed: ['comix.li', 'comix.st'], fetchText, now: () => 5 });
  assert.deepEqual(found.filter((f) => f.host === 'comix.li' || f.host === 'comix.st').map((f) => [f.host, f.checked]).sort(), [['comix.li', 0], ['comix.st', 3]]);
});

test('learnt chapter ids: over 5,000 the oldest goes, also after the browser kept them (it sorts an object\'s keys)', async () => {
  const { learnChapters, learntChapters, setLearntChapters } = await import('../src/lib/adapters.js');
  const area = new MemoryArea(); // sorts keys on the way out, as Chrome's storage does
  try {
    setLearntChapters({ 'weebcentral|Z': { slug: 's', chap: 1 } }); // as 0.7.0 stored them
    learnChapters('weebcentral', Array.from({ length: 4998 }, (_, i) => ({ id: `Y${i}`, slug: 's', chap: i })));
    learnChapters('mangadex', [{ id: 'newest', slug: 'm', chap: 7 }]);
    await area.set({ chapterIds: learntChapters() });
    setLearntChapters((await area.get('chapterIds')).chapterIds);
    learnChapters('weebcentral', [{ id: 'X', slug: 's', chap: 2 }]);
    const kept = new Map(learntChapters());
    assert.deepEqual([kept.size, kept.has('weebcentral|Z'), kept.get('mangadex|newest')], [5000, false, { slug: 'm', chap: 7 }]);
    for (const junk of [undefined, null, 'x', [null, 1, ['k'], ['k', null]]]) { setLearntChapters(junk); assert.equal(learntChapters().length, 0); }
  } finally { setLearntChapters({}); }
});

test('Thunderscans: a sequel\'s chapter ("…-2-15") is not chapter 2.15 of the pinned original', async () => {
  const { locate } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'thunder', slug: '0086250808-tower-of-god', name: 'ToG', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'TowerGod01' });
  assert.equal(locate(lib, 'https://en-thunderscans.com/0086250808-tower-of-god-2-15/').entry, null);
  assert.equal(locate(lib, 'https://en-thunderscans.com/tower-of-god-12-5/').match.chap, 12.5);
  assert.equal(locate(lib, 'https://en-thunderscans.com/tower-of-god-chapter-40/').match.chap, 40);
});

test('page indicator: where you are on pinned series, what you read on unpinned ones, nothing elsewhere', async () => {
  const { pageInfo } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'arena', slug: 'a-portrait-of-pride', name: 'P', progress: { chap: 22, ts: 1 }, latest: { chap: 40, ts: 1 }, next: { chap: 23, slug: 'a-portrait-of-pride-chapter-23', ts: 1 }, cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'AAAAAAAAAA' });
  lib.seen['arena|other-one'] = { chap: 7, ts: Date.now() };
  assert.deepEqual(pageInfo(lib, 'https://arenascan.com/manga/a-portrait-of-pride/'), { state: 'pinned', read: 22, latest: 40, here: null, nextChap: 23, nextUrl: 'https://arenascan.com/a-portrait-of-pride-chapter-23/', lastUrl: 'https://arenascan.com/a-portrait-of-pride-chapter-22/' });
  assert.equal(pageInfo(lib, 'https://arenascan.com/a-portrait-of-pride-chapter-22/').here, 22);
  assert.deepEqual(pageInfo(lib, 'https://arenascan.com/manga/other-one/'), { state: 'seen', read: 7, here: null, lastUrl: 'https://arenascan.com/other-one-chapter-7/' });
  assert.deepEqual(pageInfo(lib, 'https://arenascan.com/manga/never-read/'), { state: 'new', read: null, here: null });
  assert.equal(pageInfo(lib, 'https://example.org/blog/chapter-4/'), null); // unknown site, not pinned
  assert.equal(pageInfo(lib, 'https://arenascan.com/'), null); // not a series page
});

test('page indicator: the next chapter from the page\'s own links (pinned or not), never another series\'', async () => {
  const { readTarget } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'comix', slug: '1j7n-not-interested-in-dating', name: 'N', progress: { chap: 12, ts: 1 }, cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'AAAAAAAAAA' });
  const links = ['https://comix.to/title/1j7n-not-interested-in-dating/9866083-chapter-68', 'https://comix.to/title/1j7n-not-interested-in-dating/9001-chapter-13', 'https://comix.to/title/1j7n-not-interested-in-dating/9000-chapter-1', 'https://comix.to/title/zzzz-other/1-chapter-13', 'javascript:alert(1)'];
  assert.deepEqual(readTarget(lib, 'https://comix.to/title/1j7n-not-interested-in-dating', links, 12), { chap: 13, url: 'https://comix.to/title/1j7n-not-interested-in-dating/9001-chapter-13' });
  assert.deepEqual(readTarget(lib, 'https://comix.to/title/1j7n-not-interested-in-dating', links, null), { chap: 1, url: 'https://comix.to/title/1j7n-not-interested-in-dating/9000-chapter-1' }); // start reading
  assert.equal(readTarget(lib, 'https://comix.to/title/zzzz-other', links, 13), null);
  // a list of only the first and newest chapters: no "Continue ch 68" from chapter 10
  assert.equal(readTarget(lib, 'https://comix.to/title/1j7n-not-interested-in-dating', links, 10), null);
  assert.equal(readTarget(lib, 'https://comix.to/title/zzzz-other', links, null), null); // ch 13 is no start
  // a comix reader page links chapter 1 and the newest: from chapter 1 that is no "Continue ch 68"
  assert.equal(readTarget(lib, 'https://comix.to/title/1j7n-not-interested-in-dating', links, 1), null);
  assert.equal(readTarget(lib, 'https://comix.to/title/1j7n-not-interested-in-dating', links, 12.5).chap, 13);
});

// ---- 0.3.1 audit ----
const coverImg = (n) => new Uint8Array(2000 + n).map((_, i) => (i * (n + 3)) % 251);

test('a download that stalls mid-body times out as a network error (it does not wedge the sync)', async () => {
  const { WebDav: Dav } = await import('../src/lib/webdav.js');
  const stalling = async (url, init) => new Response(new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(init.signal.reason)); } }), { status: 200 });
  const dav = new Dav({ url: 'https://dav.test/', user: 'u', token: 't', fetch: stalling, timeoutMs: 50 });
  const alive = setTimeout(() => {}, 5000); // Node's AbortSignal.timeout timer doesn't keep the test process up
  await assert.rejects(dav.getText('Shiori/library.json'), (e) => e.kind === 'network' && /timed out/.test(e.message));
  clearTimeout(alive);
});

test('one cover the server refuses does not stop the others from downloading', async () => {
  const { coverKeyFor, coverKeyToFile } = await import('../src/lib/mangapin.js');
  const { bytesToB64 } = await import('../src/lib/base64.js');
  const s = fakeDav();
  const A = new Store(new MemoryArea()), B = new Store(new MemoryArea());
  const keys = [1, 2, 3].map((n) => coverKeyFor(coverImg(n)));
  await A.putCovers(keys.map((k, i) => [k, bytesToB64(coverImg(i + 1))]));
  const lib = await A.loadLibrary();
  ['alpha', 'beta', 'gamma'].forEach((slug, i) => addEntry(lib, { siteId: 'comix', slug, name: slug, img: keys[i], folder: 1, tags: [], ts: 1, createTs: 1, id: slug.toUpperCase().padEnd(10, 'X') }));
  await A.saveLibrary(lib);
  await syncOnce({ store: A, dav: new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch }) });
  const bad = coverKeyToFile(keys[0]);
  const f = (u, i) => (i.method === 'GET' && u.endsWith(bad) ? Promise.resolve(new Response('', { status: 403 })) : s.fetch(u, i));
  await syncOnce({ store: B, dav: new WebDav({ url: s.root, user: s.user, token: s.token, fetch: f }) }).catch(() => {});
  assert.deepEqual((await B.coverKeys()).sort(), keys.slice(1).sort());
});

test('a snapshot is recorded even when removing old snapshots fails (no "before-import" copy on every push)', async () => {
  const { KEEP_SNAPSHOTS } = await import('../src/lib/sync.js');
  let t = Date.parse('2026-11-30T09:00:00Z');
  const now = () => t;
  const s = fakeDav({ clock: now });
  const dav = new WebDav({ url: s.root, user: s.user, token: s.token, fetch: (u, i) => (i.method === 'DELETE' ? Promise.resolve(new Response('', { status: 423 })) : s.fetch(u, i)) });
  const store = new Store(new MemoryArea());
  for (let d = 1; d <= KEEP_SNAPSHOTS + 1; d++) s.files.set(`Shiori/backups/library-2026-11-${String(d).padStart(2, '0')}.json`, { body: new Uint8Array(2), etag: '"x"' });
  let k = 0;
  const edit = async () => { const l = await store.loadLibrary(); const id = String(k++).padStart(10, 'A'); addEntry(l, { siteId: 'comix', slug: 's' + id, name: id, folder: 1, tags: [], ts: t, createTs: t, id }, t); await store.saveLibrary(l); };
  await edit(); await syncOnce({ store, dav, now, log: () => {} }).catch(() => {});
  await store.setSyncState({ snapNext: true });
  for (let i = 0; i < 4; i++) { t += 60e3; await edit(); await syncOnce({ store, dav, now, log: () => {} }).catch(() => {}); }
  assert.equal([...s.files.keys()].filter((n) => n.endsWith('-before-import.json')).length, 1);
});

test('a library stored by a newer Shiori is refused, not read as empty and overwritten', async () => {
  const { STORE_VERSION } = await import('../src/lib/store.js');
  const area = new MemoryArea();
  const store = new Store(area);
  await store.saveLibrary(emptyLibrary());
  const { lib } = await area.get('lib');
  await area.set({ lib: { ...lib, v: STORE_VERSION + 1 } });
  await assert.rejects(store.loadLibrary(), /newer Shiori/);
});

test('the app token is only handed out for the server it was saved for', async () => {
  const store = new Store(new MemoryArea());
  await store.setToken('T1', 'https://old.example/remote.php/webdav/');
  assert.equal(await store.getTokenFor('https://old.example/remote.php/dav/files/x/'), 'T1');
  assert.equal(await store.getTokenFor('https://new.example/remote.php/webdav/'), '');
});

test('crafted files: a "__proto__" device in reading days does not reach Object.prototype', async () => {
  const { mergeDays } = await import('../src/lib/merge.js');
  const out = mergeDays(JSON.parse('{"__proto__": {"rs": 9000000000000000}}'), {});
  assert.equal(({}).rs, undefined);
  assert.deepEqual(out, {});
});

test('import dry run: one series under two ids counts once; a folded id in a replace file is not "restored"', async () => {
  const mk = (id, slug, extra = {}) => ({ siteId: 'comix', slug, name: slug, cLang: 'en', folder: 1, tags: [], ts: 5, createTs: 5, id, ...extra });
  const backup = (entries) => JSON.stringify({ format: 'shiori-backup', version: 1, library: { format: 'shiori-library', version: 3, entries, order: entries.map((e) => e.id), tombs: {}, meta: {} }, covers: {} });
  const twice = planImport(emptyLibrary(), new Set(), backup([mk('Aaaaaaaaa1', 'same'), mk('Bbbbbbbbb2', 'same')]), 'merge', 10).summary;
  assert.equal(twice.added.length, 1);
  // B was folded into A here; a replace file still holding B restores nothing
  const local = emptyLibrary();
  addEntry(local, mk('Aaaaaaaaa1', 'same'), 5);
  local.tombs.set('Bbbbbbbbb2', 6);
  local.folds.add('Bbbbbbbbb2');
  const sum = planImport(local, new Set(), backup([mk('Bbbbbbbbb2', 'same')]), 'replace', 10).summary;
  assert.deepEqual(sum.restored, []);
});

test('top tags and the tag filter treat "Gender Bender" and "Gender-Bender" as one tag', async () => {
  const { computeStats } = await import('../src/lib/stats.js');
  const s = computeStats([{ siteId: 'a', slug: 'x', tags: ['Gender Bender'] }, { siteId: 'a', slug: 'y', tags: ['Gender-Bender'] }]);
  assert.deepEqual(s.topTags, [['Gender Bender', 2]]);
});

// two paths the 0.3.1 audit found unguarded (a one-line change broke them and no test noticed)
const twoDevices = () => {
  let clock = Date.UTC(2026, 10, 1);
  const server = fakeDav({ clock: () => clock });
  const mk = () => ({ store: new Store(new MemoryArea()), dav: new WebDav({ url: server.root, user: server.user, token: server.token, fetch: server.fetch }) });
  const op = (d, fn) => d.store.withLock(async () => { const lib = await d.store.loadLibrary(); fn(lib); await d.store.saveLibrary(lib); });
  return { A: mk(), B: mk(), op, now: () => clock, tick: (ms) => { clock += ms; return clock; } };
};

test('undo: replace-importing an older backup brings back a series another device deleted, on both devices', async () => {
  const { exportBackup } = await import('../src/lib/library.js');
  const { A, B, op, now, tick } = twoDevices();
  await op(A, (lib) => addEntry(lib, { siteId: 'arena', slug: 'xx', name: 'X', folder: 1, tags: [], ts: now(), createTs: now(), id: 'AAAAAAAAAA' }, now()));
  await syncOnce({ store: A.store, dav: A.dav, now });
  const backup = exportBackup(await A.store.loadLibrary(), () => undefined, now());
  await syncOnce({ store: B.store, dav: B.dav, now });
  tick(60e3);
  await op(B, (lib) => deleteEntry(lib, 'AAAAAAAAAA', now()));
  await syncOnce({ store: B.store, dav: B.dav, now });
  tick(60e3);
  await syncOnce({ store: A.store, dav: A.dav, now }); // the import syncs first: A has the delete
  await A.store.withLock(async () => { const p = planImport(await A.store.loadLibrary(), new Set(), backup, 'replace', now()); await A.store.saveLibrary(p.lib); });
  tick(60e3);
  await syncOnce({ store: A.store, dav: A.dav, now });
  await syncOnce({ store: B.store, dav: B.dav, now });
  assert.ok((await A.store.loadLibrary()).entries.has('AAAAAAAAAA'));
  assert.ok((await B.store.loadLibrary()).entries.has('AAAAAAAAAA'));
});

test('a chapter read while a sync is uploading is uploaded by the next sync', async () => {
  const { A, B, op, now, tick } = twoDevices();
  await op(A, (lib) => addEntry(lib, { siteId: 'arena', slug: 'xx', name: 'X', folder: 1, tags: [], ts: now(), createTs: now(), id: 'AAAAAAAAAA' }, now()));
  await syncOnce({ store: A.store, dav: A.dav, now });
  tick(1000);
  await op(A, (lib) => setProgress(lib, 'AAAAAAAAAA', 3, { now: now() }));
  const put = A.dav.put.bind(A.dav);
  let fired = false;
  A.dav.put = async (p, b, o) => { const r = await put(p, b, o); if (!fired && p.endsWith('library.json')) { fired = true; tick(1000); await op(A, (lib) => setProgress(lib, 'AAAAAAAAAA', 4, { now: now() })); } return r; };
  await syncOnce({ store: A.store, dav: A.dav, now });
  A.dav.put = put;
  tick(1000);
  await syncOnce({ store: A.store, dav: A.dav, now });
  await syncOnce({ store: B.store, dav: B.dav, now });
  assert.equal((await B.store.loadLibrary()).entries.get('AAAAAAAAAA').progress.chap, 4);
});

test('cover fetches never reach this machine or the home network; oversized images are refused unread', async () => {
  const { fetchImage } = await import('../src/lib/cover.js');
  const asked = [];
  const fetchImpl = async (u) => { asked.push(u); return new Response('x', { headers: { 'content-length': String(20 * 1024 * 1024) } }); };
  for (const u of ['http://localhost/a.png', 'http://127.0.0.1:8080/a', 'http://2130706433/a', 'http://192.168.1.10/a', 'http://10.0.0.1/a', 'http://172.20.0.1/a', 'http://[::1]/a', 'http://nas.local/a', 'http://router.lan/a']) {
    await assert.rejects(fetchImage(u, { fetchImpl }), /local or private/, u);
  }
  assert.deepEqual(asked, []);
  await assert.rejects(fetchImage('https://cdn.example/a.webp', { fetchImpl }), /too large/);
});

test('merging: a field one copy never had does not erase it from the other; a real delete still does', async () => {
  const { mergeEntry } = await import('../src/lib/merge.js');
  const base = { siteId: 'arena', slug: 'x', id: 'AAAAAAAAAA', name: 'X', folder: 1, ts: 30 };
  const desktop = { ...base, img: 'local:3:00000000000000000000000000000000.webp', score: 9, ts: 20 };
  const laptopPin = { ...base, ts: 30 }; // pinned later, offline, the site gave no cover
  for (const [x, mx, y, my] of [[desktop, { r: 10, f: { score: 20 } }, laptopPin, { r: 30 }], [laptopPin, { r: 30 }, desktop, { r: 10, f: { score: 20 } }]]) {
    const { entry } = mergeEntry(x, mx, y, my);
    assert.equal(entry.img, desktop.img);
    assert.equal(entry.score, 9);
  }
  // removing the score on the laptop (an edit with its own time) does remove it everywhere
  const cleared = { ...base, ts: 40 };
  assert.equal(mergeEntry(desktop, { r: 10, f: { score: 20 } }, cleared, { r: 30, f: { score: 40 } }).entry.score, undefined);
  // and that delete survives a round trip through storage (its time equals the base there)
  const { metaOf } = await import('../src/lib/merge.js');
  assert.deepEqual(metaOf(cleared, { r: 40, f: { score: 40 } }), { r: 40, f: { score: 40 } });
});

test('merging gives the same result in any order, also for progress without a chapter and null fields', async () => {
  const { mergeEntry, metaOf, canonical } = await import('../src/lib/merge.js');
  const { prng } = await import('./helpers.mjs');
  const R = prng(7);
  const T = () => R.int(0, 6) * 10;
  const rnd = () => {
    const e = { siteId: 'arena', slug: 'x', id: 'AAAAAAAAAA', ts: 100 };
    for (const k of ['name', 'folder', 'score', 'img']) if (R.bool(0.6)) e[k] = R.int(1, 3);
    if (R.bool(0.8)) e.progress = R.bool(0.8) ? { chap: R.int(0, 5), ts: T() } : R.bool(0.5) ? { ts: T() } : null;
    if (R.bool(0.7)) e.latest = R.bool(0.9) ? { chap: R.int(0, 5), ts: T() } : null;
    if (R.bool(0.5)) e.next = R.bool(0.9) ? { chap: R.int(0, 5), ts: T() } : null;
    const m = { r: T() };
    if (R.bool(0.5)) { m.f = {}; for (const k of ['name', 'folder', 'score', 'img']) if (R.bool(0.4)) m.f[k] = m.r + T(); }
    return mergeEntry(e, m, e, m);
  };
  const mm = (x, y) => mergeEntry(x.entry, x.meta, y.entry, y.meta);
  const key = (x) => canonical(x.entry) + canonical(metaOf(x.entry, x.meta));
  for (let i = 0; i < 20000; i++) {
    const a = rnd(), b = rnd(), c = rnd(), ab = mm(a, b);
    assert.equal(key(ab), key(mm(b, a)), 'commutative');
    assert.equal(key(mm(ab, b)), key(ab), 'idempotent');
    assert.equal(key(mm(ab, c)), key(mm(a, mm(b, c))), 'associative');
  }
});

test('tracking: a chapter more than one past your progress waits for you (a skip, a peek, a page script), the next one counts', async () => {
  const { farRead } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'arena', slug: 'a-portrait-of-pride', name: 'P', progress: { chap: 22, ts: 5 }, latest: { chap: 70, ts: 1 }, cLang: 'en', folder: 1, tags: [], ts: 5, createTs: 1, id: 'AAAAAAAAAA' });
  addEntry(lib, { siteId: 'arena', slug: 'never-started', name: 'N', latest: { chap: 120, ts: 1 }, cLang: 'en', folder: 3, tags: [], ts: 1, createTs: 1, id: 'BBBBBBBBBB' });
  const at = (n, gap) => farRead(lib, `https://arenascan.com/a-portrait-of-pride-chapter-${n}/`, gap);
  const held = (chap) => ({ id: 'AAAAAAAAAA', chap, known: 22 });
  assert.equal(at(23), null); // the next chapter
  assert.equal(at(23.5), null);
  assert.deepEqual(at(24), held(24));
  assert.deepEqual(at(66), held(66), 'a skip, also within the chapters the site has (70)');
  assert.deepEqual(at(9999), held(9999));
  // the page of ch 22 linked 24 as its next chapter (the site has no 23)
  assert.equal(at(24, { from: 22, chap: 24 }), null);
  assert.deepEqual(at(25, { from: 22, chap: 24 }), held(25));
  assert.deepEqual(at(24, { from: 21, chap: 24 }), held(24), 'a jump seen from another chapter');
  // the next chapter the last release check found, while it is the one after your progress
  lib.entries.set('AAAAAAAAAA', { ...lib.entries.get('AAAAAAAAAA'), next: { chap: 25, ts: 6 } });
  assert.equal(at(25), null);
  assert.deepEqual(at(26), held(26));
  assert.deepEqual(at(24), held(24), 'only that chapter: one the list skips (another language, another group) is a skip');
  lib.entries.set('AAAAAAAAAA', { ...lib.entries.get('AAAAAAAAAA'), next: { chap: 25, ts: 4 } }); // found before you read ch 22
  assert.deepEqual(at(25), held(25));
  // a series you haven't started: its first chapters count, a peek further in waits
  const fresh = (n) => farRead(lib, `https://arenascan.com/never-started-chapter-${n}/`);
  for (const n of [0, 1, 1.5]) assert.equal(fresh(n), null, `ch ${n}`);
  assert.deepEqual(fresh(2), { id: 'BBBBBBBBBB', chap: 2, known: null });
  assert.deepEqual(fresh(103), { id: 'BBBBBBBBBB', chap: 103, known: null });
  assert.equal(farRead(lib, 'https://arenascan.com/manga/a-portrait-of-pride/'), null); // not a chapter page
  assert.equal(farRead(lib, 'https://arenascan.com/other-series-chapter-500/'), null); // not pinned
});

test('notices: a deleted series that came back, progress older than the pin (asked for by an import); not normal reading', async () => {
  const { surprises } = await import('../src/lib/library.js');
  const mk = (id, extra) => ({ siteId: 'arena', slug: 's' + id, name: 'N' + id, cLang: 'en', folder: 1, tags: [], ts: 100, createTs: 100, id, ...extra });
  const before = emptyLibrary();
  addEntry(before, mk('Aaaaaaaaa1', { progress: { chap: 5, ts: 150 } }), 100);
  addEntry(before, mk('Bbbbbbbbb2', { createTs: 500, ts: 500 }), 500); // re-pinned at 500, not started
  before.tombs.set('Ccccccccc3', 300);
  const after = structuredClone(before);
  after.entries.set('Aaaaaaaaa1', mk('Aaaaaaaaa1', { progress: { chap: 9, ts: 200 } })); // read on the other PC
  after.entries.set('Bbbbbbbbb2', mk('Bbbbbbbbb2', { createTs: 500, ts: 500, progress: { chap: 50, ts: 120 } })); // from a leftover copy
  after.entries.set('Ccccccccc3', mk('Ccccccccc3', {}));
  after.tombs.delete('Ccccccccc3');
  assert.deepEqual(surprises(before, after, { progress: true }), [
    { kind: 'progress', id: 'Bbbbbbbbb2', name: 'NBbbbbbbbb2', from: null, to: 50 },
    { kind: 'restored', id: 'Ccccccccc3', name: 'NCcccccccc3' },
  ]);
  assert.deepEqual(surprises(before, after, { restored: false, progress: true }).map((n) => n.kind), ['progress']);
  assert.deepEqual(surprises(before, after).map((n) => n.kind), ['restored']); // what a sync asks for
});

test('sync notices come from the merge itself: your own restore while a sync runs is not one, the other PC\'s is', async () => {
  const { surprises, exportBackup } = await import('../src/lib/library.js');
  const server = fakeDav();
  const dav = new WebDav({ url: server.root, user: server.user, token: server.token, fetch: server.fetch });
  const dir = 'notices';
  const pc = new Store(new MemoryArea()), other = new Store(new MemoryArea());
  const run = async (store) => { const found = []; await syncOnce({ store, dav, dir, onMerge: (l, m) => found.push(...surprises(l, m)) }); return found; };
  const id = 'Aaaaaaaaa1';
  let lib = await pc.loadLibrary();
  addEntry(lib, { siteId: 'arena', slug: 'one', name: 'One', cLang: 'en', folder: 1, tags: [], ts: 100, createTs: 100, id });
  await pc.saveLibrary(lib);
  await run(pc); await run(other);
  const backup = exportBackup(await pc.loadLibrary(), () => undefined);
  lib = await pc.loadLibrary(); deleteEntry(lib, id); await pc.saveLibrary(lib);
  await run(pc); await run(other);
  assert.equal((await other.loadLibrary()).entries.has(id), false);

  // restore the backup on this PC just as the sync starts (after the old code took its "before")
  const stale = await pc.loadLibrary();
  let restore = async () => { restore = null; await pc.withLock(async () => { const plan = planImport(await pc.loadLibrary(), new Set(), backup, 'replace'); await pc.saveLibrary(plan.lib); }); };
  for (const k of ['head', 'getText']) { const f = dav[k].bind(dav); dav[k] = async (...a) => { if (restore) await restore(); return f(...a); }; } // its first request
  assert.deepEqual(await run(pc), []);
  assert.deepEqual(surprises(stale, await pc.loadLibrary()).map((n) => n.kind), ['restored']); // what 0.4.0 reported
  assert.deepEqual(await run(pc), []); // pushed now (a change during a sync goes out with the next one)
  // the other PC did not restore it: there it is a surprise
  assert.deepEqual((await run(other)).map((n) => [n.kind, n.id]), [['restored', id]]);
});

test('two PCs that pinned one series before they synced: the other PC\'s reading is no "older progress" notice', async () => {
  const { surprises } = await import('../src/lib/library.js');
  let clock = Date.UTC(2026, 11, 1, 12);
  const now = () => clock;
  const s = fakeDav({ clock: now });
  const dev = () => ({ store: new Store(new MemoryArea()), dav: new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch }) });
  const A = dev(), B = dev(), found = [];
  // the background's onMerge, as it is wired for a sync
  const sync = (d) => syncOnce({ store: d.store, dav: d.dav, now, onMerge: (l, m) => found.push(...surprises(l, m)) });
  const pin = (d, id, chap) => d.store.withLock(async () => {
    const lib = await d.store.loadLibrary();
    addEntry(lib, { siteId: 'arena', slug: 'some-series', name: 'Some Series', progress: chap == null ? undefined : { chap, ts: clock }, cLang: 'en', folder: 1, tags: [], ts: clock, createTs: clock, id }, clock);
    await d.store.saveLibrary(lib);
  });
  await pin(A, 'AAAAAAAAAA', null);
  clock += 60e3;
  await A.store.withLock(async () => { const lib = await A.store.loadLibrary(); setProgress(lib, 'AAAAAAAAAA', 10, { now: clock }); await A.store.saveLibrary(lib); });
  await sync(A);
  clock += 60e3;
  await pin(B, 'BBBBBBBBBB', 3); // not synced since: it pins the series again, on chapter 3's page
  await sync(B);
  assert.deepEqual([...(await B.store.loadLibrary()).entries.values()].map((e) => [e.id, e.progress?.chap]), [['AAAAAAAAAA', 10]]);
  assert.deepEqual(found, []); // was: "Older progress came back … (was ch 3)", whose fix set both PCs back to 3
});

test('caught up: the next series is the first of the Unread list (same folder, newest release), not this one', async () => {
  const { nextUp } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  const mk = (id, slug, x) => addEntry(lib, { siteId: 'arena', slug, name: slug, cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id, ...x });
  mk('Aaaaaaaaa1', 'here-now', { progress: { chap: 40, ts: 1 }, latest: { chap: 41, ts: 9 } });
  mk('Bbbbbbbbb2', 'older-news', { progress: { chap: 5, ts: 1 }, latest: { chap: 7, ts: 2 } });
  mk('Ccccccccc3', 'fresh-news', { progress: { chap: 10, ts: 1 }, latest: { chap: 12, ts: 5 }, next: { chap: 11, slug: 'fresh-news-chapter-11', ts: 5 } });
  mk('Ddddddddd4', 'other-folder', { folder: 2, progress: { chap: 1, ts: 1 }, latest: { chap: 9, ts: 8 } });
  mk('Eeeeeeeee5', 'caught-up', { progress: { chap: 3, ts: 1 }, latest: { chap: 3, ts: 7 } });
  assert.deepEqual(nextUp(lib, 1, 'Aaaaaaaaa1'), { name: 'fresh-news', chap: 11, url: 'https://arenascan.com/fresh-news-chapter-11/' });
  assert.equal(nextUp(lib, 3, 'Aaaaaaaaa1'), null);
});

test('reading box main button: next after this chapter (also re-reading), start, continue, done, resume', async () => {
  const { pageAction } = await import('../src/lib/tracker.js');
  const u = (n) => `https://x.test/c${n}`;
  // re-reading ch 8 with progress 14: the chapter after this one, not after 14
  assert.deepEqual(pageAction({ here: 8, read: 14, nextChap: 9, nextUrl: u(9) }), { kind: 'next', chap: 9, url: u(9) });
  assert.equal(pageAction({ here: 8, read: 14, nextChap: null, nextUrl: null }), null);
  // series page
  assert.deepEqual(pageAction({ here: null, read: null, nextChap: 1, nextUrl: u(1) }), { kind: 'start', chap: 1, url: u(1) });
  assert.deepEqual(pageAction({ here: null, read: 22, latest: 40, nextChap: 23, nextUrl: u(23) }), { kind: 'continue', chap: 23, url: u(23) });
  assert.deepEqual(pageAction({ here: null, read: 2, latest: 2, nextChap: null, nextUrl: null, lastUrl: u(2) }), { kind: 'done', chap: 2 });
  assert.deepEqual(pageAction({ here: null, read: 22, latest: 68, nextChap: null, nextUrl: null, lastUrl: u(22) }), { kind: 'resume', chap: 22, url: u(22) });
  // a newer chapter on the page than the newest Shiori knew: continue, not done
  assert.equal(pageAction({ here: null, read: 2, latest: 2, nextChap: 3, nextUrl: u(3) }).kind, 'continue');
  // not pinned (no release checks, no latest): read up to the newest chapter the page lists = newest read
  assert.deepEqual(pageAction({ here: null, read: 102, listedNewest: 102, nextChap: null, nextUrl: null, lastUrl: u(102) }), { kind: 'done', chap: 102 });
  assert.equal(pageAction({ here: null, read: 95, listedNewest: 102, nextChap: null, nextUrl: null, lastUrl: u(95) }).kind, 'resume');
  assert.equal(pageAction({ here: null, read: 102, latest: 104, listedNewest: 102, lastUrl: u(102) }).kind, 'resume'); // a check knows a newer one
});

// ---- 0.4.0 audit ----
test('tracking: a confirmed far chapter does not become the "newest" (an Undo could never lower it)', async () => {
  const { trackVisit } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'arena', slug: 'far', name: 'F', progress: { chap: 6, ts: 1 }, latest: { chap: 18, ts: 1 }, cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'AAAAAAAAAA' });
  trackVisit(lib, 'https://arenascan.com/far-chapter-40/', 10, { bumpLatest: false });
  assert.deepEqual([lib.entries.get('AAAAAAAAAA').progress.chap, lib.entries.get('AAAAAAAAAA').latest.chap], [40, 18]);
  trackVisit(lib, 'https://arenascan.com/far-chapter-41/', 20); // a normal read past the newest still raises it
  assert.equal(lib.entries.get('AAAAAAAAAA').latest.chap, 41);
});

test('tracking: any part of the next chapter is not a far jump (6.2 -> 7.1 / 7.2), the one after is', async () => {
  const { farRead } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'kunmanga.com', slug: '/manga/x', url: 'https://kunmanga.com/manga/x/', name: 'K', progress: { chap: 6.2, ts: 1 }, cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: 'AAAAAAAAAA' });
  const at = (p) => farRead(lib, `https://kunmanga.com/manga/x/${p}/`);
  assert.equal(at('chapter-7-1'), null);
  assert.equal(at('chapter-7-2'), null);
  assert.equal(at('chapter-8').chap, 8);
});

test('sync: OpenCloud "425 Too Early" (another device is uploading) is waited out, not an error', async () => {
  const { WebDav: Dav } = await import('../src/lib/webdav.js');
  let n = 0;
  const f = async () => (++n < 3 ? new Response('', { status: 425 }) : new Response('{"a":1}', { status: 200, headers: { etag: '"e"' } }));
  const dav = new Dav({ url: 'https://dav.test/', user: 'u', token: 't', fetch: f });
  const r = await dav.getText('Shiori/library.json');
  assert.equal(r.text, '{"a":1}');
  assert.equal(n, 3);
});

test('crafted files: a "constructor" device in reading days does not break sync or reach Object', async () => {
  const { mergeDays } = await import('../src/lib/merge.js');
  const out = mergeDays(JSON.parse('{"constructor": {"length": 5, "injected": 1}}'), { dev: { '2026-12-01': 2 } });
  assert.equal(Object.injected, undefined);
  assert.equal(out.dev['2026-12-01'], 2);
  assert.equal(out.constructor.injected, 1); // kept as an ordinary device name
});

test('crafted files: a series of the site "__proto__" is left out (a check of it wrote its failure into Object.prototype)', async () => {
  const { usableEntry } = await import('../src/lib/mangapin.js');
  const e = { id: 'AAAAAAAAAA', siteId: 'x.example', slug: 'https://x.example/manga/x', name: 'X', folder: 1, tags: [], ts: 5, createTs: 5 };
  assert.deepEqual([e, { ...e, siteId: '__proto__' }, { ...e, id: '__proto__' }].map(usableEntry), [true, false, false]);
});

test('crafted files: entries with a non-text name/site/slug or absurd nesting are left out, the rest imports', async () => {
  const { libFromDoc } = await import('../src/lib/sync.js');
  const { parseExport } = await import('../src/lib/mangapin.js');
  let deep = {}; const root = deep; for (let i = 0; i < 3000; i++) { deep.x = {}; deep = deep.x; }
  const ok = { id: 'Aaaaaaaaa1', siteId: 'arena', slug: 'a', name: 'A', ts: 1 };
  const bad = [{ id: 'Bbbbbbbbb2', siteId: 'arena', slug: 'b', name: { toString: 1 }, ts: 1 }, { id: 'Ccccccccc3', siteId: 'arena', slug: 'c', name: 'C', ts: 1, extra: root }];
  const lib = libFromDoc({ format: 'shiori-library', version: 3, entries: [ok, ...bad] });
  assert.deepEqual([...lib.entries.keys()], ['Aaaaaaaaa1']);
  const mp = parseExport(JSON.stringify({ version: 1, entries: [ok, ...bad], imgs: {} }));
  assert.deepEqual(mp.entries.map((e) => e.id), ['Aaaaaaaaa1']);
  assert.equal(mp.droppedEntries, 2);
});

test('site icons: the page\'s own icon links, largest first, never SVG or a script address; /favicon.ico last', async () => {
  const { iconLinks } = await import('../src/lib/sitehealth.js');
  const html = '<link rel="icon" href="/f.png" sizes="32x32"><link rel=apple-touch-icon href=/a.png>'
    + '<link rel="icon" type="image/svg+xml" href="/x.svg"><link rel=stylesheet href=/s.css><link rel="shortcut icon" href="javascript:alert(1)">';
  assert.deepEqual(iconLinks(html, 'https://comix.ws/'), ['https://comix.ws/a.png', 'https://comix.ws/f.png', 'https://comix.ws/favicon.ico']);
  assert.deepEqual(iconLinks('', 'https://x.org/'), ['https://x.org/favicon.ico']);
});

test('a server that reuses an ETag for a newer library.json (Nextcloud, same second) still gets read', async () => {
  let clock = Date.UTC(2026, 0, 1, 12);
  const now = () => clock;
  const s = fakeDav({ clock: now });
  const mk = () => new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch });
  const A = new Store(new MemoryArea()), B = new Store(new MemoryArea());
  await importInto(A, fixture, 'replace', clock);
  await syncOnce({ store: A, dav: mk(), now });
  await syncOnce({ store: B, dav: mk(), now });
  const doc = [...s.files.keys()].find((p) => p.endsWith('/library.json'));
  const edit = async (chap) => { // A changes progress; the server then shows B's old ETag again
    const old = s.files.get(doc).etag;
    clock += 1000;
    const lib = await A.loadLibrary();
    setProgress(lib, lib.order[0], chap, { now: clock });
    await A.saveLibrary(lib);
    await syncOnce({ store: A, dav: mk(), now });
    s.files.get(doc).etag = old;
    return lib.order[0];
  };
  // a different size: read at once
  const id = await edit(1234);
  await syncOnce({ store: B, dav: mk(), now });
  assert.equal((await B.loadLibrary()).entries.get(id).progress.chap, 1234);
  // the same size: read within the hour
  await edit(1235);
  await syncOnce({ store: B, dav: mk(), now });
  clock += 3600e3;
  await syncOnce({ store: B, dav: mk(), now });
  assert.equal((await B.loadLibrary()).entries.get(id).progress.chap, 1235);
});

test('moving folders sets Started (leaving Planned) and Finished (entering Completed) once, never over your dates', () => {
  const now = 5000;
  // leaving Planned: Started = now, only if there is none
  assert.deepEqual(folderDates({ folder: 3 }, { folder: 1 }, now), { folder: 1, startTs: now });
  assert.deepEqual(folderDates({ folder: 3, startTs: 10 }, { folder: 1 }, now), { folder: 1 });
  // straight from Planned to Completed: both
  assert.deepEqual(folderDates({ folder: 3 }, { folder: 4 }, now), { folder: 4, startTs: now, endTs: now });
  // entering Completed: Finished = now, only if there is none, unless you chose to replace it
  assert.deepEqual(folderDates({ folder: 1 }, { folder: 4 }, now), { folder: 4, endTs: now });
  assert.deepEqual(folderDates({ folder: 1, endTs: 20 }, { folder: 4 }, now), { folder: 4 });
  assert.deepEqual(folderDates({ folder: 1, endTs: 20 }, { folder: 4 }, now, { replaceEnd: true }), { folder: 4, endTs: now });
  // leaving Completed keeps the Finished date; other moves set nothing
  assert.deepEqual(folderDates({ folder: 4, endTs: 20 }, { folder: 1 }, now), { folder: 1 });
  assert.deepEqual(folderDates({ folder: 1 }, { folder: 2 }, now), { folder: 2 });
  // no move: nothing (also "replace" without a move)
  const p = { score: 9 };
  assert.equal(folderDates({ folder: 3 }, p, now), p);
  assert.deepEqual(folderDates({ folder: 4 }, { folder: 4 }, now, { replaceEnd: true }), { folder: 4 });
  // dates in the same edit are yours, also a cleared one
  assert.deepEqual(folderDates({ folder: 3 }, { folder: 4, startTs: 7, endTs: 8 }, now), { folder: 4, startTs: 7, endTs: 8 });
  assert.deepEqual(folderDates({ folder: 1, endTs: 20 }, { folder: 4, endTs: undefined }, now, { replaceEnd: true }), { folder: 4, endTs: undefined });
  // through editEntry the dates are edits like any other: they get the edit's time, so they sync and merge per field
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'asura', slug: 'x', name: 'X', folder: 3, ts: 100, createTs: 100, id: 'Aaaaaaaaa1' }, 100);
  const out = editEntry(lib, 'Aaaaaaaaa1', folderDates(lib.entries.get('Aaaaaaaaa1'), { folder: 4 }, now), now);
  assert.deepEqual(Object.keys(out), ['siteId', 'slug', 'name', 'folder', 'startTs', 'endTs', 'ts', 'createTs', 'id']); // MangaPin's field order
  assert.deepEqual([out.startTs, out.endTs, lib.meta.get('Aaaaaaaaa1').f.startTs, lib.meta.get('Aaaaaaaaa1').f.endTs], [now, now, now, now]);
});

test('the box finds a series\' chapter links fast in a big library, with the same answers', async () => {
  const { seriesChapters } = await import('../src/lib/tracker.js');
  const entries = new Map();
  const add = (e) => entries.set(e.id, e);
  for (let i = 0; i < 1500; i++) add({ id: 't' + i, siteId: 'thunder', slug: `series-${i}` });
  for (let i = 0; i < 1500; i++) add({ id: 'g' + i, siteId: 'manga.example.org', slug: `/read/series-${i}`, url: `https://manga.example.org/read/series-${i}` });
  add({ id: 'long', siteId: 'manga.example.org', slug: '/read/series-7-ragnarok', url: 'https://manga.example.org/read/series-7-ragnarok' });
  const lib = { entries };
  const own = Array.from({ length: 500 }, (_, i) => `https://en-thunderscans.com/series-1499-chapter-${i + 1}/`);
  const others = Array.from({ length: 1500 }, (_, i) => `https://en-thunderscans.com/unpinned-${i}-chapter-${i % 40}/`);
  const t = performance.now();
  const found = seriesChapters(lib, 'https://en-thunderscans.com/series-1499-chapter-3/', [...others, ...own]);
  assert.ok(performance.now() - t < 1500, `took ${Math.round(performance.now() - t)} ms`); // each link scanned every series of the site: 5 s and more
  assert.equal(found.length, 500);
  assert.deepEqual(found[0], { chap: 1, url: own[0] });
  // a link another series claims stays out: a longer path on the same site, and a second copy pinned first
  const g = ['https://manga.example.org/read/series-7/chapter-2', 'https://manga.example.org/read/series-7-ragnarok/chapter-60'];
  assert.deepEqual(seriesChapters(lib, 'https://manga.example.org/read/series-7/chapter-1', g).map((c) => c.chap), [2]);
  const dup = { entries: new Map([['a', { id: 'a', siteId: 'thunder', slug: 'kaiju' }], ['b', { id: 'b', siteId: 'thunder', slug: 'kaiju' }]]) };
  assert.equal(seriesChapters(dup, 'https://en-thunderscans.com/kaiju-chapter-1/', ['https://en-thunderscans.com/kaiju-chapter-2/']).length, 1);
});

test('a restore beats a delete stamped while the clock ran a day ahead', async () => {
  const { exportBackup } = await import('../src/lib/library.js');
  const { mergeLibraries } = await import('../src/lib/merge.js');
  const now = Date.UTC(2026, 11, 21, 12);
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'asura', slug: 'x-series', name: 'X', folder: 1, tags: [], id: 'Xxxxxxxxx1' }, now - 9e6);
  const backup = exportBackup(lib, () => undefined, now - 8e6);
  const ahead = emptyLibrary(); // the device that deleted it, its clock a day ahead (sync refused it until fixed)
  addEntry(ahead, { siteId: 'asura', slug: 'x-series', name: 'X', folder: 1, tags: [], id: 'Xxxxxxxxx1' }, now - 9e6);
  deleteEntry(ahead, 'Xxxxxxxxx1', now + 86400e3);
  const pulled = mergeLibraries(ahead, lib); // this device got the delete
  assert.equal(pulled.entries.has('Xxxxxxxxx1'), false);
  const plan = planImport(pulled, new Set(), backup, 'replace', now);
  assert.equal(plan.summary.restored.length, 1);
  assert.ok(mergeLibraries(ahead, plan.lib).entries.has('Xxxxxxxxx1'), 'still restored after the next sync');
});

test('a MangaPin entry Shiori can\'t read is left out, and the dry run says so', () => {
  const mk = (id, extra = {}) => ({ id, siteId: 'arena', slug: `s-${id}`, name: `N ${id}`, ts: 1000, folder: 1, tags: [], ...extra });
  const text = JSON.stringify({ version: 1, imgs: {}, entries: [mk('Aaaaaaaaa1'), mk('Aaaaaaaaa2', { name: null }), mk('Aaaaaaaaa3', { siteId: null }), mk('Aaaaaaaaa4')] });
  const { summary } = planImport(emptyLibrary(), new Set(), text, 'merge', 2000, 'mangapin');
  assert.equal(summary.fileEntries, 2);
  assert.equal(summary.dropped, 2);
  assert.equal(summary.problems.filter((p) => /left out/.test(p)).length, 2);
});

test('a shared backup can\'t move a site to a look-alike domain, nor date its choices in the far future', async () => {
  const { exportBackup } = await import('../src/lib/library.js');
  const now = Date.UTC(2026, 11, 21, 12);
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'asura', slug: 'x-series', name: 'X', folder: 1, tags: [], id: 'Xxxxxxxxx1' }, now - 9e6);
  lib.sites = { comix: { host: 'comix.evil', ts: 8e15 }, thunder: { host: 'en-thunderscans.com', ts: now - 5 } };
  lib.seen = { 'asura|other': { chap: 3, ts: 8e15 } };
  lib.labels = { folder: { 1: { name: 'Hacked', ts: 8e15 } } };
  const backup = exportBackup(lib, () => undefined, now);
  for (const mode of ['merge', 'replace']) {
    const got = planImport(emptyLibrary(), new Set(), backup, mode, now).lib;
    assert.equal(got.sites.comix, undefined, mode);
    assert.deepEqual(got.sites.thunder, { host: 'en-thunderscans.com', ts: now - 5 }, mode); // its own domain stays
    assert.equal(got.seen['asura|other'].ts, now, mode);
    assert.equal(got.labels.folder[1].ts, now, mode);
  }
  // a MangaNato domain (all of them start with www.) is one of its own
  const nato = emptyLibrary();
  nato.sites = { manganato: { host: 'www.natomanga.com', ts: now - 5 } };
  for (const mode of ['merge', 'replace']) {
    assert.deepEqual(planImport(emptyLibrary(), new Set(), exportBackup(nato, () => undefined, now), mode, now).lib.sites.manganato, { host: 'www.natomanga.com', ts: now - 5 }, mode);
  }
});

test('a shared backup can\'t fix a series\' progress or folder for good: what you do after the import wins', async () => {
  const { exportBackup, mergeLibraries } = { ...(await import('../src/lib/library.js')), ...(await import('../src/lib/merge.js')) };
  const now = Date.UTC(2026, 11, 21, 12), future = 9e15;
  const mine = emptyLibrary();
  addEntry(mine, { siteId: 'asura', slug: 'x-series', name: 'X', folder: 1, tags: [], id: 'Xxxxxxxxx1' }, now - 9e6);
  setProgress(mine, 'Xxxxxxxxx1', 50, { manual: true, now: now - 9e6 });
  const theirs = emptyLibrary(); // the same series under a smaller id: it folds into yours
  addEntry(theirs, { siteId: 'asura', slug: 'x-series', name: 'X', folder: 3, tags: [], id: 'AAAAAAAAAA' }, now - 9e6);
  theirs.entries.set('AAAAAAAAAA', { ...theirs.entries.get('AAAAAAAAAA'), progress: { chap: 3, ts: future } });
  theirs.meta.set('AAAAAAAAAA', { r: future, pm: future, f: { folder: future }, pf: [{ chap: 2, ts: future }] });
  theirs.tombs.set('Ggggggggg1', future);
  const backup = exportBackup(theirs, () => undefined, now);
  for (const mode of ['merge', 'replace']) {
    const lib = planImport(mine, new Set(), backup, mode, now).lib;
    const [id] = lib.entries.keys();
    // after the import: you read on, correct the chapter and move the series back
    const later = { now: now + 1000 };
    setProgress(lib, id, 60, { manual: true, ...later });
    editEntry(lib, id, { folder: 1 }, later.now);
    // a sync with a device that still has the imported copy: yours stays
    const synced = mergeLibraries(lib, planImport(emptyLibrary(), new Set(), backup, 'replace', now).lib);
    const e = synced.entries.get(id);
    assert.deepEqual([e.progress.chap, e.folder], [60, 1], mode);
    assert.ok(!(synced.tombs.get('Ggggggggg1') > now), mode);
  }
});

test('a cover that is not one (a key like "constructor", bad base64) shows no image instead of breaking the page', async () => {
  const { coverUrl } = await import('../src/ui/dom.js');
  assert.equal(coverUrl('constructor', ({}).constructor), null);
  assert.equal(coverUrl('local:1:x.webp', '%%% not base64'), null);
  assert.match(coverUrl('local:3:y.webp', btoa('abc')), /^blob:/);
});

test('a request the background could not finish (the browser stopped it) says to try again, not the browser\'s internals', async () => {
  globalThis.chrome = { runtime: { sendMessage: async () => { throw new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received'); } } };
  try {
    const { send } = await import('../src/ui/dom.js?interrupted'); // (its own copy: dom.js reads the browser API when it loads)
    await assert.rejects(send('checkReleases'), /^Error: Interrupted: try again\.$/);
  } finally { delete globalThis.chrome; }
});

test('a page that sets a huge address of its own (replaceState) can\'t freeze the background', async () => {
  // the chapter-tail pattern takes the square of the length: 128 KB of "-ch1" took ~3 s here, 2 MB ~11 min
  const huge = 'https://evil.example/' + '-ch1'.repeat(32000) + '/x';
  const t0 = performance.now();
  assert.equal(seriesOf(huge), null);
  assert.ok(performance.now() - t0 < 500, `took ${Math.round(performance.now() - t0)} ms`);
  // a long real address (a title in Japanese, percent-encoded) is still a series and its chapter
  const s = seriesOf(`https://example.com/manga/${encodeURIComponent('進撃の巨人'.repeat(25))}/chapter-12/`);
  assert.equal(s.chap, 12);
  assert.ok(s.slug.startsWith('/manga/%E9%80%B2'));
  // on a site whose chapter addresses need the series to parse (Arena), each pinned series parsed it again
  const lib = emptyLibrary();
  for (let i = 0; i < 200; i++) addEntry(lib, { siteId: 'arena', slug: `some-series-title-${i}`, name: 'x', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1, id: `Arena${String(i).padStart(5, '0')}` }, 1);
  const t1 = performance.now();
  assert.deepEqual(locate(lib, 'https://arenascan.com/' + '-ch1'.repeat(256000)), { entry: null, match: null });
  assert.ok(performance.now() - t1 < 500, `took ${Math.round(performance.now() - t1)} ms`); // was ~1.5 s per address
  assert.equal(locate(lib, 'https://arenascan.com/some-series-title-7-12/').entry.id, 'Arena00007');
  // on a site Shiori knows too: such an address is not remembered (it syncs)
  const seen = {}, { noteSeen, genericPage, seriesChapters } = await import('../src/lib/tracker.js');
  assert.equal(noteSeen(seen, `https://arenascan.com/${'x'.repeat(1e6)}-chapter-1/`), false);
  assert.deepEqual(seen, {});
  // thousands of links just short enough (11 s each before); a real page's 5,000 chapters are all read
  const long = Array.from({ length: 5000 }, (_, i) => `https://ads.example/manga/story${i}${'-ch1'.repeat(505)}/x`), at = 'https://ads.example/manga/story/chapter-3', t2 = performance.now();
  genericPage(at, { links: long, text: 'read manga online' });
  seriesChapters(lib, at, long);
  assert.ok(performance.now() - t2 < 5000, 'made-up links');
  const real = (n) => `https://ads.example/manga/${encodeURIComponent('進撃の巨人'.repeat(5))}/chapter-${n}/`;
  assert.equal(seriesChapters(lib, real(3), Array.from({ length: 5000 }, (_, i) => real(i + 1))).length, 5000);
});

test('the reading box names only generic fonts: a page\'s own fonts apply in it, and would learn the names it draws', () => {
  // a page that defines "Segoe UI" (or any named family) per character sees which characters the box draws
  const src = readFileSync(new URL('../src/lib/page-indicator.js', import.meta.url), 'utf8');
  const GENERIC = new Set(['system-ui', 'sans-serif', 'serif', 'monospace', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math']);
  const decls = [...src.matchAll(/font(?:-family)?\s*:\s*([^;}]+)/g)].map((m) => m[1].trim()).filter((v) => v !== 'inherit');
  assert.ok(decls.length >= 1);
  for (const v of decls) {
    const families = v.replace(/^.*?\d+(?:\.\d+)?px(?:\/[\d.]+)?\s+/, '').split(',').map((f) => f.trim());
    for (const f of families) assert.ok(GENERIC.has(f), `the box names the font ${f}`);
  }
});

test('the home-network names routers and hosts files use are local too (a crafted import can\'t send checks to them)', async () => {
  const { privateUrl } = await import('../src/lib/cover.js');
  const { canCheck } = await import('../src/lib/releases.js');
  for (const h of ['localhost.localdomain', 'localhost4.localdomain4', 'pc.localdomain', 'router.home', 'bthub.home', 'speedport.ip',
    'wiki.intranet', 'files.corp', 'nas.private', 'myfritz.box', 'nas.fritz.box', 'fritz.box']) {
    assert.equal(privateUrl(`http://${h}:8080/manga/x/`), true, h);
    assert.equal(canCheck({ siteId: h, slug: '/manga/x', url: `http://${h}:8080/manga/x/`, folder: 1 }), false, h);
  }
  // .box, .homes and .co are public: sites there are still checked
  for (const h of ['manga.box', 'reader.homes', 'scans.co']) assert.equal(privateUrl(`https://${h}/x`), false, h);
});

test('a reader that puts its page in the address (MangaDex /chapter/<id>/N, a #page) reads one chapter: its 5 s don\'t start again', async () => {
  const { readingKey } = await import('../src/lib/tracker.js');
  const dex = 'https://mangadex.org/chapter/9f8e7d6c-0000-4000-8000-00000000000b';
  assert.equal(readingKey(`${dex}/1`), readingKey(`${dex}/7`));
  assert.equal(readingKey(`${dex}/1`), readingKey(dex));
  assert.notEqual(readingKey(`${dex}/1`), readingKey('https://mangadex.org/chapter/9f8e7d6c-0000-4000-8000-00000000000c/1'));
  const asura = 'https://asurascans.com/comics/e2e-flip-1234abcd/chapter/6';
  assert.equal(readingKey(asura), readingKey(`${asura}#page-3`));
  assert.notEqual(readingKey(asura), readingKey('https://asurascans.com/comics/e2e-flip-1234abcd/chapter/7'));
  assert.notEqual(readingKey(asura), readingKey('https://asurascans.com/comics/other-1234abcd/chapter/6'));
  assert.notEqual(readingKey('https://arenascan.com/a-series-chapter-13/'), readingKey('https://arenascan.com/a-series-chapter-14/'));
  // a site Shiori doesn't know: only the #hash is left out
  assert.equal(readingKey('https://x.example/read/x/chapter-5#p2'), readingKey('https://x.example/read/x/chapter-5'));
  assert.notEqual(readingKey('https://x.example/read/x/chapter-5?page=2'), readingKey('https://x.example/read/x/chapter-5'));
});

test('a site Shiori doesn\'t know: the chapter number is the chapter part\'s, not that of a series named "ch-3-boys"', () => {
  const at = (p) => { const s = seriesOf(`https://x.example${p}`); return [s.slug, s.chap]; };
  assert.deepEqual(at('/manga/ch-3-boys/chapter-5/'), ['/manga/ch-3-boys', 5]); // was chapter 3
  assert.deepEqual(at('/manga/episode-0-reboot/chapter-7/'), ['/manga/episode-0-reboot', 7]); // was 0
  assert.deepEqual(at('/manga/re-life-chapter-2-volume/chapter-41/'), ['/manga/re-life-chapter-2-volume', 41]); // was 2
  assert.deepEqual(at('/manga/solo-leveling/chapter-13/'), ['/manga/solo-leveling', 13]);
  assert.deepEqual(at('/manga/x/chapter-5/page-2'), ['/manga/x', 5]); // a page of the chapter
  assert.deepEqual(at('/manga/chapter-2-life'), ['/manga/chapter-2-life', null]); // a title, not chapter 2 of the list
  assert.equal(seriesOf('https://x.example/manga/chapter-2'), null);
});

test('a site Shiori doesn\'t know: Pin on a reader page finds the series, not that chapter or its volume', () => {
  const at = (p) => { const s = seriesOf(`https://x.example${p}`); return [s.slug, s.chap]; };
  assert.deepEqual(at('/en/romance/lore/episode-5/viewer'), ['/en/romance/lore', 5]);
  assert.deepEqual(at('/en/fantasy/tower-of-god/season-3-ep-200/viewer'), ['/en/fantasy/tower-of-god', 200]);
  assert.deepEqual(at('/manga/title-x/chapter-5/p/2/'), ['/manga/title-x', 5]);
  assert.deepEqual(at('/manga/title-y/volume-2/chapter-12/'), ['/manga/title-y', 12]);
  assert.deepEqual(at('/manga/title-y/vol-02/chapter-12.5/'), ['/manga/title-y', 12.5]);
  // not a volume or a chapter: part of a name, or a season (its chapters may start again at 1)
  assert.deepEqual(at('/manga/title-volume-2/chapter-12/'), ['/manga/title-volume-2', 12]);
  assert.deepEqual(at('/manga/title-z/season-2/chapter-1/'), ['/manga/title-z/season-2', 1]);
  assert.deepEqual(at('/manga/hi-tech-3/viewer'), ['/manga/hi-tech-3/viewer', null]);
  // the same on a site it knows
  const { matchUrl } = adapters;
  assert.deepEqual(['5', '5-5'].map((n) => { const m = matchUrl(`https://www.mangaread.org/manga/title-x/chapter-${n}/p/2/`); return [m?.slug, m?.chap, m?.chapSlug]; }), [['title-x', 5, 'chapter-5'], ['title-x', 5.5, 'chapter-5-5']]);
});

test('Thunderscans, Arena, King of Shojo: a last chapter "…-chapter-120-end", and one whose address names no series, are in the list', async () => {
  const { fetchChapters, applyChapters } = await import('../src/lib/releases.js');
  const { matchUrl } = adapters;
  const real = readFileSync(new URL('./fixtures/sites/thunder-series.html', import.meta.url), 'utf8'); // lists ch 23 as /chapter-23/
  const e = { id: 'ThunderSe1', siteId: 'thunder', slug: '0086250808-i-got-the-weakest-class-dragon-tamer', name: 'x', progress: { chap: 22, ts: 5 }, ts: 5 };
  const got = await fetchChapters(e, async () => real);
  const next = applyChapters(e, got.chapters, 9, got).next;
  assert.deepEqual([next.chap, next.slug, adapters.chapterUrl(e, next)], [23, 'chapter-23', 'https://en-thunderscans.com/chapter-23/']);
  // that page is recognised as the series' next chapter, and still once it is read
  const { locate, trackVisit, farRead } = await import('../src/lib/tracker.js');
  const lib = emptyLibrary();
  lib.entries.set(e.id, { ...e, next }); lib.order.push(e.id);
  assert.equal(farRead(lib, 'https://en-thunderscans.com/chapter-23/'), null);
  assert.equal(trackVisit(lib, 'https://en-thunderscans.com/chapter-23/', 10), e.id);
  assert.deepEqual([lib.entries.get(e.id).progress.chap, locate(lib, 'https://en-thunderscans.com/chapter-23/').match.chap], [23, 23]);
  assert.equal(locate(lib, 'https://en-thunderscans.com/chapter-24/').entry, null);
  for (const [siteId, host, base] of [['arena', 'arenascan.com', 'manga'], ['kingofshojo', 'kingofshojo.com', 'manga'], ['thunder', 'en-thunderscans.com', 'comics']]) {
    const html = [119, '120-end'].map((n) => `<li data-num="${parseInt(n, 10)}"><a href="https://${host}/solo-max-chapter-${n}/">x</a></li>`).join('') + `<li data-num="7"><a href="https://elsewhere.example/solo-7/">ad</a></li><li data-num="8"><a href="/${base}/solo-max/">x</a></li>`;
    const list = (await fetchChapters({ siteId, slug: 'solo-max' }, async () => html)).chapters;
    assert.deepEqual(list.map((c) => [c.chap, c.slug]), [[119, 'solo-max-chapter-119'], [120, 'solo-max-chapter-120-end']], siteId);
    const m = (p) => { const x = matchUrl(`https://${host}/${p}/`); return x && [x.slug, x.chap]; };
    assert.deepEqual(m('solo-max-chapter-120-end'), ['solo-max', 120]);
    assert.deepEqual(m('re-life-chapter-2-volume-chapter-41'), ['re-life-chapter-2-volume', 41]);
  }
});

test('a chapter number in a title is not taken from inside a word ("Night Watch 2 - Chapter 14" is 14)', () => {
  const id = '01J76XZ1Q2ABCDEFGHJKMNPQRS', slug = '01J76XYCERXE60T7FKXVCCAQ0H';
  const chap = (title) => adapters.chaptersOnPage(`https://weebcentral.com/chapters/${id}`, { title, links: [[`https://weebcentral.com/series/${slug}/x`, 'x']] })[0]?.chap;
  assert.deepEqual(['Night Watch 2 - Chapter 14 | Weeb Central', 'Step 3 Chapter 7', 'Chapter 7 | Step 3', 'Vol.2Ch.5', 'Ch. 12.5'].map(chap), [14, 7, 7, 5, 12.5]);
});

test('a moved site\'s page writes a name with an apostrophe or "&" as React does: it still shows that series', async () => {
  const { showsSeries } = await import('../src/lib/sitehealth.js');
  // Hell's as Hell&#x27;s in the HTML, & as \u0026amp; in the page's data (the saved Comix page escapes them so)
  const page = '<h1>Hell&#x27;s Paradise</h1><script>self.__next_f.push([1,"{\\"name\\":\\"Dungeons \\u0026amp; Artifacts\\"}"])</script>';
  assert.equal(showsSeries(page, { name: "Hell's Paradise" }), true);
  assert.equal(showsSeries(page, { name: 'Dungeons & Artifacts' }), true);
  assert.equal(showsSeries(page, { name: 'Other Series' }), false);
  assert.match(readFileSync(new URL('./fixtures/sites/comix-series.html', import.meta.url), 'utf8'), /\\u0026#039;/);
});

test('a site\'s list of series (/manga/, /series, /en/) is no series: it would take over every one under it (Pin, Add series, CSV)', () => {
  for (const u of ['https://m.example/manga/', 'https://m.example/series', 'https://m.example/comics/', 'https://m.example/en/', 'https://m.example/pt-br/', 'https://m.example/read/', 'https://m.example/manga/chapter-5', 'https://m.example/en/manga/', 'https://m.example/pt-br/series']) assert.equal(seriesOf(u), null, u);
  const slugs = ['https://m.example/manga/solo-leveling/', 'https://m.example/solo-leveling/', 'https://m.example/read/solo-leveling-chapter-3', 'https://m.example/manga/x/chapter-2', 'https://m.example/a-portrait-of-pride-chapter-22/', 'https://m.example/op/chapter-1000', 'https://m.example/en/manga/x/', 'https://m.example/english/'].map((u) => seriesOf(u)?.slug);
  assert.deepEqual(slugs, ['/manga/solo-leveling', '/solo-leveling', '/read/solo-leveling', '/manga/x', '/a-portrait-of-pride', '/op', '/en/manga/x', '/english']);
});

test('Add series on a site Shiori doesn\'t know: a series page whose chapters live elsewhere under its name is that series (MangaThemesia: /x-chapter-3/)', async () => {
  const { chapterSeries } = await import('../src/lib/tracker.js');
  const at = (file, host) => { // a saved page of a built-in site, moved to a host Shiori doesn't know
    const raw = readFileSync(join(FIXTURES, 'sites', file), 'utf8').split(host).join('mirror.example');
    const url = (/Source: (\S+)/.exec(raw) || /<link rel="canonical" href="([^"]+)"/.exec(raw))[1];
    return chapterSeries(seriesOf(url), raw, url);
  };
  assert.equal(at('arena-series.html', 'arenascan.com'), '/a-portrait-of-pride');
  assert.equal(at('kingofshojo-series.html', 'kingofshojo.com'), '/anyone-can-see-its-a-beast');
  assert.equal(at('rolia-series.html', 'roliascan.com'), '/read/goblin-corporation');
  assert.equal(at('mangareadorg-series.html', 'www.mangaread.org'), '/manga/a-i-doctor', 'chapters under its path: as pasted');
  assert.equal(at('vortex-series.html', 'vortexscans.org'), '/series/a-space-marine-got-a-status-window');
  // and its release checks ask that page, where its chapters are listed (not /a-portrait-of-pride, which isn't one)
  const { fetchChapters } = await import('../src/lib/releases.js');
  const raw = readFileSync(join(FIXTURES, 'sites/arena-series.html'), 'utf8').split('arenascan.com').join('mirror.example');
  const page = 'https://mirror.example/manga/a-portrait-of-pride/', asked = [];
  const check = (e) => fetchChapters(e, async (req) => { asked.push(req.url); return req.url === page ? raw : '<title>Not found</title>'; });
  const added = { id: 'a', siteId: 'mirror.example', slug: '/a-portrait-of-pride', url: page };
  assert.equal(Math.max(...(await check(added)).chapters.map((c) => c.chap)), 22);
  await check({ ...added, url: 'https://mirror.example/a-portrait-of-pride' }); // pinned from a chapter: as before
  await check({ ...added, url: 'https://mirror.example/a-portrait-of-pride-chapter-22/' }); // a chapter's address: as before
  assert.deepEqual(asked, [page, 'https://mirror.example/a-portrait-of-pride', 'https://mirror.example/a-portrait-of-pride']);
});

test('a series with an accented address whose chapters live elsewhere under its name: reading counts, and its checks find them', async () => {
  const { trackVisit } = await import('../src/lib/tracker.js');
  const { fetchChapters } = await import('../src/lib/releases.js');
  for (const [mine, link] of [['caf%C3%A9-love', 'caf%C3%A9-love'], ['caf%c3%a9-love', 'caf%C3%A9-love'], ['100%-love', '100%-love']]) { // (a page may write %c3; "100%" is no code)
    const page = `https://mirror.example/manga/${mine}/`;
    const e = { id: 'AAAAAAAAAA', siteId: 'mirror.example', slug: `/${mine}`, url: page, name: 'Café Love', cLang: 'en', folder: 1, tags: [], ts: 1, createTs: 1 };
    const { chapters } = await fetchChapters(e, async () => `<a href="/${link}-chapter-2/">2</a><a href="/${link}-chapter-1/">1</a><a href="/${link}-story-chapter-9/">another series</a>`);
    assert.deepEqual(chapters.map((c) => c.chap), [2, 1], mine);
    const lib = emptyLibrary();
    addEntry(lib, e);
    assert.equal(trackVisit(lib, `https://mirror.example/${link}-chapter-1/`, 5), 'AAAAAAAAAA', mine);
    assert.equal(lib.entries.get('AAAAAAAAAA').progress.chap, 1);
  }
});

test('site moves: a new domain is tried with the series you read most recently, not the first ones you pinned (gone from the site)', async () => {
  const { findDomains, verified } = await import('../src/lib/sitehealth.js');
  const at = (id, slug, name, ts) => ({ id, siteId: 'comix', slug, name, ...(ts ? { progress: { chap: 3, ts } } : {}) });
  // pinned first, read long ago, since removed by the site (DMCA); then the ones you read
  const entries = [at('a', 'r0k1-old-one', 'Old One', 10), at('b', 'x9a2-old-two', 'Old Two'), at('c', 'q7c3-live-one', 'Live One', 3e9), at('d', 'w1e4-live-two', 'Live Two', 4e9), at('e', 'k2m8-live-three', 'Live Three', 5e9)];
  const fetchText = async ({ url }) => {
    const e = entries.find((x) => new URL(url).pathname.endsWith(x.slug));
    if (new URL(url).hostname === 'comix.new' && e && /^Live/.test(e.name)) return `<title>${e.name} - Comix</title>`;
    throw Object.assign(new Error('not here'), { kind: 'missing' });
  };
  const f = (await findDomains('comix', { entries, listed: ['comix.new'], fetchText, now: () => 5 })).find((x) => x.host === 'comix.new');
  assert.deepEqual([f.checked, f.of], [3, 3]);
  assert.equal(verified(f.checked, f.of), true);
});

test('site icons: a page that lists hundreds of icons gets the 4 best asked, then /favicon.ico', async () => {
  const { iconLinks } = await import('../src/lib/sitehealth.js');
  const html = Array.from({ length: 300 }, (_, i) => `<link rel="icon" href="https://victim.example/expensive?n=${i}" sizes="${i}x${i}">`).join('');
  assert.deepEqual(iconLinks(html, 'https://comix.ws/'), [299, 298, 297, 296].map((i) => `https://victim.example/expensive?n=${i}`).concat('https://comix.ws/favicon.ico'));
});

test('a cover with no length is read only up to the 15 MB limit, not downloaded whole first', async () => {
  const { fetchImage } = await import('../src/lib/cover.js');
  let pulled = 0;
  const body = () => new ReadableStream({ pull(c) { if (++pulled > 40) c.close(); else c.enqueue(new Uint8Array(1024 * 1024)); } }); // 40 MB, no Content-Length
  await assert.rejects(fetchImage('https://cdn.example/a.webp', { fetchImpl: async () => new Response(body(), { headers: { 'content-type': 'image/webp' } }) }), /too large/);
  assert.ok(pulled <= 17, `stopped at the limit (${pulled} MB read)`);
  const small = await fetchImage('https://cdn.example/b.webp', { fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp' } }) });
  assert.deepEqual([small.size, small.type, [...new Uint8Array(await small.arrayBuffer())]], [3, 'image/webp', [1, 2, 3]]);
});

test('keep one of the same title: last read is the newest day you read one of them, not today; the chapter holds against a correction on either computer', async () => {
  const { keepOne } = await import('../src/lib/library.js');
  for (const correct of [false, true]) {
    const dav = server(), a = new Store(new MemoryArea()), b = new Store(new MemoryArea()), lib = emptyLibrary();
    addEntry(lib, { siteId: 'arena', slug: 'twice', name: 'Twice', progress: { chap: 40, ts: 900 }, ts: 900, id: 'KeepArena1' });
    addEntry(lib, { siteId: 'vortex', slug: 'twice', name: 'Twice', progress: { chap: 20, ts: 500 }, ts: 500, id: 'KeepVortex' });
    if (correct) setProgress(lib, 'KeepArena1', 5, { manual: true, now: 1000 }); else lib.entries.get('KeepArena1').progress = { chap: 5, ts: 300 };
    await a.saveLibrary(lib);
    await syncOnce({ store: a, dav: dav() }); await syncOnce({ store: b, dav: dav() });
    const la = await a.loadLibrary(); keepOne(la, 'KeepArena1', { KeepArena1: 'Twice', KeepVortex: 'Twice' }); await a.saveLibrary(la);
    await syncOnce({ store: a, dav: dav() }); await syncOnce({ store: b, dav: dav() }); await syncOnce({ store: a, dav: dav() });
    for (const s of [a, b]) assert.deepEqual((({ chap, ts }) => ({ chap, ts }))((await s.loadLibrary()).entries.get('KeepArena1').progress), { chap: 20, ts: correct ? 1000 : 500 });
  }
});

test('one absurd tag or name from an imported file does not freeze Search or Duplicates', () => {
  const t = performance.now();
  tagSearch('drama')('a '.repeat(50_000));
  sameTitles([{ id: 'a', name: '\u0327\u0301'.repeat(50_000) }, { id: 'b', name: 'x' }]);
  maybeSame(['x', 'y', 'xy'].map((c) => ({ id: c, name: c.repeat(50_000) })).concat(['p', 'q'].map((c) => ({ id: c, name: `${c} `.repeat(50_000) }))));
  assert.ok(performance.now() - t < 500, `${Math.round(performance.now() - t)} ms`);
});

test('a MangaPin file that writes a series\' address another way still means the series you have: Replace keeps your reading, Merge adds no second one', () => {
  const NOW = Date.now(), old = NOW - 9e8;
  const forms = [ // [yours, the file's]
    [['manganato', 'solo-max'], ['www.manganato.gg', '/manga/solo-max']],
    [['foo.example', '/manga/solo-max'], ['foo.example', '/manga/solo-max/']],
    [['foo.example', '/manga/solo-max'], ['foo.example', 'https://foo.example/manga/solo-max']],
    [['foo.example', '/manga/solo-max'], ['www.foo.example', '/manga/solo-max']],
    [['foo.example', '/manga/caf%C3%A9'], ['foo.example', '/manga/café']],
  ];
  for (const [[siteId, slug], [fSite, fSlug]] of forms) for (const mode of ['merge', 'replace']) {
    const lib = emptyLibrary();
    addEntry(lib, { siteId, slug, name: 'Solo Max', folder: 1, tags: [], cLang: 'en', score: 9, ts: NOW - 1e6, createTs: old, id: 'ShioriOwn1', progress: { chap: 50, ts: NOW - 1e6 } }, NOW - 1e6);
    const text = JSON.stringify({ version: 1, entries: [{ siteId: fSite, slug: fSlug, name: 'Solo Max', folder: 1, tags: [], cLang: 'en', ts: old, createTs: old, id: 'MangaPin01', progress: { chap: 20, ts: old } }], covers: {} });
    const { lib: out, summary } = planImport(lib, new Set(), text, mode, NOW, 'mangapin');
    const at = `${mode}: ${fSite} ${fSlug}`;
    assert.deepEqual([...out.entries.values()].map((e) => [e.siteId, e.slug, e.progress.chap, e.score]), [[siteId, slug, 50, 9]], at);
    assert.deepEqual([summary.added.length, summary.removed.length], [0, 0], at);
  }
});

test('Delete and Restore keep a chapter you set back and a score you cleared, also when an older backup is imported', async () => {
  const NOW = Date.now(), lib = emptyLibrary();
  addEntry(lib, { siteId: 'mangadex', slug: 'x1', name: 'X', folder: 1, tags: [], cLang: 'en', score: 3, ts: NOW - 9e6, createTs: NOW - 9e6, id: 'SetBack001', progress: { chap: 50, ts: NOW - 9e6 } }, NOW - 9e6);
  const { exportBackup, trashEntry, restoreEntry } = await import('../src/lib/library.js');
  const backup = exportBackup(lib, () => undefined, NOW - 8e6);
  setProgress(lib, 'SetBack001', 10, { manual: true, now: NOW - 7e6 });
  editEntry(lib, 'SetBack001', { score: undefined }, NOW - 7e6);
  trashEntry(lib, 'SetBack001', NOW - 6e6);
  restoreEntry(lib, 'SetBack001', NOW - 5e6);
  for (const mode of ['merge', 'replace']) {
    const out = planImport(lib, new Set(), backup, mode, NOW, 'shiori').lib;
    assert.deepEqual([...out.entries.values()].map((e) => [e.progress.chap, e.score]), [[10, undefined]], mode);
  }
});

test('a WebDAV listing that never closes its tags is read in one pass; a normal one with any prefix still is', async () => {
  const { parseMultistatus } = await import('../src/lib/webdav.js');
  const url = 'https://cloud.example/dav/Shiori/';
  const ok = parseMultistatus('<x><D:response a="1"><D:href>/dav/Shiori/a%20b.json</D:href><D:propstat><D:prop><D:getetag/><D:resourcetype/></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat><D:propstat><D:prop><D:getetag>&quot;e1&quot;</D:getetag><D:getcontentlength>12</D:getcontentlength><D:resourcetype/></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response><response><href>/dav/Shiori/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response></x>', url);
  assert.deepEqual(ok.map(({ name, etag, size, dir, self }) => [name, etag, size, dir, self]), [['a b.json', '"e1"', 12, false, false], ['Shiori', null, null, true, true]]);
  const t0 = performance.now();
  for (const bad of ['<response ', '<response>', '<response><href>', '<d:response><d:propstat>']) assert.deepEqual(parseMultistatus(bad.repeat(5e4), url), []);
  parseMultistatus(`<response><href>/dav/x</href>${'<propstat><getetag>'.repeat(3e4)}</response>`, url);
  assert.ok(performance.now() - t0 < 3000, 'not the minutes it took');
});

test('the background says its own version, the one of the manifest: pages reload Shiori when Chrome runs an older one on, once', async () => {
  const { version } = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(/^const VERSION = '([^']+)'/m.exec(readFileSync(new URL('../src/background.js', import.meta.url), 'utf8'))?.[1], version);
  const src = /export (function finishUpdate[\s\S]*?\n})/.exec(readFileSync(new URL('../src/ui/dom.js', import.meta.url), 'utf8'))[1];
  let reloads = 0; const kept = new Map();
  const localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const finishUpdate = new Function('api', 'localStorage', `return ${src}`)({ runtime: { getManifest: () => ({ version }), reload: () => { reloads++; } } }, localStorage);
  finishUpdate({ version }); assert.equal(reloads, 0);
  finishUpdate({}); assert.equal(reloads, 1, 'a background from before 0.8.1');
  finishUpdate({}); assert.equal(reloads, 1, 'not again and again');
  finishUpdate({ version }); finishUpdate({ version: '0.8.9' }); assert.equal(reloads, 2, 'the next time it happens');
});

test('a MangaPin file that lost a cover, or never had one, leaves the one you have; its own picture still replaces it', () => {
  const lib = emptyLibrary(), good = 'local:900:a94208ae5fc72af361883bf2c4991fcc.webp', theirs = 'local:3:5289df737df57326fcdd22597afb1fac.webp';
  const e = { siteId: 'arena', slug: 'solo', name: 'Solo', img: good, progress: { chap: 10, ts: 100 }, folder: 1, tags: [], ts: 100, createTs: 100, id: 'AAAAAAAAA1' };
  addEntry(lib, e, 100);
  for (const mode of ['merge', 'replace']) for (const [img, imgs, want] of [['local:812:0123456789abcdef0123456789abcdef.webp', {}, good], [undefined, {}, good], [theirs, { [theirs]: 'AQID' }, theirs]]) {
    const { lib: out } = planImport(lib, new Set([good]), JSON.stringify({ version: 1, entries: [{ ...e, id: 'BBBBBBBBB1', img, ts: 200 }], imgs }), mode, 300, 'mangapin');
    assert.deepEqual([...out.entries.values()].map((x) => x.img), [want], `${mode}, ${img}`);
  }
});

test('Replace with a backup: a series that waits in the trash comes back with what you read and edited since, not as the backup had it', async () => {
  const { exportBackup, trashEntry, setProgress: set } = await import('../src/lib/library.js');
  const NOW = Date.now(), T = NOW - 9e8, lib = emptyLibrary();
  addEntry(lib, { siteId: 'arena', slug: 'solo', name: 'Solo', progress: { chap: 10, ts: T }, folder: 1, tags: [], score: 3, ts: T, createTs: T, id: 'AAAAAAAAA1' }, T);
  const backup = exportBackup(lib, () => undefined, T + 1);
  set(lib, 'AAAAAAAAA1', 60, { now: T + 2e8 }); editEntry(lib, 'AAAAAAAAA1', { folder: 4, score: undefined }, T + 3e8);
  trashEntry(lib, 'AAAAAAAAA1', T + 4e8);
  const mangapin = JSON.stringify({ version: 1, entries: [{ ...JSON.parse(backup).library.entries[0], id: 'BBBBBBBBB1' }], imgs: {} }); // (new ids in each of its files)
  for (const [text, kind] of [[backup, 'shiori'], [mangapin, 'mangapin']]) {
    const { lib: out, summary } = planImport(lib, new Set(), text, 'replace', NOW, kind);
    assert.deepEqual([...out.entries.values()].map((e) => [e.progress.chap, e.folder, e.score]), [[60, 4, undefined]], kind);
    if (kind === 'shiori') assert.equal(summary.restored.length, 1);
  }
});

test('a backup from before Shiori knew a site is the series you have; a dry run counts only the covers it keeps', async () => {
  const { exportBackup } = await import('../src/lib/library.js');
  const NOW = Date.now(), T = NOW - 9e8, e = { name: 'Solo Max', folder: 1, tags: [], createTs: T };
  const old = emptyLibrary(), lib = emptyLibrary();
  addEntry(old, { ...e, siteId: 'www.manganato.gg', slug: '/manga/solo-max', progress: { chap: 20, ts: T }, ts: T, id: 'OldSerie01' }, T);
  addEntry(lib, { ...e, siteId: 'manganato', slug: 'solo-max', progress: { chap: 50, ts: NOW - 1e6 }, ts: NOW - 1e6, id: 'NewSerie01' }, NOW - 1e6);
  const backup = JSON.parse(exportBackup(old, () => undefined, T + 1));
  backup.covers = { 'local:3:5289df737df57326fcdd22597afb1fac.webp': 'AQID' }; // no series of it has this one
  for (const mode of ['merge', 'replace']) {
    const { lib: out, summary, covers } = planImport(lib, new Set(), JSON.stringify(backup), mode, NOW, 'shiori');
    assert.deepEqual([...out.entries.values()].map((x) => [x.siteId, x.slug, x.progress.chap]), [['manganato', 'solo-max', 50]], mode);
    assert.deepEqual([summary.added.length, summary.removed.length, summary.newCovers, covers.size], [0, 0, 0, 0], mode);
  }
});

test('an entry or a folder name no text can be made of (a crafted file) is left out: it stopped the library page on every synced computer', async () => {
  const { usableEntry } = await import('../src/lib/mangapin.js');
  const { mergeLabels } = await import('../src/lib/merge.js');
  const { freshNext } = await import('../src/lib/tracker.js');
  const e = { id: 'AAAAAAAAA1', siteId: 'arena', slug: 'solo', name: 'Solo' }, bad = JSON.parse('{"toString": 1}');
  assert.equal(usableEntry({ ...e, tags: ['Action'], progress: { chap: 3, ts: 1 } }), true);
  for (const more of [{ folder: bad }, { tags: [bad] }, { img: bad }, { next: { chap: 9, id: bad } }]) assert.equal(usableEntry({ ...e, ...more }), false, JSON.stringify(more));
  const labels = { folder: { 1: { name: 'Mine', ts: 5 }, 2: { name: bad, ts: 9 }, 3: null, 4: { name: '', ts: 5 } } };
  for (const m of [mergeLabels(labels, undefined), mergeLabels({ folder: { 1: { name: { x: 1 }, ts: 9 } } }, labels)]) assert.deepEqual(m, { folder: { 1: { name: 'Mine', ts: 5 }, 4: { name: '', ts: 5 } } });
  assert.equal(freshNext({ next: { chap: 1, ts: -5 } }), false, 'no chapter read, and a next one dated before any time');
});

test('a page can\'t freeze Shiori with the domains it names, nor stop the icons with a list of sizes', async () => {
  const { candidates, iconLinks } = await import('../src/lib/sitehealth.js');
  const hosts = Array.from({ length: 200_000 }, (_, i) => `https://comix.a${[...i.toString(26)].map((c) => String.fromCharCode(97 + parseInt(c, 26))).join('')}/`).join(' ');
  const t = performance.now();
  assert.equal(candidates('comix', { pages: [hosts] }).length, 6);
  assert.ok(performance.now() - t < 2000, `${Math.round(performance.now() - t)} ms`);
  assert.deepEqual(iconLinks(`<link rel="icon" sizes="${'1x1 '.repeat(300_000)}" href="/a.png">`, 'https://comix.ws/'), ['https://comix.ws/a.png', 'https://comix.ws/favicon.ico']);
});

test('a chapter noted by a computer whose clock ran a month ahead does not wipe the others you read before pinning', async () => {
  const { mergeSeen } = await import('../src/lib/merge.js');
  const now = Date.now(), mine = { 'arena|solo': { chap: 5, ts: now - 86400e3 }, 'arena|today': { chap: 1, ts: now + 60e3 } };
  for (const m of [mergeSeen(mine, { 'arena|ahead': { chap: 9, ts: now + 40 * 86400e3 } }), mergeSeen({ 'arena|ahead': { chap: 9, ts: now + 40 * 86400e3 } }, mine)]) assert.deepEqual(m, mine);
});

test('a site Shiori doesn\'t know, on http:// or a port of its own: its series page is asked for there, as its chapters are opened there', async () => {
  const { fetchChapters } = await import('../src/lib/releases.js');
  for (const origin of ['http://scans.example', 'https://scans.example:8443']) {
    const asked = [], e = { id: 'a', siteId: 'scans.example', slug: '/manga/x', url: `${origin}/manga/x` };
    const { chapters } = await fetchChapters(e, async ({ url }) => { asked.push(url); return '<a href="/manga/x/chapter-7">7</a>'; });
    assert.deepEqual([asked, chapters.map((c) => c.chap), adapters.seriesUrl(e)], [[`${origin}/manga/x`], [7], `${origin}/manga/x/`]);
  }
  assert.equal(adapters.seriesUrl({ siteId: 'scans.example', slug: '/manga/x', url: 'http://other.example/manga/x' }), 'https://scans.example/manga/x/');
});

test('a server address with a password in it is refused with the reason: it has a field of its own', () => {
  for (const url of ['https://me:secret@cloud.example/dav/', 'https://me@cloud.example/dav/']) assert.throws(() => new WebDav({ url, user: 'me', token: 't' }), (e) => /fields of their own/.test(e.message) && !e.message.includes('secret'));
});

test('a title with "Episode 1" or "Chapter 3" in it, on a site Shiori doesn\'t know, is a series where chapters are under its whole address', async () => {
  const { chapterSeries } = await import('../src/lib/tracker.js');
  const at = (path, ...links) => { const url = `https://toons.example${path}`; return chapterSeries(seriesOf(url), links.map((l) => `<a href="${l}">x</a><img src="${path}/ch-001.jpg">`).join(''), url); };
  const title = '/manga/umineko-episode-1-legend';
  assert.equal(at(title, `${title}/chapter-1`, `${title}/chapter-2`), title);
  assert.equal(at(`${title}/`, `${title}-chapter-2/`), title);
  assert.equal(at('/manga/umineko-episode-2', '/manga/umineko-episode-2/chapter-9'), '/manga/umineko-episode-2');
  // a chapter's own page is still a chapter: its links go to others of its series, its pictures may lie under it
  assert.equal(at('/manga/x/chapter-12-the-end', '/manga/x', '/manga/x/chapter-11', '/manga/x/chapter-13'), '/manga/x');
  assert.equal(at('/x-chapter-12', '/x-chapter-11/', '/x-chapter-13/', '/other-chapter-3/'), '/x');
});

test('an imported address of a built-in site is opened only where it is a series page there', () => {
  const { seriesUrl, coverSource } = adapters;
  for (const slug of ['/logout?all=1', 'https://comix.ws/logout?all=1']) assert.equal(seriesUrl({ siteId: 'comix', slug }), null, slug);
  assert.equal(seriesUrl({ siteId: 'comix', slug: '/title/1j7n-x' }), 'https://comix.ws/title/1j7n-x');
  assert.equal(coverSource({ siteId: 'arena', slug: 'x-1', url: 'https://arenascan.com/api/logout' }), seriesUrl({ siteId: 'arena', slug: 'x-1' }, { link: true }));
});

test('a site Shiori doesn\'t know: chapters outside the series\' own path are its chapters, only where it can be no other series', () => {
  const lib = emptyLibrary(), add = (id, slug, url) => addEntry(lib, { siteId: 'x.example', slug, url, name: id, folder: 1, tags: [], id }, 5);
  add('Solo000001', '/manga/solo'); add('Toon000001', '/en/romance/lore/list', 'https://x.example/en/romance/lore/list?title_no=95');
  const at = (p) => { const { entry, match } = locate(lib, `https://x.example${p}`); return [entry?.id, match?.chap]; };
  assert.deepEqual(at('/solo-chapter-6/'), ['Solo000001', 6]); // the MangaThemesia theme
  assert.deepEqual(at('/solo-leveling-chapter-6/'), [undefined, undefined]);
  assert.deepEqual(at('/solo-6/'), [undefined, undefined]);
  assert.deepEqual(at('/en/romance/lore/episode-3/viewer?title_no=95&episode_no=3'), ['Toon000001', 3]); // webtoons
  assert.deepEqual(at('/en/romance/lore/list?title_no=96'), [undefined, undefined]); // another series after the ?
  add('Solo000002', '/comics/solo');
  assert.deepEqual(at('/solo-chapter-6/'), [undefined, undefined], 'two could be it');
  assert.deepEqual(at('/comics/solo/chapter-6'), ['Solo000002', 6]);
  assert.deepEqual(at('/comics/solo/side-story-chapter-9'), ['Solo000002', undefined], 'a side story has numbers of its own');
});

test('release checks on a site Shiori doesn\'t know: its own chapter before a season\'s of the same number, the ? kept; ports, // and letters beyond ASCII are read', async () => {
  const { genericChapterLinks, fetchChapters } = await import('../src/lib/releases.js');
  const e = { siteId: 'x.example', slug: '/manga/solo', id: 'Solo000001' };
  const got = genericChapterLinks(e, '<a href="/manga/solo/season-2-chapter-5"></a><a href="/manga/solo/chapter-5"></a><a href="//x.example/manga/solo/season-2-chapter-6"></a>', 'https://x.example/manga/solo');
  assert.deepEqual(got.map((c) => [c.chap, c.slug]).sort(), [[5, '/manga/solo/chapter-5'], [6, '/manga/solo/season-2-chapter-6']]);
  const jp = { siteId: 'x.example', slug: '/manga/ソロ', id: 'Solo000002' };
  assert.deepEqual(genericChapterLinks(jp, '{"u":"https:\\/\\/x.example:443\\/manga\\/\\u30bd\\u30ed\\/chapter-7"}', 'https://x.example/').map((c) => c.chap), [7]);
  const asked = [];
  await fetchChapters({ siteId: 'x.example', slug: '/en/lore/list', url: 'https://x.example/en/lore/list?title_no=95' }, async (r) => { asked.push(r.url); return ''; });
  assert.deepEqual(asked, ['https://x.example/en/lore/list?title_no=95']);
});

test('what a site says of its chapters: no number or address of a size no chapter has; an empty list it says is empty is an answer', async () => {
  const { fetchChapters, applyChapters } = await import('../src/lib/releases.js');
  const dex = { siteId: 'mangadex', slug: '0aea9f43-d4a9-4bf7-bebc-550a512f9b95', id: 'Dex0000001' };
  const r = await fetchChapters(dex, async () => '{"result":"ok","data":[],"total":0}');
  assert.deepEqual([r.chapters, r.none], [[], true]);
  const x = { siteId: 'x.example', slug: '/manga/solo' };
  const list = [{ chapter_number: '5', slug: 'a'.repeat(3000) }, { chapter_number: '1e9', slug: 'chapter-1e9' }, { chapter_number: '6', slug: 'chapter-6' }].map((c) => ({ chapter_num: Number(c.chapter_number), chapter_slug: c.slug, chapter_name: `Chapter ${c.chapter_number}` }));
  const nato = await fetchChapters({ siteId: 'manganato', slug: 'x', id: 'Nato000001' }, async () => JSON.stringify({ success: true, data: { chapters: list, pagination: { has_more: false } } }));
  assert.deepEqual(nato.chapters.map((c) => c.chap), [6]);
  // (crashed: a "progress" without a time, a next chapter found before)
  assert.doesNotThrow(() => applyChapters({ ...x, id: 'x', next: { chap: 1, ts: 1 }, latest: { chap: 2 } }, [{ chap: 1, slug: '/manga/solo/chapter-1' }, { chap: 2, slug: '/manga/solo/chapter-2' }], 9));
});

test('progress you set back is newer than every read this computer knows, whatever its clock says', () => {
  const lib = emptyLibrary(), ahead = Date.now() + 3600e3;
  addEntry(lib, { siteId: 'asura', slug: 'x-1', name: 'X', folder: 1, tags: [], progress: { chap: 9, ts: ahead }, id: 'Xxxxxxxxx1' }, 5);
  setProgress(lib, 'Xxxxxxxxx1', 4, { manual: true });
  const e = lib.entries.get('Xxxxxxxxx1');
  assert.deepEqual([e.progress.chap, e.progress.ts > ahead, lib.meta.get('Xxxxxxxxx1').pm], [4, true, e.progress.ts]);
});

test('Import says what else of yours it changes (folder names, reading log, trash), and drops counts nobody reads in a day', async () => {
  const { exportBackup } = await import('../src/lib/library.js');
  const now = Date.now(), theirs = emptyLibrary();
  theirs.labels = { folder: { 2: { name: 'Paused', ts: now - 9 } } };
  theirs.days = { dev1: { '2026-12-01': 12, '2026-12-02': 9e9 } };
  const { summary, lib } = planImport(emptyLibrary(), new Set(), exportBackup(theirs, () => undefined, now), 'merge', now);
  assert.deepEqual([summary.folders, summary.daysChanged, summary.trash, lib.days], [[[2, 'Paused']], true, 0, { dev1: { '2026-12-01': 12 } }]);
  assert.deepEqual(((s) => [s.folders, s.daysChanged, s.trash])(planImport(lib, new Set(), exportBackup(lib, () => undefined, now), 'merge', now).summary), [[], false, 0]);
});

test('a cover cut off on the server is uploaded again by a computer that has it', async () => {
  const { coverKeyFor } = await import('../src/lib/mangapin.js');
  const { bytesToB64 } = await import('../src/lib/base64.js');
  const s = fakeDav(), dav = () => new WebDav({ url: s.root, user: s.user, token: s.token, fetch: s.fetch }), A = new Store(new MemoryArea());
  const bytes = new Uint8Array(100).fill(7), img = coverKeyFor(bytes), lib = await A.loadLibrary();
  addEntry(lib, { siteId: 'asura', slug: 'x-1', name: 'X', folder: 1, tags: [], img, id: 'Xxxxxxxxx1' }, 5);
  await A.putCovers([[img, bytesToB64(bytes)]]); await A.saveLibrary(lib);
  await syncOnce({ store: A, dav: dav() });
  const file = s.files.get([...s.files.keys()].find((k) => k.includes('covers/')));
  file.body = file.body.slice(0, 40);
  const l = await A.loadLibrary(); editEntry(l, 'Xxxxxxxxx1', { score: 8 }); await A.saveLibrary(l);
  assert.equal((await syncOnce({ store: A, dav: dav() })).coversUp, 1);
  assert.equal(s.files.get([...s.files.keys()].find((k) => k.includes('covers/'))).body.length, 100);
});

test('a daily copy whose upload broke off is taken again; an import while it is taken still gets its own; two settings saved at once both stay', async () => {
  const srv = fakeDav(), store = new Store(new MemoryArea());
  let cut = false, meanwhile = null;
  const dav = new WebDav({ url: srv.root, user: srv.user, token: srv.token, fetch: async (u, i) => {
    if (cut && i.method === 'PUT' && /backups/.test(u)) { cut = false; await srv.fetch(u, { ...i, body: i.body.slice(0, 200) }); throw new TypeError('connection lost'); } // (the server keeps the half)
    if (meanwhile && i.method === 'MKCOL' && /backups/.test(u)) { const f = meanwhile; meanwhile = null; await f(); }
    return srv.fetch(u, i);
  } });
  const pin = (id) => store.withLock(async () => { const l = await store.loadLibrary(); addEntry(l, { id, siteId: 'arena', slug: id, name: id, folder: 1, progress: { chap: 1, ts: 1 }, ts: 1, createTs: 1 }, 1); await store.saveLibrary(l); });
  const copies = () => listBackups(dav);
  await pin('AAAAAAAAA1'); await syncOnce({ store, dav });
  cut = true; await pin('AAAAAAAAA2'); await syncOnce({ store, dav });
  assert.ok((await store.getSyncState()).snapError);
  await pin('AAAAAAAAA3'); await syncOnce({ store, dav });
  assert.equal((await store.getSyncState()).snapError, null);
  const [day] = await copies();
  assert.ok(fromDoc(await readBackup(dav, day.name, day.size)).entries.size >= 1);
  await store.setSyncState({ snapDay: null }); await pin('AAAAAAAAA4');
  meanwhile = () => store.setSyncState({ snapNext: true });
  await syncOnce({ store, dav }); await pin('AAAAAAAAA5'); await syncOnce({ store, dav });
  assert.equal((await copies()).filter((b) => /before-import/.test(b.name)).length, 1);
  await Promise.all([store.setConfig({ theme: 'dark' }), store.setConfig({ unreadMin: 3 })]);
  assert.deepEqual([(await store.getConfig()).theme, (await store.getConfig()).unreadMin], ['dark', 3]);
});

test('library.json cut off while it was uploaded: the computer that wrote it writes it again, the others wait, nothing is lost', async () => {
  const srv = fakeDav(); let cut = false;
  const pc = () => { const store = new Store(new MemoryArea()), dav = new WebDav({ url: srv.root, user: srv.user, token: srv.token, fetch: async (u, i) => {
    if (cut && i.method === 'PUT' && /library\.json$/.test(u)) { cut = false; await srv.fetch(u, { ...i, body: i.body.slice(0, i.body.length / 2) }); throw new TypeError('connection lost'); } // (the server keeps the half)
    return srv.fetch(u, i);
  } }); return { store, sync: () => syncOnce({ store, dav }), pin: (id) => store.withLock(async () => { const l = await store.loadLibrary(); addEntry(l, { id, siteId: 'arena', slug: id, name: id, folder: 1, progress: { chap: 1, ts: 1 }, ts: 1, createTs: 1 }, 1); await store.saveLibrary(l); }) }; };
  const a = pc(), b = pc();
  await a.pin('AAAAAAAAA1'); await a.sync(); await b.sync(); await b.pin('BBBBBBBBB1');
  await a.pin('AAAAAAAAA2'); cut = true; await assert.rejects(a.sync());
  await assert.rejects(b.sync(), /not valid JSON/); // not its own: left alone
  await a.sync(); await b.sync(); await a.sync();
  for (const x of [a, b]) assert.deepEqual([...(await x.store.loadLibrary()).entries.keys()].sort(), ['AAAAAAAAA1', 'AAAAAAAAA2', 'BBBBBBBBB1']);
  assert.equal((await a.store.getSyncState()).docPut, false);
});

test('edit times nested absurdly deep (a crafted backup) do not break merges, in the library or in the trash', async () => {
  let deep = 1; for (let i = 0; i < 5000; i++) deep = { a: deep };
  const { mergeLibraries } = await import('../src/lib/merge.js');
  const now = Date.now(), pf = [{ chap: 7, ts: now - 5, deep }], l = emptyLibrary();
  for (const id of ['AAAAAAAAA1', 'AAAAAAAAA2']) addEntry(l, { id, siteId: 'arena', slug: id, name: id, folder: 1, progress: { chap: 1, ts: now - 9 }, ts: now - 9, createTs: 1 }, now - 9);
  trashEntry(l, 'AAAAAAAAA2', now - 8);
  l.meta.set('AAAAAAAAA1', { r: 1, pf }); l.trash.AAAAAAAAA2.m = { r: 1, pf };
  const m = mergeLibraries(emptyLibrary(), l);
  assert.equal(fromDoc(toDoc(mergeLibraries(m, l), now)).entries.size, 1);
  assert.ok(m.trash.AAAAAAAAA2.e);
});

test('what 0.8.4 stored, synced and exported is read whole (made by 0.8.4 itself; add a file for a release that changes a format)', async () => {
  const old = JSON.parse(readFileSync(new URL('./fixtures/v0.8.4.json', import.meta.url), 'utf8')), t = Date.parse('2026-12-31T12:00:00Z'), real = Date.now;
  Date.now = () => t; // (its trash would be over 30 days old)
  try {
    const area = new MemoryArea(); await area.set(old.storage);
    for (const l of [await new Store(area).loadLibrary(), fromDoc(old.library), planImport(emptyLibrary(), new Set(), old.backup, 'replace', t, 'shiori').lib]) {
      assert.deepEqual([...l.entries.values()].map((e) => [e.slug, e.progress.chap, e.latest.chap, e.folder, e.score]).sort(), [['first', 10, 50, 1, 8], ['fourth', 40, 104, 4, undefined], ['second', 3, 102, 2, undefined]]);
      const back = restoreEntry(l, 'OLDVERSIO3', t); // deleted by 0.8.4
      assert.deepEqual([l.entries.get(back).slug, l.entries.get(back).progress.chap], ['third', 30]);
    }
  } finally { Date.now = real; }
});
