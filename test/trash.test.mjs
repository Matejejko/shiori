// The trash: series you deleted wait 30 days, on every synced computer (merge.mergeTrash, library trash/restore/purge).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeTrash, mergeLibraries, libraryFingerprint, TRASH_MS } from '../src/lib/merge.js';
import { emptyLibrary, addEntry, trashEntry, restoreEntry, purgeTrash, editEntry, setProgress, planImport, exportBackup } from '../src/lib/library.js';
import { docOf, libFromDoc, LIB_VERSION } from '../src/lib/sync.js';
import { Store, MemoryArea } from '../src/lib/store.js';
import { noteSeen } from '../src/lib/tracker.js';

const NOW = Date.now();
const entry = (id, slug, more = {}) => ({ id, siteId: 'arena', slug, name: `Series ${slug}`, folder: 1, progress: { chap: 4, ts: NOW - 5e6 }, ts: NOW - 5e6, img: `local:10:${'a'.repeat(30)}${id.charCodeAt(0).toString(16)}.webp`, ...more });
const lib = (...es) => { const l = emptyLibrary(); for (const e of es) addEntry(l, e, e.ts); return l; };
const clone = (l) => ({ ...l, entries: new Map(l.entries), meta: new Map(l.meta), tombs: new Map(l.tombs), order: [...l.order], trash: { ...l.trash } });

test('mergeTrash: union by id; "gone" beats the series either way round; the later delete wins; 30 days, then out; junk is dropped', () => {
  const e1 = entry('AAAAAAAAA1', 'one'), e2 = entry('AAAAAAAAA2', 'two');
  const a = { [e1.id]: { at: NOW - 1000, e: e1 }, [e2.id]: { at: NOW - 3000, e: e2 } };
  const b = { [e2.id]: { at: NOW - 3000, gone: NOW - 10 }, BBBBBBBBB1: { at: NOW - TRASH_MS - 1, e: entry('BBBBBBBBB1', 'old') } };
  const m = mergeTrash(a, b, NOW);
  assert.deepEqual(m, mergeTrash(b, a, NOW), 'the same on every computer');
  assert.deepEqual(Object.keys(m), [e1.id, e2.id], 'sorted; the 31-day-old one is out');
  assert.deepEqual(m[e2.id], { at: NOW - 3000, gone: NOW - 10 });
  assert.deepEqual(m[e1.id].e, e1);
  const later = { ...e1, name: 'deleted again' };
  assert.equal(mergeTrash(a, { [e1.id]: { at: NOW - 5, e: later } }, NOW)[e1.id].e.name, 'deleted again');
  const junk = { ...JSON.parse(`{"__proto__": {"at": ${NOW}, "gone": 1}}`), x: null, y: { at: 'soon', e: e1 }, [e1.id]: { at: NOW, e: { ...e1, id: 'other' } }, z: { at: NOW, e: [] } };
  assert.ok(Object.hasOwn(junk, '__proto__'), 'as a crafted file has it');
  assert.deepEqual(mergeTrash(junk, {}, NOW), {});
});

test('delete → trash → restore: everything comes back under a new id; refused when the series is in the library again', () => {
  const x = entry('XXXXXXXXX1', 'kept', { tags: ['Drama'], score: 8, startTs: NOW - 9e6 });
  const l = lib(x, entry('YYYYYYYYY1', 'other'));
  assert.equal(trashEntry(l, x.id, NOW - 100), true);
  assert.deepEqual([l.entries.has(x.id), l.tombs.has(x.id), l.trash[x.id]], [false, true, { at: NOW - 100, e: x, m: { r: x.ts } }]);
  const id = restoreEntry(clone(l), x.id, NOW);
  assert.notEqual(id, x.id);
  const r = clone(l);
  const fresh = restoreEntry(r, x.id, NOW);
  assert.deepEqual({ ...r.entries.get(fresh), id: x.id, ts: x.ts }, x);
  assert.ok(r.entries.get(fresh).ts >= NOW, 'a change of now: it syncs');
  assert.deepEqual(r.trash[x.id], { at: NOW, gone: NOW });
  assert.throws(() => restoreEntry(r, x.id, NOW), /no longer in the trash/);
  const again = clone(l);
  addEntry(again, entry('ZZZZZZZZZ1', 'kept', { name: 'Pinned again' }), NOW);
  assert.throws(() => restoreEntry(again, x.id, NOW), /“Pinned again” is already in your library/);
  purgeTrash(again, [x.id], NOW);
  assert.deepEqual(again.trash[x.id], { at: NOW, gone: NOW });
});

test('Restore starts at the next chapter you read while the series was in the trash; one further on waits for you to save it; an older note does not move it', async () => {
  const one = lib(entry('XXXXXXXXX1', 'a-portrait-of-pride', { progress: { chap: 10, ts: NOW - 5e6 } }));
  trashEntry(one, 'XXXXXXXXX1', NOW - 4e6); // deleted by mistake
  assert.ok(noteSeen(one.seen, 'https://arenascan.com/a-portrait-of-pride-chapter-11/', NOW - 3e6)); // read on: noted as read before pinning
  const p = one.entries.get(restoreEntry(one, 'XXXXXXXXX1', NOW)).progress;
  assert.deepEqual([p.chap, p.slug], [11, 'a-portrait-of-pride-chapter-11']);
  // further on (12: 11 read too, or only a look at the newest): not taken (it was not asked); the library asks with Save ch 12
  const two = lib(entry('XXXXXXXXX3', 'a-portrait-of-pride', { progress: { chap: 10, ts: NOW - 5e6 } }));
  trashEntry(two, 'XXXXXXXXX3', NOW - 4e6);
  for (const [c, t] of [[11, NOW - 3e6], [12, NOW - 2e6]]) assert.ok(noteSeen(two.seen, `https://arenascan.com/a-portrait-of-pride-chapter-${c}/`, t));
  const id2 = restoreEntry(two, 'XXXXXXXXX3', NOW);
  assert.equal(two.entries.get(id2).progress.chap, 10, 'a skip is not saved without asking');
  const { takeSeen } = await import('../src/lib/library.js');
  assert.deepEqual(takeSeen(two, id2, NOW - 4e6, NOW), { id: id2, chap: 12, known: 10, url: 'https://arenascan.com/a-portrait-of-pride-chapter-12/' });
  assert.equal(two.entries.get(id2).progress.chap, 10);
  // noted before the delete (read before you pinned it, then set back by hand): it comes back where you left it
  const back = lib(entry('XXXXXXXXX2', 'a-portrait-of-pride', { progress: { chap: 5, ts: NOW - 5e6 } }));
  assert.ok(noteSeen(back.seen, 'https://arenascan.com/a-portrait-of-pride-chapter-14/', NOW - 6e6));
  trashEntry(back, 'XXXXXXXXX2', NOW - 4e6);
  const id3 = restoreEntry(back, 'XXXXXXXXX2', NOW);
  assert.equal(back.entries.get(id3).progress.chap, 5);
  assert.equal(takeSeen(back, id3, NOW - 4e6, NOW), null);
});

test('two computers: a restore on one takes it out of the other\'s trash; a delete there does not bring the old copy back', () => {
  const x = entry('XXXXXXXXX1', 'kept'), y = entry('YYYYYYYYY1', 'other');
  const A = lib(x, y), B = lib(x, y);
  trashEntry(A, x.id, NOW - 1000);
  const B1 = mergeLibraries(B, A);
  assert.deepEqual([B1.entries.has(x.id), B1.trash[x.id]?.e?.id], [false, x.id]);
  const fresh = restoreEntry(B1, x.id, NOW - 500);
  const A1 = mergeLibraries(A, B1), B2 = mergeLibraries(B1, A);
  assert.equal(libraryFingerprint(A1), libraryFingerprint(B2));
  assert.deepEqual([A1.entries.has(fresh), A1.entries.has(x.id), A1.trash[x.id].gone], [true, false, NOW - 500]);
  // both computers restore it while apart: one series remains
  const C = mergeLibraries(B, A);
  restoreEntry(C, x.id, NOW - 400);
  const all = mergeLibraries(B1, C);
  assert.equal([...all.entries.values()].filter((e) => e.slug === 'kept').length, 1);
  // edited on B while A deleted it: deleted (as before the trash); the trash keeps A's copy to restore
  const Bedit = lib(x, y);
  editEntry(Bedit, x.id, { name: 'renamed on B' }, NOW - 900);
  const M = mergeLibraries(Bedit, A);
  assert.deepEqual([M.entries.has(x.id), M.trash[x.id].e.name], [false, x.name]);
});

test('deleted again after a replace import brought its id back: the new trash item survives the sync', () => {
  const x = entry('XXXXXXXXX1', 'kept');
  const A = lib(x);
  trashEntry(A, x.id, NOW - 864e5);
  const back = lib(x);
  back.meta.set(x.id, { ...back.meta.get(x.id), rs: NOW - 4e7 });
  const imported = mergeLibraries(A, back); // what the other computer has: live again, its trash item a marker
  const again = clone(imported);
  trashEntry(again, x.id, NOW);
  const m = mergeLibraries(imported, again);
  assert.deepEqual([m.entries.has(x.id), m.trash[x.id].e?.name], [false, x.name]);
  assert.equal(libraryFingerprint(m), libraryFingerprint(mergeLibraries(again, imported)));
  assert.deepEqual(mergeTrash({ [x.id]: { at: 5, gone: 5 } }, { [x.id]: { at: 5, e: x } }, 10)[x.id], { at: 5, gone: 5 }, 'a tie: the marker');
});

test('deleted again soon after a replace import brought it back, on a computer whose clock is behind: it is in the trash', () => {
  const T = NOW - 3600e3, ahead = 9 * 60e3, behind = -9 * 60e3;
  const x = entry('XXXXXXXXX1', 'kept');
  const base = lib(x);
  const backup = exportBackup(base, () => null, T - 1e6); // from before the delete
  const A = structuredClone(base);
  trashEntry(A, x.id, T + ahead); // A (clock 9 min ahead) deletes it
  let B = mergeLibraries(A, structuredClone(base)); // B (9 min behind) syncs
  B = planImport(B, new Set(), backup, 'replace', T + 2 * 60e3 + behind, 'shiori').lib; // 2 min later a replace import brings it back
  const A2 = mergeLibraries(B, A); // both sync: its trash item is a marker now
  trashEntry(B, x.id, T + 5 * 60e3 + behind); // 3 min later B deletes it again
  const both = mergeLibraries(A2, B);
  assert.equal(both.entries.has(x.id), false);
  assert.equal(both.trash[x.id]?.e?.id, x.id, 'in the trash: Restore can bring it back');
});

test('Delete now and Restore beat the delete they undo, also on a computer whose clock is behind, and outlive its copies', () => {
  const x = entry('XXXXXXXXX1', 'kept');
  const ahead = lib(x);
  trashEntry(ahead, x.id, NOW); // deleted on a computer 10 minutes ahead
  const purged = clone(ahead), restored = clone(ahead);
  purgeTrash(purged, [x.id], NOW - 6e5);
  restoreEntry(restored, x.id, NOW - 6e5);
  assert.deepEqual([mergeLibraries(ahead, purged).trash[x.id].e, mergeLibraries(restored, ahead).trash[x.id].e], [undefined, undefined]);
  // deleted on day 0 here, on day 5 on a computer that was offline; Delete now on day 6: still out of the trash on day 31
  const day = 864e5, t0 = NOW - 31 * day;
  const A = lib(x), B = lib(x);
  trashEntry(A, x.id, t0);
  trashEntry(B, x.id, t0 + 5 * day);
  purgeTrash(A, [x.id], t0 + 6 * day);
  assert.equal(mergeTrash(A.trash, B.trash, NOW)[x.id]?.e, undefined);
});

test('mergeTrash: the same result whatever the order of merges (random items, ties included)', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const ids = ['AAAAAAAAA1', 'AAAAAAAAA2'], times = [NOW - 3000, NOW - 2000, NOW - 1000];
  const item = (id) => { const at = pick(times); return rnd() < 0.4 ? { at, gone: pick(times) } : { at, e: entry(id, pick(['a', 'b'])) }; };
  const side = () => Object.fromEntries(ids.filter(() => rnd() < 0.7).map((id) => [id, item(id)]));
  for (let i = 0; i < 3000; i++) {
    const a = side(), b = side(), c = side(), ab = mergeTrash(a, b, NOW);
    assert.deepEqual(ab, mergeTrash(b, a, NOW));
    assert.deepEqual(mergeTrash(ab, c, NOW), mergeTrash(a, mergeTrash(b, c, NOW), NOW));
    assert.deepEqual(mergeTrash(ab, ab, NOW), mergeTrash(ab, {}, NOW));
  }
});

test('a backup\'s trash can\'t be dated ahead: capped at the import, like the rest of the file', () => {
  const Y = 365 * 864e5, x = entry('XXXXXXXXX1', 'kept', { ts: NOW + 5 * Y, progress: { chap: 9, ts: NOW + 5 * Y } });
  const file = lib(); file.trash = { [x.id]: { at: NOW + 5 * Y, e: x }, YYYYYYYYY1: { at: NOW + Y, gone: NOW + Y } };
  const plan = planImport(emptyLibrary(), new Set(), exportBackup(file, () => null, NOW), 'merge', NOW, 'shiori');
  assert.deepEqual([plan.lib.trash[x.id].at, plan.lib.trash[x.id].e.ts, plan.lib.trash[x.id].e.progress.ts, plan.lib.trash.YYYYYYYYY1], [NOW, NOW, NOW, { at: NOW, gone: NOW }]);
  const id = restoreEntry(plan.lib, x.id, NOW);
  assert.ok(plan.lib.entries.get(id).ts <= NOW + 1);
});

test('a series in the trash that is live again (a replace import restored its id) leaves the trash', () => {
  const x = entry('XXXXXXXXX1', 'kept');
  const A = lib(x);
  trashEntry(A, x.id, NOW - 1000);
  const back = lib(x);
  back.meta.set(x.id, { ...back.meta.get(x.id), rs: NOW }); // restored after the delete
  const m = mergeLibraries(A, back);
  assert.deepEqual([m.entries.has(x.id), m.trash[x.id].e, typeof m.trash[x.id].gone], [true, undefined, 'number']);
});

test('the trash changes the fingerprint (a Delete now syncs), is in library.json (format 5), and is kept by the store with its covers', async () => {
  const x = entry('XXXXXXXXX1', 'kept');
  const l = lib(x, entry('YYYYYYYYY1', 'other'));
  trashEntry(l, x.id, NOW - 1000);
  const before = libraryFingerprint(l);
  const p = clone(l); purgeTrash(p, undefined, NOW);
  assert.notEqual(libraryFingerprint(p), before);

  const doc = docOf(l, NOW);
  assert.equal(doc.version, 5);
  assert.equal(LIB_VERSION, 5, 'a Shiori of format 4 refuses this file ("written by a newer Shiori"), so it can\'t drop the trash');
  assert.deepEqual(libFromDoc(JSON.parse(JSON.stringify(doc))).trash, l.trash);
  assert.deepEqual(libFromDoc({ ...doc, version: 4, trash: undefined }).trash, {}, 'a format 4 file still reads');
  assert.throws(() => libFromDoc({ ...doc, version: 6 }), /newer Shiori/);

  const S = new Store(new MemoryArea());
  const cover = 'x'.repeat(16);
  await S.putCovers([[x.img, cover], [l.entries.get('YYYYYYYYY1').img, cover]]);
  await S.saveLibrary(l);
  assert.deepEqual((await S.loadLibrary()).trash, l.trash);
  assert.ok((await S.coverKeys()).includes(x.img), 'a cover only the trash uses stays');
  const gone = await S.loadLibrary(); purgeTrash(gone, undefined, NOW); await S.saveLibrary(gone);
  assert.equal((await S.coverKeys()).includes(x.img), false, 'emptied: its cover goes');
  const old = await S.loadLibrary(); old.trash = { [x.id]: { at: NOW - TRASH_MS - 1, e: x } }; await S.saveLibrary(old);
  assert.deepEqual((await S.loadLibrary()).trash, {}, 'past 30 days: out at the next load');
});

test('Restore has what you read on the other computer and had not synced, whether that one syncs before the Restore or after it', () => {
  const x = entry('XXXXXXXXX1', 'kept', { progress: { chap: 50, ts: NOW - 5e6 } });
  const read = (chap, now, manual = false) => { const l = lib(x); setProgress(l, x.id, chap, { now, manual }); return l; };
  const back = (l) => { const m = clone(l); restoreEntry(m, x.id, NOW); return m; };
  const chap = (l) => [...l.entries.values()].map((e) => e.progress.chap);
  for (const [B, want] of [[read(60, NOW - 4e6), 60], [lib(x), 50]]) { // read on there; or not
    const A = lib(x);
    trashEntry(A, x.id, NOW - 1e6);
    const restored = back(A), after = [mergeLibraries(restored, B), mergeLibraries(B, restored)]; // it syncs after the Restore
    const synced = [mergeLibraries(A, B), mergeLibraries(B, A), mergeLibraries(mergeLibraries(B, A), A), mergeLibraries(A, mergeLibraries(A, B))]; // before it
    for (const m of synced) assert.deepEqual([m.entries.size, m.trash[x.id].e.progress.chap, m.trash[x.id].at], [0, want, NOW - 1e6]);
    for (const m of [...after, ...synced.map(back)]) assert.deepEqual(chap(m), [want]);
    assert.equal(libraryFingerprint(after[0]), libraryFingerprint(after[1]));
    assert.equal(new Set(synced.map(libraryFingerprint)).size, 1, 'the same whoever syncs first');
  }
  // set back to 20 before the delete: what the other computer read before that stays taken back
  const A = read(20, NOW - 3e6, true);
  trashEntry(A, x.id, NOW - 1e6);
  assert.deepEqual([chap(mergeLibraries(back(A), read(60, NOW - 4e6))), chap(back(mergeLibraries(A, read(60, NOW - 4e6))))], [[20], [20]]);
  // deleted, not restored: pinned again it starts anew, whatever the other computer still has
  const P = lib(x);
  trashEntry(P, x.id, NOW - 1e6);
  addEntry(P, entry('ZZZZZZZZZ1', 'kept', { progress: { chap: 1, ts: NOW }, ts: NOW }), NOW);
  assert.deepEqual(chap(mergeLibraries(P, read(60, NOW - 4e6))), [1]);
});

test('a series deleted and pinned again keeps its new chapter, also when another computer checked its old copy for new chapters since', () => {
  const x = entry('XXXXXXXXX1', 'kept', { progress: { chap: 50, ts: NOW - 5e6 } });
  const A = lib(x);
  trashEntry(A, x.id, NOW - 1e6);
  A.folds = new Set([x.id]); // (it was one of two copies once)
  addEntry(A, entry('ZZZZZZZZZ1', 'kept', { progress: { chap: 1, ts: NOW - 5e5 }, ts: NOW - 5e5 }), NOW - 5e5);
  const B = lib(x);
  B.entries.set(x.id, { ...x, latest: { chap: 90, ts: NOW - 1e5 }, ts: NOW - 1e5 }); // a release check there
  B.meta.set(x.id, { r: x.ts });
  for (const m of [mergeLibraries(A, B), mergeLibraries(B, A)]) assert.deepEqual([...m.entries.values()].map((e) => e.progress.chap), [1]);
});

test('a chapter read on one computer after the other deleted and restored the series is kept, in either order', () => {
  const e = entry('AAAAAAAAA1', 'one'), here = lib(e), there = clone(here);
  trashEntry(here, e.id, NOW - 4000);
  setProgress(there, e.id, 9, { now: NOW - 3000 });
  const other = mergeLibraries(there, here); // the other computer: in its trash, with the chapter read since
  restoreEntry(here, e.id, NOW - 1000);
  for (const m of [mergeLibraries(here, other), mergeLibraries(other, here)]) assert.deepEqual([...m.entries.values()].map((x) => x.progress.chap), [9]);
});
