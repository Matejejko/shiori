import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeReading } from '../src/lib/stats.js';
import { mergeDays, mergeLibraries } from '../src/lib/merge.js';
import { emptyLibrary, countRead, dayKey } from '../src/lib/library.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();

test('reading log: per-device counts merge by max and sum across devices', () => {
  const a = emptyLibrary(), b = emptyLibrary();
  for (let i = 0; i < 3; i++) countRead(a, 'laptop', at(2026, 11, 20));
  countRead(b, 'desktop', at(2026, 11, 20)); countRead(b, 'desktop', at(2026, 11, 21));
  const ab = mergeLibraries(a, b), ba = mergeLibraries(b, a);
  assert.deepEqual(ab.days, ba.days);
  assert.deepEqual(mergeLibraries(ab, a).days, ab.days); // re-syncing the same counts does not add them twice
  const old = structuredClone(a); countRead(a, 'laptop', at(2026, 11, 20));
  assert.equal(mergeLibraries(ab, mergeLibraries(old, a)).days.laptop['2026-11-20'], 4);
  const r = computeReading(ab.days, at(2026, 11, 21));
  assert.equal(r.today, 1); assert.equal(r.week, 5); assert.equal(r.streak, 2);
  assert.equal(dayKey(at(2026, 1, 5)), '2026-01-05');
  assert.deepEqual(mergeDays({ x: { '2026-01-01': 2 } }, { x: { '2026-01-01': 1 }, y: 'junk' }), { x: { '2026-01-01': 2 } });
});

test('reading log: streaks, month/year totals, Monday weeks', () => {
  const days = { d: { '2026-11-02': 4, '2026-11-03': 1, '2026-11-04': 2, '2026-11-24': 3, '2026-11-25': 5, '2025-12-31': 9 } };
  const r = computeReading(days, at(2026, 11, 26)); // Thursday; nothing read today yet
  assert.equal(r.today, 0);
  assert.equal(r.streak, 2, 'alive from yesterday');
  assert.equal(r.longest, 3);
  assert.equal(r.month, 15);
  assert.equal(r.year, 15);
  assert.equal(r.week, 8);
  assert.equal(r.perWeek.length, 12);
  assert.equal(new Date(r.perWeek.at(-1).start).getDay(), 1);
  assert.equal(r.perWeek.at(-1).chapters, 8);  // Mon 23 – Sun 29
  assert.equal(r.perWeek.at(-4).chapters, 7);  // Mon 2 – Sun 8
  assert.equal(computeReading(days, at(2026, 11, 28)).streak, 0);
  assert.equal(computeReading({}, at(2026, 11, 28)).since, null);
});

test('reading log by day (last 30) and by month (last 12), summed over every device', () => {
  const days = { a: { '2026-11-26': 2, '2026-10-28': 1, '2026-10-27': 50, '2025-12-31': 9, '2025-12-01': 1, '2025-11-30': 7 }, b: { '2026-11-26': 3, '2026-11-02': 4 } };
  const r = computeReading(days, at(2026, 11, 26));
  assert.equal(r.perDay.length, 30);
  assert.equal(new Date(r.perDay.at(-1).start).getDate(), 26, 'today last');
  assert.equal(new Date(r.perDay[0].start).toDateString(), new Date(2026, 9, 28).toDateString(), '30 days back, today included');
  assert.deepEqual([r.perDay.at(-1).chapters, r.perDay.at(-2).chapters, r.perDay[0].chapters], [5, 0, 1]); // both devices; a day with nothing; Oct 27 is outside
  assert.equal(r.perDay.reduce((s, d) => s + d.chapters, 0), 10);
  assert.equal(r.perMonth.length, 12);
  assert.deepEqual(r.perMonth.map((m) => new Date(m.start).getMonth() + 1), [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(new Date(r.perMonth[0].start).getFullYear(), 2025);
  assert.deepEqual([r.perMonth[0].chapters, r.perMonth.at(-2).chapters, r.perMonth.at(-1).chapters], [10, 51, 9]); // Dec 2025 (Nov 30 2025 is outside), October, November
  // across New Year: January's months reach back into last year
  assert.deepEqual(computeReading(days, at(2027, 1, 3)).perMonth.slice(-3).map((m) => m.chapters), [9, 0, 0]);
});

test('read-before-pin memory: merges in any order, keeps the furthest chapter, prunes the same way everywhere', async () => {
  const { mergeSeen } = await import('../src/lib/merge.js');
  const { SEEN_MAX, SEEN_TTL } = await import('../src/lib/tracker.js');
  const day = 86400e3, T = Date.UTC(2026, 10, 27);
  const a = { 'arena|x': { chap: 23, slug: 'x-chapter-23', ts: T - day }, 'thunder|y': { chap: 5, ts: T - SEEN_TTL - 2 * day }, 'www.handbook.example|/chapter-4': { chap: 4, ts: T } };
  const b = { 'arena|x': { chap: 20, slug: 'x-chapter-20', ts: T }, 'asura|z': { chap: 7, ts: T } };
  const c = Object.fromEntries(Array.from({ length: SEEN_MAX }, (_, i) => [`comix|n${i}`, { chap: 1, ts: T - day - i }]));
  for (const [x, y, z] of [[a, b, c], [b, c, a], [c, a, b]]) {
    assert.deepEqual(mergeSeen(mergeSeen(x, y), z), mergeSeen(a, mergeSeen(b, c)));
  }
  const m = mergeSeen(a, b);
  assert.deepEqual(m['arena|x'], { chap: 23, slug: 'x-chapter-23', ts: T }); // furthest chapter, latest time
  assert.equal(m['thunder|y'], undefined);
  assert.equal(m['www.handbook.example|/chapter-4'], undefined, 'unknown sites are not remembered');
  assert.equal(Object.keys(mergeSeen(m, c)).length, SEEN_MAX);
});

test('stats: a series read unpinned on one device and pinned on another counts once', async () => {
  const { computeStats } = await import('../src/lib/stats.js');
  const now = Date.now();
  const entries = [{ siteId: 'arena', slug: 'pinned-one', progress: { chap: 30, ts: now }, folder: 1 }];
  const seen = { 'arena|pinned-one': { chap: 23, ts: now }, 'arena|other': { chap: 10, ts: now } };
  const s = computeStats(entries, seen, now);
  assert.equal(s.chapters, 30);
  assert.equal(s.chaptersAll, 40);
  assert.equal(s.unpinnedSeries, 1);
});
