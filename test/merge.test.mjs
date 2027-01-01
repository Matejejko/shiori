import { freshNext } from '../src/lib/tracker.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prng } from './helpers.mjs';
import { mergeEntry, mergeLibraries, libraryFingerprint, metaOf, canonical } from '../src/lib/merge.js';
import { emptyLibrary, editEntry, setProgress, setLatest, cameBack, deleteEntry, addEntry, trashEntry, restoreEntry, purgeTrash } from '../src/lib/library.js';
import { withField } from '../src/lib/mangapin.js';
import { applyChapters } from '../src/lib/releases.js';

const R = prng(1234);

const ID = 'AbCdEfGh12';

function baseEntry(ts = 1000) {
  return {
    siteId: 'comix', slug: 'some-series', name: 'Some Series', img: 'local:10:0123456789abcdef0123456789abcdef.webp',
    latest: { chap: 10, ts: ts - 5 }, progress: { chap: 8, ts: ts - 10 }, cLang: 'en', folder: 1, tags: ['Action'], ts, createTs: 1, id: ID,
  };
}

/** Random local operation applied to one device's copy (mirrors what Shiori can do). */
function mutate(entry, meta, now) {
  const lib = emptyLibrary();
  lib.entries.set(ID, entry); lib.meta.set(ID, meta); lib.order = [ID];
  const op = R.int(0, 6);
  if (op === 0) editEntry(lib, ID, { folder: R.pick([1, 2, 4]), tags: [R.pick(['Action', 'Murim', 'Isekai', 'Romance'])] }, now);
  else if (op === 1) setProgress(lib, ID, (entry.progress?.chap ?? 0) + R.pick([0.5, 1, 2]), { now });
  else if (op === 2) setProgress(lib, ID, R.int(1, 30), { manual: true, now });
  else if (op === 3) { // release check (the real one): latest/next + ts bump, rest untouched
    const top = (entry.latest?.chap ?? 0) + R.int(0, 3);
    const chapters = Array.from({ length: 6 }, (_, k) => ({ chap: top - k, slug: `c-${top - k}` }));
    const e = applyChapters(entry, chapters, now, { complete: R.bool(0.7), wrong: meta.lw });
    if (e) lib.entries.set(ID, e);
  } else if (op === 4) editEntry(lib, ID, { name: 'Renamed ' + R.int(1, 99), score: R.int(1, 10) }, now);
  else if (op === 5) setLatest(lib, ID, R.int(1, 30), now);
  else setProgress(lib, ID, (entry.progress?.chap ?? 0) + 1, { slug: 'chapter-x', now });
  return { entry: lib.entries.get(ID), meta: lib.meta.get(ID) };
}

function randomVersions(n) {
  const out = [];
  const root = { entry: baseEntry(), meta: { r: 1000, pe: 0 } };
  for (let i = 0; i < n; i++) {
    let v = root;
    const steps = R.int(0, 4);
    for (let s = 0; s < steps; s++) v = mutate(v.entry, v.meta, 1000 + R.int(1, 50) * 100 + i); // ties happen
    out.push(v);
  }
  return out;
}

const m = (x, y) => mergeEntry(x.entry, x.meta, y.entry, y.meta);
const same = (x, y) => JSON.stringify(x.entry) === JSON.stringify(y.entry) && canonical(x.meta) === canonical(y.meta);

test('mergeEntry is commutative (byte-identical incl. key order)', () => {
  for (let i = 0; i < 3000; i++) {
    const [a, b] = randomVersions(2);
    assert.ok(same(m(a, b), m(b, a)), JSON.stringify([a, b]));
  }
});

test('mergeEntry is idempotent', () => {
  for (let i = 0; i < 2000; i++) {
    const [a, b] = randomVersions(2);
    assert.ok(same(m(a, a), { entry: a.entry, meta: metaOf(a.entry, a.meta) }));
    const ab = m(a, b);
    assert.ok(same(m(ab, b), ab));
    assert.ok(same(m(ab, a), ab));
  }
});

test('mergeEntry is associative', () => {
  for (let i = 0; i < 3000; i++) {
    const [a, b, c] = randomVersions(3);
    assert.ok(same(m(m(a, b), c), m(a, m(b, c))), JSON.stringify([a, b, c]));
  }
});

// Oracle for progress: every progress value a version has ever held is a read event; the
// answer is the furthest chapter among events at/after the latest manual correction.
function events(v) {
  const m = metaOf(v.entry, v.meta);
  return { pm: m.pm ?? -Infinity, ev: [v.entry.progress, ...(m.pf || [])].filter(Boolean) };
}
test('progress = furthest chapter read since the last manual correction; ts >= nested ts', () => {
  for (let i = 0; i < 4000; i++) {
    const vs = randomVersions(R.int(2, 3));
    const r = vs.slice(1).reduce((acc, v) => m(acc, v), vs[0]);
    const all = vs.map(events);
    const pm = Math.max(...all.map((x) => x.pm));
    const eligible = all.flatMap((x) => x.ev).filter((p) => pm === -Infinity || p.ts >= pm);
    const best = Math.max(...eligible.map((p) => p.chap));
    assert.equal(r.entry.progress.chap, best, JSON.stringify(vs));
    assert.equal(metaOf(r.entry, r.meta).pm ?? -Infinity, pm);
    for (const k of ['progress', 'latest', 'next']) if (r.entry[k]?.ts !== undefined) assert.ok(r.entry.ts >= r.entry[k].ts);
    // the latest chapter: the highest one among the copies that know its last correction
    const lm = vs.map((v) => metaOf(v.entry, v.meta).lm ?? -1), last = Math.max(...lm);
    assert.equal(r.entry.latest.chap, Math.max(...vs.filter((_, i) => lm[i] === last).map((v) => v.entry.latest.chap)));
  }
});

test('reads made after a correction on a device that had not seen it still count', () => {
  const lib = emptyLibrary(); addEntry(lib, baseEntry(100));
  const a = structuredClone(lib), b = structuredClone(lib);
  setProgress(a, ID, 25, { manual: true, now: 200 });
  for (let c = 9; c <= 40; c++) setProgress(b, ID, c, { now: 300 + c });
  for (const r of [mergeLibraries(a, b), mergeLibraries(b, a)]) assert.equal(r.entries.get(ID).progress.chap, 40);
});

test('three-way merge with nested corrections is order independent (frontier keeps late reads)', () => {
  // a: corrected at 100, read to 50 by t=150; b: never saw a correction, read 30 at t=400;
  // c: corrected to 20 at t=300. Truth: since t=300 the furthest read is b's 30.
  const mk = (chap, ts, pm) => ({ entry: { ...baseEntry(ts), progress: { chap, ts } }, meta: pm === undefined ? { r: 1 } : { r: 1, pm } });
  const a = mk(50, 150, 100), b = mk(30, 400), c = mk(20, 300, 300);
  for (const r of [m(m(a, b), c), m(a, m(b, c)), m(m(a, c), b), m(c, m(b, a))]) assert.equal(r.entry.progress.chap, 30);
});

test('stale offline device reading an old chapter cannot pull progress back', () => {
  const lib = emptyLibrary(); addEntry(lib, baseEntry(1000));
  const laptop = structuredClone(lib), desktop = structuredClone(lib);
  for (let c = 9; c <= 50; c++) setProgress(laptop, ID, c, { now: 2000 + c }); // read up to 50
  setProgress(desktop, ID, 35, { now: 9000 }); // offline for days, catches up to 35 later
  for (const r of [mergeLibraries(laptop, desktop), mergeLibraries(desktop, laptop)]) assert.equal(r.entries.get(ID).progress.chap, 50);
});

test('manual correction backwards wins and later reading continues from it', () => {
  const lib = emptyLibrary(); addEntry(lib, baseEntry(1000));
  const a = structuredClone(lib), b = structuredClone(lib);
  setProgress(a, ID, 50, { now: 2000 });
  setProgress(b, ID, 20, { manual: true, now: 3000 }); // "oops, I'm really on 20"
  setProgress(b, ID, 21, { now: 3100 });
  for (const r of [mergeLibraries(a, b), mergeLibraries(b, a)]) assert.equal(r.entries.get(ID).progress.chap, 21);
});

test('a release check on one machine does not clobber a tag edit made on another', () => {
  const lib = emptyLibrary(); addEntry(lib, baseEntry(1000));
  const a = structuredClone(lib), b = structuredClone(lib);
  editEntry(a, ID, { tags: ['Murim', 'Isekai'] }, 2000); // laptop, offline
  let e = withField(b.entries.get(ID), 'latest', { chap: 12, ts: 5000 }); // desktop release check, later
  b.entries.set(ID, withField(e, 'ts', 5000));
  for (const r of [mergeLibraries(a, b), mergeLibraries(b, a)]) {
    assert.deepEqual(r.entries.get(ID).tags, ['Murim', 'Isekai']);
    assert.equal(r.entries.get(ID).latest.chap, 12);
    assert.equal(r.entries.get(ID).ts, 5000);
  }
});

test('a corrected latest chapter stays corrected: on the other computer, after checks that still list the wrong one, and new chapters count', () => {
  const list = (...n) => n.map((chap) => ({ chap, slug: `c-${chap}` }));
  const lib = emptyLibrary();
  const { slug, id, ...e } = baseEntry();
  const wrongOne = { ...e, slug, id, progress: { chap: 123, ts: 990 }, latest: { chap: 1223, ts: 995 }, next: { chap: 1223, slug: 'c-1223', ts: 995 } };
  lib.entries.set(ID, wrongOne); lib.meta.set(ID, { r: 1000 }); lib.order = [ID];
  assert.equal(setLatest(lib, ID, 123, 2000), true);
  let at = { entry: lib.entries.get(ID), meta: lib.meta.get(ID) };
  assert.deepEqual([at.entry.latest, at.entry.next, at.entry.ts], [{ chap: 123, ts: 995 }, { chap: 123, ts: 2000 }, 2000], 'and no Continue to the wrong one');
  // the other computer has not heard of it, and checked the site since
  const other = { entry: applyChapters(wrongOne, list(122, 123, 1223, 1224), 3000), meta: { r: 1000 } };
  assert.equal(other.entry.latest.chap, 1224);
  for (const x of [m(at, other), m(other, at)]) assert.deepEqual([x.entry.latest.chap, x.meta.lw], [123, 1223]);
  const check = (...n) => { const r = applyChapters(at.entry, list(...n), 4000, { wrong: at.meta.lw }); if (r) at = { ...at, entry: r }; return at.entry.latest.chap; };
  assert.equal(check(121, 122, 123, 1223), 123, 'the site still lists it');
  assert.equal(check(121, 122, 123, 1222, 1223), 123, 'and one beside it');
  assert.equal(check(122, 123, 124, 1223), 124);
  assert.equal(at.entry.next.chap, 124);
  assert.equal(m(at, other).entry.latest.chap, 124, 'found after the correction');
  assert.equal(check(1222, 1223, 1224), 1224, 'the site goes on past it: it was real');
  // put right once more, upwards: the wrong one is still skipped
  lib.entries.set(ID, { ...wrongOne, latest: { chap: 123, ts: 995 } });
  setLatest(lib, ID, 124, 5000);
  assert.deepEqual([lib.meta.get(ID).lw, applyChapters(lib.entries.get(ID), list(123, 124, 1223), 6000, { wrong: lib.meta.get(ID).lw })?.latest.chap ?? 124], [1223, 124]);
  // corrected twice (125 was a typing mistake): the site's wrong one is still skipped
  lib.entries.set(ID, wrongOne); lib.meta.set(ID, { r: 1000 });
  setLatest(lib, ID, 125, 5000); setLatest(lib, ID, 123, 5100); setLatest(lib, ID, 124, 5200);
  assert.equal(lib.meta.get(ID).lw, 1223);
  // the other computer's later check of the site put the wrong one back as Next only: it is not offered, and opening it asks
  const mixed = m({ entry: { ...wrongOne, latest: { chap: 123, ts: 995 }, next: { chap: 123, ts: 2000 } }, meta: { r: 1000, lm: 2000, lw: 1223 } }, { ...other, entry: { ...other.entry, next: { chap: 1223, ts: 3000 } } }).entry;
  assert.deepEqual([mixed.latest.chap, mixed.next.chap, freshNext(mixed)], [123, 1223, false]);
  assert.equal(freshNext({ ...mixed, progress: undefined }), false, 'nor as Start reading');
  assert.equal(freshNext({ ...mixed, latest: { chap: 1223 } }), true);
  for (const bad of [-1, NaN, '5', 124]) assert.equal(setLatest(lib, ID, bad, 7000), false);
});

test('a series in Hiatus came back only when a new chapter came out, not when you set it back yourself', () => {
  const at = (read, latest) => ({ folder: 2, progress: { chap: read }, latest: { chap: latest } });
  assert.equal(cameBack(at(50, 50), at(50, 51)), true);
  assert.equal(cameBack(at(50, 50), at(5, 50)), false, 'set back on the other computer');
  assert.equal(cameBack(at(10, 50), at(10, 51)), false, 'paused half-way');
  assert.equal(cameBack({ folder: 2, progress: { chap: 5 } }, at(5, 30)), false, 'its first check');
  assert.equal(cameBack(at(50, 50), undefined), false);
});

test('deletes are final everywhere; only an explicit restore beats them', () => {
  const lib = emptyLibrary(); addEntry(lib, baseEntry(1000));
  const a = structuredClone(lib), b = structuredClone(lib);
  deleteEntry(a, ID, 2000);
  for (const r of [mergeLibraries(a, b), mergeLibraries(b, a)]) { assert.equal(r.entries.has(ID), false); assert.equal(r.tombs.get(ID), 2000); }

  // a release check (ts bump only) after the delete does not resurrect
  const c = structuredClone(lib);
  c.entries.set(ID, withField(withField(c.entries.get(ID), 'latest', { chap: 99, ts: 3000 }), 'ts', 3000));
  assert.equal(mergeLibraries(a, c).entries.has(ID), false);

  // neither does reading or editing it on a device that had not seen the delete yet
  // (e.g. a restored browser tab on the old site after you moved the series to another)
  const d = structuredClone(lib);
  editEntry(d, ID, { folder: 2 }, 3000);
  setProgress(d, ID, 40, { now: 3100 });
  assert.equal(mergeLibraries(a, d).entries.has(ID), false);
  assert.equal(mergeLibraries(d, a).entries.has(ID), false);

  // a restore (replace import) after the delete does, and survives the other device's tombstone
  const e = structuredClone(lib);
  e.meta.set(ID, { ...e.meta.get(ID), rs: 4000 });
  for (const r of [mergeLibraries(a, e), mergeLibraries(e, a)]) assert.equal(r.entries.has(ID), true);
  // reading after the restore keeps it restored
  const g = mergeLibraries(a, e); setProgress(g, ID, 41, { now: 4500 });
  assert.equal(mergeLibraries(a, g).entries.get(ID).progress.chap, 41);
  // and deleting it again after the restore works
  const f = mergeLibraries(a, e); deleteEntry(f, ID, 5000);
  assert.equal(mergeLibraries(f, e).entries.has(ID), false);
});

test('library merge: commutative, idempotent and multi-device convergent (the trash too)', () => {
  let trashed = 0, restored = 0, purged = 0;
  for (let round = 0; round < 200; round++) {
    const devices = [emptyLibrary(), emptyLibrary(), emptyLibrary()];
    let server = emptyLibrary();
    let now = Date.now() - 1e6; // recent: the trash keeps 30 days
    const ids = ['Aaaaaaaaa1', 'Bbbbbbbbb2', 'Ccccccccc3', 'Ddddddddd4'];
    for (const id of ids) {
      const e = { ...baseEntry(now), id, slug: `s${id}` };
      for (const d of devices) if (R.bool(0.7)) addEntry(d, structuredClone(e));
    }
    for (let step = 0; step < 40; step++) {
      now += R.int(0, 3) * 10; // includes equal timestamps
      const d = R.pick(devices);
      const id = R.pick(ids);
      if (R.bool(0.3)) { // sync this device
        const merged = mergeLibraries(server, d);
        server = merged;
        devices[devices.indexOf(d)] = structuredClone(merged);
        continue;
      }
      if (!d.entries.has(id)) {
        if (d.trash[id]?.e && R.bool(0.5)) { if (R.bool(0.5)) purgeTrash(d, R.bool(0.5) ? [id] : undefined, now); else try { restoreEntry(d, id, now); } catch { /* in the library again */ } }
        else if (!d.tombs.has(id) && R.bool(0.2)) addEntry(d, { ...baseEntry(now), id, slug: `s${id}` });
        continue;
      }
      if (R.bool(0.1)) { (R.bool(0.5) ? trashEntry : deleteEntry)(d, id, now); continue; }
      const v = mutate(d.entries.get(id), d.meta.get(id), now);
      d.entries.set(id, v.entry); d.meta.set(id, v.meta);
    }
    // commutativity / idempotency of the library merge itself
    const [x, y] = devices;
    assert.equal(libraryFingerprint(mergeLibraries(x, y)), libraryFingerprint(mergeLibraries(y, x)));
    assert.equal(libraryFingerprint(mergeLibraries(x, x)), libraryFingerprint(x));
    // two full sync rounds -> everyone converges on the same library and the same order
    for (let k = 0; k < 2; k++) for (let i = 0; i < devices.length; i++) { server = mergeLibraries(server, devices[i]); devices[i] = structuredClone(server); }
    for (const d of devices) {
      assert.equal(libraryFingerprint(d), libraryFingerprint(server));
      assert.deepEqual(d.order, server.order);
    }
    for (const [id] of server.entries) assert.ok(!(server.tombs.get(id) > (server.meta.get(id)?.rs ?? -Infinity)));
    for (const [id, t] of Object.entries(server.trash)) assert.ok(!(t.e && server.entries.has(id)), 'never in the library and the trash at once');
    const items = Object.values(server.trash);
    trashed += items.some((t) => t.e); purged += items.some((t) => t.gone); restored += server.entries.size > ids.filter((id) => server.entries.has(id)).length;
  }
  assert.ok(trashed > 20 && purged > 20 && restored > 20, `the trash was used: ${trashed} ${purged} ${restored}`);
});

test('same series under different ids (pinned on two devices, or imported) converges to one entry', () => {
  for (let round = 0; round < 300; round++) {
    const ids = ['Kkkkkkkkk1', 'Bbbbbbbbb2', 'Zzzzzzzzz3'];
    const devices = ids.map((id) => {
      const d = emptyLibrary();
      addEntry(d, { ...baseEntry(1000 + R.int(0, 50)), id, slug: 'one-series' });
      return d;
    });
    let server = emptyLibrary();
    let now = 5000;
    for (let step = 0; step < 30; step++) {
      now += R.int(0, 3) * 10;
      const i = R.int(0, devices.length - 1);
      const d = devices[i];
      if (R.bool(0.4)) { server = mergeLibraries(server, d); devices[i] = structuredClone(server); continue; }
      const [id] = d.entries.keys();
      if (!id) continue;
      const v = mutate(d.entries.get(id), d.meta.get(id), now);
      d.entries.set(id, v.entry); d.meta.set(id, v.meta);
    }
    for (let k = 0; k < 2; k++) for (let i = 0; i < devices.length; i++) { server = mergeLibraries(server, devices[i]); devices[i] = structuredClone(server); }
    for (const d of devices) assert.equal(libraryFingerprint(d), libraryFingerprint(server));
    assert.equal(server.entries.size, 1);
    assert.equal([...server.entries.keys()][0], 'Bbbbbbbbb2'); // smallest id survives, everywhere
  }
});

test('reading on an offline device survives the duplicate it was made on being folded away', () => {
  // A pinned the series as K, B as D; C has an old copy of D and reads chapter 30 offline.
  const S = (id, ts) => ({ ...baseEntry(ts), id, slug: 'one-series' });
  const A = emptyLibrary(); addEntry(A, S('Kkkkkkkkk1', 50));
  const B = emptyLibrary(); addEntry(B, S('Zzzzzzzzz3', 60));
  const C = structuredClone(B);
  setProgress(C, 'Zzzzzzzzz3', 30, { now: 90 });
  editEntry(B, 'Zzzzzzzzz3', { folder: 2 }, 100); // newer than C's read
  for (const server of [mergeLibraries(mergeLibraries(A, B), C), mergeLibraries(A, mergeLibraries(B, C)), mergeLibraries(mergeLibraries(C, A), B)]) {
    assert.equal(server.entries.size, 1);
    const e = server.entries.get('Kkkkkkkkk1');
    assert.equal(e.progress.chap, 30);
    assert.equal(e.folder, 2);
  }
});

test('series de-duplication through the server: commutative, convergent, and no read is ever lost', () => {
  const ids = ['Aaaaaaaaa1', 'Bbbbbbbbb2', 'Ccccccccc3', 'Ddddddddd4', 'Eeeeeeeee5'];
  const slugs = ['sone', 'stwo']; // 5 ids over 2 series: lots of duplicates
  for (let round = 0; round < 300; round++) {
    const devices = [emptyLibrary(), emptyLibrary(), emptyLibrary()];
    const best = new Map(); // series -> highest chapter read anywhere
    const deleted = new Set();
    let now = 10_000;
    for (const id of ids) {
      const e = { ...baseEntry(now), id, slug: R.pick(slugs) };
      for (const d of devices) if (R.bool(0.4)) addEntry(d, structuredClone(e));
    }
    let server = emptyLibrary();
    for (let step = 0; step < 40; step++) {
      now += R.int(0, 3) * 10;
      const i = R.int(0, 2), d = devices[i];
      if (R.bool(0.3)) { server = mergeLibraries(server, d); devices[i] = structuredClone(server); continue; }
      const id = R.pick([...d.entries.keys()]);
      if (!id) continue;
      const e = d.entries.get(id);
      if (R.bool(0.08)) { deleteEntry(d, id, now); deleted.add(e.slug); continue; }
      if (R.bool(0.5)) editEntry(d, id, { folder: R.pick([1, 2, 4]) }, now);
      else { const c = (e.progress?.chap ?? 0) + R.int(1, 3); setProgress(d, id, c, { now }); best.set(e.slug, Math.max(best.get(e.slug) ?? 0, c)); }
    }
    const [x, y, z] = devices;
    // Not asserted: associativity over arbitrary device states. It does not hold (~0.2% of
    // rounds): a delete on one device and a second pin of the same series (its own id) on
    // another — the delete covers that pin only if the two pins were folded together before it
    // arrived, so the order of merges decides whether the series lives (docs/how-it-works.md, "One series,
    // one entry"). A copy deleted by a fold tombstone is also merged into its survivor only if
    // the two meet in the same merge. Through the server, the only way Shiori merges, every
    // device converges (asserted below).
    void z;
    assert.equal(libraryFingerprint(mergeLibraries(x, y)), libraryFingerprint(mergeLibraries(y, x)));
    for (let k = 0; k < 2; k++) for (let i = 0; i < 3; i++) { server = mergeLibraries(server, devices[i]); devices[i] = structuredClone(server); }
    for (const d of devices) assert.equal(libraryFingerprint(d), libraryFingerprint(server));
    const bySlug = new Map([...server.entries.values()].map((e) => [e.slug, e]));
    assert.equal(bySlug.size, server.entries.size, 'one entry per series');
    for (const [slug, c] of best) if (!deleted.has(slug)) assert.ok(bySlug.get(slug).progress.chap >= c, `read of ${slug} ch${c} lost (have ${bySlug.get(slug).progress.chap})`);
  }
});

test('offline edits of different fields on two devices both survive (folder here, tags there)', () => {
  const lib = emptyLibrary(); addEntry(lib, baseEntry(1000));
  const laptop = structuredClone(lib), desktop = structuredClone(lib);
  editEntry(laptop, ID, { folder: 4 }, 2000);            // moved to Completed
  editEntry(desktop, ID, { tags: ['Action', 'Murim'], score: 9 }, 3000); // later, other fields
  for (const r of [mergeLibraries(laptop, desktop), mergeLibraries(desktop, laptop)]) {
    const e = r.entries.get(ID);
    assert.equal(e.folder, 4);
    assert.deepEqual(e.tags, ['Action', 'Murim']);
    assert.equal(e.score, 9);
  }
  // the same field edited on both: the later edit wins
  const a = structuredClone(lib), b = structuredClone(lib);
  editEntry(a, ID, { folder: 2 }, 2000); editEntry(b, ID, { folder: 5 }, 2500);
  assert.equal(mergeLibraries(a, b).entries.get(ID).folder, 5);
  assert.equal(mergeLibraries(b, a).entries.get(ID).folder, 5);
  // removing a field is an edit too, and so is adding one the other side never had
  const c = structuredClone(lib), d = structuredClone(lib);
  editEntry(c, ID, { score: 7 }, 2000); editEntry(d, ID, { name: 'New name' }, 2100);
  const cd = mergeLibraries(c, d);
  assert.equal(cd.entries.get(ID).score, 7); assert.equal(cd.entries.get(ID).name, 'New name');
  editEntry(cd, ID, { score: undefined }, 2200);
  assert.equal('score' in mergeLibraries(cd, c).entries.get(ID), false);
});

test('bookkeeping per series is {r, f?, pm?, pf?, rs?, lm?, lw?}; older records (u, b, bumped r) read losslessly', () => {
  const lib = emptyLibrary(); addEntry(lib, baseEntry(1000));
  editEntry(lib, ID, { folder: 2 }, 2000);
  setProgress(lib, ID, 9, { now: 2100 });
  setLatest(lib, ID, 9, 2150);
  deleteEntry(structuredClone(lib), ID, 2200);
  const m = metaOf(lib.entries.get(ID), lib.meta.get(ID));
  for (const k of Object.keys(m)) assert.ok(['r', 'f', 'pm', 'pf', 'rs', 'lm', 'lw'].includes(k), `unexpected bookkeeping field ${k}`);
  assert.equal(m.r, 1000); // an edit does not move the base time; the field gets its own
  assert.deepEqual(m.f, { folder: 2000 });
  // an older record: r was bumped by the edit, b held the base, u the last activity
  const old = metaOf(baseEntry(1000), { r: 2000, b: 1000, f: { folder: 2000 }, u: 2100 });
  assert.deepEqual(old, { r: 1000, f: { folder: 2000 } });
  assert.deepEqual(metaOf(baseEntry(1000), { r: 1500 }), { r: 1500 });
});

test('a series deleted and pinned again stays as pinned: the old chapter of a folded copy, on a computer that was off, does not come back', () => {
  const copy = (id, chap, ts) => ({ ...baseEntry(ts), id, progress: { chap, ts }, createTs: ts });
  const pc1 = emptyLibrary(), pc2 = emptyLibrary();
  addEntry(pc1, copy('AAAAAAAAA1', 10, 100), 100); addEntry(pc2, copy('BBBBBBBBB1', 80, 200), 200);
  const one = mergeLibraries(pc1, pc2); // B folds into A; the second computer is off from here on
  assert.deepEqual([...one.entries.keys()], ['AAAAAAAAA1']);
  trashEntry(one, 'AAAAAAAAA1', Date.now() - 1000);
  addEntry(one, copy('CCCCCCCCC1', 1, Date.now()), Date.now());
  for (const m of [mergeLibraries(one, pc2), mergeLibraries(pc2, one)]) assert.deepEqual([...m.entries.values()].map((e) => [e.id, e.progress.chap]), [['CCCCCCCCC1', 1]]);
  // read on there after the delete: that still counts
  setProgress(pc2, 'BBBBBBBBB1', 90, { now: Date.now() + 1000 });
  for (const m of [mergeLibraries(one, pc2), mergeLibraries(pc2, one)]) assert.deepEqual([...m.entries.values()].map((e) => [e.id, e.progress.chap]), [['CCCCCCCCC1', 90]]);
});

test('deleted, restored, deleted again and pinned afresh: a computer off since the first delete does not bring the old chapter back', () => {
  const copy = (id, chap, ts) => ({ ...baseEntry(ts), id, progress: { chap, ts }, createTs: ts }), T = Date.now() - 10 * 86400e3, at = (d) => T + d * 86400e3;
  const one = emptyLibrary(); addEntry(one, copy('AAAAAAAAA1', 50, T), T);
  trashEntry(one, 'AAAAAAAAA1', at(1));
  const two = structuredClone(one);
  trashEntry(one, restoreEntry(one, 'AAAAAAAAA1', at(2)), at(3));
  addEntry(one, copy('ZZZZZZZZZ1', 1, at(4)), at(4));
  for (const m of [mergeLibraries(one, two), mergeLibraries(two, one)]) assert.deepEqual([...m.entries.values()].map((e) => [e.id, e.progress.chap]), [['ZZZZZZZZZ1', 1]]);
});

test('two series are never folded into one: ids after the ?, or in capitals and small letters, on a site Shiori does not know', () => {
  const pc = (id, slug, url) => { const l = emptyLibrary(); addEntry(l, { ...baseEntry(1000), id, siteId: 'toons.example', slug, url: `https://toons.example${url}` }, 1000); return l; };
  const both = (a, b) => [mergeLibraries(a, b), mergeLibraries(b, a)].map((m) => m.entries.size);
  const a = pc('AAAAAAAAA1', '/webtoon/weekday/detail', '/webtoon/weekday/detail?titleId=1');
  assert.deepEqual(both(a, pc('BBBBBBBBB1', '/webtoon/weekday/detail', '/webtoon/weekday/detail?titleId=2')), [2, 2]);
  assert.deepEqual(both(a, pc('BBBBBBBBB1', '/webtoon/weekday/detail', '/webtoon/weekday/detail?titleId=1')), [1, 1]);
  assert.deepEqual(both(pc('AAAAAAAAA1', '/manga/4UIh', '/manga/4UIh'), pc('BBBBBBBBB1', '/manga/4uiH', '/manga/4uiH')), [2, 2]);
});

test('a chapter read further on the other computer before your last one here, and not synced yet, survives delete and restore here; a correction does too', () => {
  const T = Date.now() - 10 * 86400e3, h = (n) => T + n * 3600e3, start = () => { const l = emptyLibrary(); addEntry(l, { ...baseEntry(T), id: 'AAAAAAAAA1', progress: { chap: 5, ts: T }, latest: { chap: 1223, ts: T }, createTs: T }, T); return l; };
  const chaps = (a, b) => [mergeLibraries(a, b), mergeLibraries(b, a)].map((m) => [...m.entries.values()].map((e) => e.progress.chap).join());
  const one = start(), two = start();
  setProgress(two, 'AAAAAAAAA1', 9, { now: h(1) }); setProgress(one, 'AAAAAAAAA1', 6, { now: h(2) }); setLatest(one, 'AAAAAAAAA1', 12, h(3));
  trashEntry(one, 'AAAAAAAAA1', h(4));
  // it syncs before the restore: its chapter goes to the trash
  const met = mergeLibraries(one, two), same = mergeLibraries(two, one);
  assert.equal(met.trash.AAAAAAAAA1.e.progress.chap, 9);
  assert.equal(libraryFingerprint(met), libraryFingerprint(same));
  // or after it
  const back = restoreEntry(one, 'AAAAAAAAA1', h(5));
  assert.deepEqual(chaps(one, two), ['9', '9']);
  assert.equal(one.meta.get(back).lw, 1223); // the wrong latest chapter you corrected stays known
  // set back here by hand after that read: that is your last word
  const set = start(); setProgress(set, 'AAAAAAAAA1', 2, { manual: true, now: h(2) });
  trashEntry(set, 'AAAAAAAAA1', h(4)); restoreEntry(set, 'AAAAAAAAA1', h(5));
  assert.deepEqual(chaps(set, two), ['2', '2']);
  // a trash without the times (a Shiori up to 0.8.4 wrote it last) loses to one with them, whichever side it is on
  const x = start(), y = start(); trashEntry(x, 'AAAAAAAAA1', h(4)); trashEntry(y, 'AAAAAAAAA1', h(4)); delete y.trash.AAAAAAAAA1.m;
  for (const m of [mergeLibraries(x, y), mergeLibraries(y, x)]) assert.ok(m.trash.AAAAAAAAA1.m);
});
