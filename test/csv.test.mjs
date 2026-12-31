// CSV import and export: the parser, what a spreadsheet gets, and the merge rules (a series you have only moves forward).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportFixtures } from './helpers.mjs';
import { parseCsv, libraryCsv, planCsv, MAX_ROWS } from '../src/lib/csv.js';
import { planImport, emptyLibrary, addEntry, setProgress } from '../src/lib/library.js';
import { mergeLibraries } from '../src/lib/merge.js';

const NOW = Date.UTC(2026, 5, 1);
const lib1 = () => {
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'arena', slug: 'kept-series', url: 'https://arenascan.com/manga/kept-series/', name: 'Kept Series', id: 'KeptSeries', folder: 2, tags: ['Drama'], score: 7, progress: { chap: 10, ts: NOW - 864e5 }, ts: NOW - 864e5, createTs: NOW - 9e9 }, NOW - 864e5);
  return lib;
};

test('CSV parser: quotes, "" inside them, line breaks inside them, CRLF, a BOM; comma, semicolon or tab from the header', () => {
  assert.deepEqual(parseCsv('\ufeffa,b,c\r\n"x, ""y""",,"two\r\nlines"\r\nlast,row,').rows, [['a', 'b', 'c'], ['x, "y"', '', 'two\r\nlines'], ['last', 'row', '']]);
  assert.deepEqual(parseCsv('Name;URL\nA, B;https://x.example/a\n'), { rows: [['Name', 'URL'], ['A, B', 'https://x.example/a']], delim: ';' });
  assert.equal(parseCsv('Name\tURL\tChapter\nA\tu\t3').delim, '\t');
  assert.equal(parseCsv('"Name, title";URL\nA;https://x.example/a').delim, ';', 'a comma in a quoted header name is no separator');
  assert.throws(() => parseCsv('a,b\nfine,row\n"never closed,x\ny'), /^Error: row 3 opens a quote \("\) that is never closed/, 'not every row after it read as one cell');
  const t = performance.now();
  assert.throws(() => parseCsv('a,b\n"' + 'x'.repeat(5e6)), /never closed/); // 5 MB in one unclosed quote: no hang
  assert.ok(performance.now() - t < 2000);
  assert.throws(() => parseCsv('a\n' + 'r\n'.repeat(MAX_ROWS + 1)), /more than 20000 rows/);
});

test('Export CSV: a header, one row per series in library order, a BOM for Excel, no formulas from names or tags', () => {
  const lib = lib1();
  addEntry(lib, { siteId: 'e2e-x.example', slug: '/manga/evil', url: 'https://e2e-x.example/manga/evil', name: '=HYPERLINK("https://evil.example","Click")', id: 'EvilSeries', folder: 3, tags: ['+Cmd', 'Action'], ts: NOW, createTs: NOW }, NOW);
  const text = libraryCsv(lib);
  assert.ok(text.startsWith('\ufeffName,Address,Site,Folder,Chapter,Latest,Tags,Score,Started,Finished,Added,Last read\r\n'));
  const { rows } = parseCsv(text);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].slice(0, 5), ['Kept Series', 'https://arenascan.com/manga/kept-series/', 'arena', 'Hiatus', '10']);
  assert.equal(rows[2][0], '\'=HYPERLINK("https://evil.example","Click")', 'a spreadsheet shows it as text');
  assert.equal(rows[2][6], '\'+Cmd, Action');
  assert.match(rows[1][10], /^\d{4}-\d{2}-\d{2}$/);
});

test('Export CSV: in a spreadsheet that splits at ; or tabs too, a site\'s name, tag or address starts no cell with a formula; import takes the \' off again', () => {
  const lib = emptyLibrary(), add = (id, name, path, tags) => addEntry(lib, { siteId: 'x.example', slug: path, url: `https://x.example${path}`, name, id, folder: 1, tags, ts: NOW, createTs: NOW }, NOW);
  add('AAAAAAAAA1', 'Re;=1+1;z', '/manga/a;=3+3;z', ['Action', 'Tag;=2+2;z', 'Tab\t=4+4']);
  add('AAAAAAAAA2', '=Tab\t @SUM(1)', '/manga/b;v=1', []);
  add('AAAAAAAAA3', "It's; 'fine'", '/manga/c', ['Quoted; "=5+5"']); // some programs take a quote there as an opening one
  const text = libraryCsv(lib);
  for (const cell of text.split(/[;\t\r\n]/)) assert.doesNotMatch(cell, /^[\s"]*[=+\-@]/);
  const back = [...planCsv(emptyLibrary(), text, NOW).lib.entries.values()];
  assert.deepEqual(back.map((e) => [e.name, e.url]), [['Re;=1+1;z', 'https://x.example/manga/a;=3+3;z'], ['=Tab @SUM(1)', 'https://x.example/manga/b;v=1'], ["It's; 'fine'", 'https://x.example/manga/c']]);
});

test('CSV import, a series you have: only a further chapter; its folder, name, tags, score and dates stay', () => {
  const csv = 'Title,URL,Status,Progress,Genres,Rating\n'
    + 'Renamed?,https://arenascan.com/manga/kept-series/,Dropped,9,Horror,1\n'; // further back: nothing changes
  let p = planCsv(lib1(), csv, NOW);
  assert.deepEqual([p.summary.added.length, p.summary.updated.length, p.summary.unchanged], [0, 0, 1]);
  p = planCsv(lib1(), csv.replace(',9,', ',15.5,'), NOW);
  assert.deepEqual([p.summary.added.length, p.summary.updated.length, p.summary.unchanged], [0, 1, 0]);
  const e = p.lib.entries.get('KeptSeries');
  assert.equal(e.progress.chap, 15.5);
  assert.deepEqual([e.name, e.folder, e.tags, e.score], ['Kept Series', 2, ['Drama'], 7]);
  // its chapter page counts as the series too
  p = planCsv(lib1(), 'URL,Chapter\nhttps://arenascan.com/kept-series-chapter-12/,12\n', NOW);
  assert.equal(p.lib.entries.get('KeptSeries').progress.chap, 12);
  // "/kept-series-12/" could be "kept-series" ch 12 or "kept-series-12": left out, never a second copy
  p = planCsv(lib1(), 'URL,Chapter\nhttps://arenascan.com/kept-series-12/,12\n', NOW);
  assert.deepEqual([p.summary.added.length, p.summary.updated.length, p.summary.dropped], [0, 0, 1]);
  assert.match(p.summary.problems[0], /use the address of its series page/);
});

test('CSV import, new series: address on any site, folder by name or status word, dates, tags; rows without an address are listed', () => {
  const lib = lib1();
  lib.labels = { ...lib.labels, folder: { 2: { name: 'Paused for now', ts: 1 } } };
  const csv = [
    'series_name;series_url;reading_status;last_chapter_read;genres;score;start_date;finished;date added;last read',
    'Moon Sword;https://e2e-x.example/manga/moon-sword/chapter-3;plan_to_read;12,5;Action, Fantasy;8;2024-05-01;;2023-01-02;2024-06-01',
    'Your Folder;https://e2e-x.example/manga/yours;paused for now;;;;;;;',
    'Odd Folder;https://e2e-x.example/manga/odd;Someday;;;;05/01/2024;;;',
    ';https://e2e-x.example/manga/no-name-given;;0;;;;;;',
    'No Address;;Reading;3;;;;;;',
    'Home;https://e2e-x.example/;Reading;;;;;;;',
    ';;;;;;;;;',
  ].join('\r\n');
  const p = planCsv(lib, csv, NOW);
  const by = (slug) => [...p.lib.entries.values()].find((e) => e.slug === slug);
  const moon = by('/manga/moon-sword');
  assert.deepEqual([moon.name, moon.folder, moon.progress.chap, moon.tags, moon.score, moon.url], ['Moon Sword', 3, 12.5, ['Action', 'Fantasy'], 8, 'https://e2e-x.example/manga/moon-sword']);
  assert.deepEqual([moon.startTs, moon.createTs, moon.progress.ts], [new Date(2024, 4, 1).getTime(), new Date(2023, 0, 2).getTime(), new Date(2024, 5, 1).getTime()]);
  assert.equal(moon.endTs, undefined);
  assert.equal(by('/manga/yours').folder, 2, 'your own folder name');
  assert.equal(by('/manga/odd').folder, 1, 'an unknown folder: Reading');
  assert.equal(by('/manga/odd').startTs, undefined, 'a date it can\'t read is left empty');
  assert.deepEqual([by('/manga/no-name-given').name, by('/manga/no-name-given').progress], ['no name given', undefined] /* 0 read: not started */);
  assert.equal(p.summary.added.length, 4);
  assert.equal(p.summary.dropped, 2);
  assert.deepEqual(p.summary.problems, [
    'Row 4: no folder "Someday": put in Reading',
    'Row 4: Started "05/01/2024" is not a date like 2024-05-31: left empty',
    'Row 6: no address: left out',
    'Row 7: no series in "https://e2e-x.example/" (use the address of its series page): left out',
  ]);
  assert.throws(() => planCsv(lib, 'Name,Chapter\nA,1\n', NOW), /no Address column/);
});

test('CSV import, a series pinned on another computer that has not synced yet: that pin keeps its name, folder and tags; the further chapter counts', () => {
  const t0 = NOW - 6e5, other = emptyLibrary();
  addEntry(other, { siteId: 'asura', slug: 'solo-leveling-abc12345', url: 'https://asurascans.com/series/solo-leveling-abc12345', name: 'Solo Leveling', id: 'zzzzzzzzzz', folder: 1, tags: ['Action'], progress: { chap: 12, ts: t0 }, ts: t0, createTs: t0 }, t0);
  const here = planCsv(emptyLibrary(), 'Title,URL,Status,Progress,Genres\nNa Honjaman Level Up,https://asurascans.com/series/solo-leveling-abc12345,Dropped,30,Fantasy\n', NOW).lib;
  for (const m of [mergeLibraries(here, other), mergeLibraries(other, here)]) {
    const [e] = [...m.entries.values()];
    assert.deepEqual([m.entries.size, e.name, e.folder, e.tags, e.progress.chap], [1, 'Solo Leveling', 1, ['Action'], 30]);
  }
});

test('CSV import: a new series\' id can\'t be worked out from its address (a shared backup could aim at it), and the dry run and the import agree', () => {
  const csv = 'URL\nhttps://asurascans.com/series/solo-leveling-abc12345\n';
  const id = (device) => [...planCsv(emptyLibrary(), csv, NOW, device).lib.entries.keys()][0];
  assert.equal(id('device-1'), id('device-1'), 'the same on one computer');
  assert.notEqual(id('device-1'), id('device-2'));
});

test('CSV import: a date that is no real day (0000-00-00, 2024-02-31) is left empty with a warning, not rolled over', () => {
  const rows = ['0000-00-00', '2024-00-00', '2024-02-31', '2024-13-45', '1899-12-31', '2024-02-31T10:00:00Z', '2024-02-29', '2024-05-31T10:00:00+02:00'];
  const { summary, lib } = planCsv(emptyLibrary(), `Name,URL,Started\n${rows.map((d, i) => `S${i},https://d.example/manga/s${i},${d}`).join('\n')}\n`, NOW);
  const started = [...lib.entries.values()].map((e) => e.startTs);
  assert.deepEqual(started.slice(0, 6), Array(6).fill(undefined));
  assert.deepEqual(started.slice(6), [new Date(2024, 1, 29).getTime(), Date.UTC(2024, 4, 31, 8)]);
  assert.equal(summary.problemCount, 6);
  assert.match(summary.problems[0], /^Row 2: Started "0000-00-00" is not a date like 2024-05-31: left empty$/);
});

test('CSV import: a date with a space before its time (2024-05-31 10:00:00, as databases write it) is read', () => {
  const { summary, lib } = planCsv(emptyLibrary(), 'Name,URL,Chapter,Started,Last read\nS,https://d.example/manga/s,3,2024-05-31 10:00:00,2024-06-01 08:00\n', NOW);
  const [e] = lib.entries.values();
  assert.deepEqual([e.startTs, e.progress.ts, summary.problemCount], [new Date(2024, 4, 31, 10).getTime(), new Date(2024, 5, 1, 8).getTime(), 0]);
});

test('CSV import: a name without control characters or U+202E (which turns the text after it around), as Pin and Add series', () => {
  const { lib } = planCsv(emptyLibrary(), 'Name,URL\n"Evil\u202Eoll\u0007 ",https://d.example/manga/a\n,https://d.example/manga/%E2%80%AEtxt.exe\n', NOW);
  assert.deepEqual([...lib.entries.values()].map((e) => e.name), ['Eviloll', 'txt.exe']);
});

test('CSV import: of two columns for one thing, the more specific wins (Reading Status over Status, Chapters read over Chapter)', () => {
  const { lib } = planCsv(emptyLibrary(), 'Title,URL,Status,Reading Status\nX,https://d.example/manga/x,Completed,Reading\nY,https://d.example/manga/y,Hiatus,Plan to read\n', NOW);
  assert.deepEqual([...lib.entries.values()].map((e) => [e.name, e.folder]), [['X', 1], ['Y', 3]]);
  const have = planCsv(lib1(), 'Title,URL,Chapter,Chapters read\nKept,https://arenascan.com/manga/kept-series/,120,11\n', NOW).lib;
  assert.equal(have.entries.get('KeptSeries').progress.chap, 11);
});

test('CSV import: one series written with www. and without, on a site Shiori doesn\'t know, is one series', () => {
  const { summary, lib } = planCsv(emptyLibrary(), 'Name,URL,Chapter\nSolo,https://www.y.example/manga/solo,3\nSolo,https://y.example/manga/solo/chapter-7,7\n', NOW);
  assert.deepEqual([summary.added.length, lib.entries.size, [...lib.entries.values()][0].progress.chap], [1, 1, 7]);
});

test('Export CSV, then import it into another library: names and tags come back without the \' that kept them from being formulas', () => {
  const src = emptyLibrary();
  addEntry(src, { siteId: 'x.example', slug: '/manga/anima', url: 'https://x.example/manga/anima', name: '+Anima', id: 'AAAAAAAAA1', folder: 1, tags: ['-Ish', 'Action'], ts: NOW - 1e6 }, NOW - 1e6);
  addEntry(src, { siteId: 'x.example', slug: '/manga/kaguya', url: 'https://x.example/manga/kaguya', name: '@Kaguya', id: 'AAAAAAAAA2', folder: 1, ts: NOW - 1e6 }, NOW - 1e6);
  const csv = libraryCsv(src);
  assert.match(csv, /'\+Anima/);
  const back = [...planCsv(emptyLibrary(), csv, NOW).lib.entries.values()].map((e) => [e.name, e.tags]);
  assert.deepEqual(back, [['+Anima', ['-Ish', 'Action']], ['@Kaguya', []]]);
});

test('CSV import: a tracker\'s page (MyAnimeList, MangaUpdates, AniList…) is no series to add: left out, with a warning', () => {
  const csv = 'Title,URL,Chapters read\nOne Piece,https://www.mangaupdates.com/series/pb8uwds/one-piece,1100\nDeath Note,https://myanimelist.net/manga/21/Death_Note,50\nBerserk,https://anilist.co/manga/30002/Berserk,370\n';
  const { summary } = planCsv(emptyLibrary(), csv, NOW);
  assert.deepEqual([summary.added.length, summary.dropped, summary.problems[1]], [0, 3, 'Row 3: myanimelist.net is a tracker, not a site you read on (use the series\' address on the site you read it on): left out']);
});

test('CSV import: an address without https:// is called that, not "no series"', () => {
  const { summary } = planCsv(emptyLibrary(), 'Name,URL\nSolo,asurascans.com/series/solo-leveling-abc12345\n', NOW);
  assert.deepEqual(summary.problems, ['Row 2: "asurascans.com/series/solo-leveling-abc12345" is not a full address (https://…): left out']);
});

test('CSV import: at most 80 tags a series, as Pin; a status word is only one Shiori knows ("constructor" is none)', () => {
  const tags = Array.from({ length: 200 }, (_, i) => `t${i}`).join(', ');
  const { summary, lib } = planCsv(emptyLibrary(), `Name,URL,Status,Tags\nA,https://d.example/manga/a,constructor,"${tags}"\n`, NOW);
  const [e] = [...lib.entries.values()];
  assert.deepEqual([e.tags.length, e.tags[79], e.folder, summary.problems], [80, 'T79', 1, ['Row 2: no folder "constructor": put in Reading']]);
});

test('CSV import, a row without a Last read date: read at a time not known (0), not "just now"; exported as an empty cell', () => {
  const { lib } = planCsv(emptyLibrary(), 'Name,URL,Chapter\nA,https://d.example/manga/a,5\n', NOW);
  const [e] = [...lib.entries.values()];
  assert.equal(e.progress.ts, 0);
  assert.match(libraryCsv(lib), /\r\nA,https:\/\/d\.example\/manga\/a,d\.example,Reading,5,,,,,,2026-06-0[12],\r\n$/);
});

test('CSV import: a series on two rows is read when the row with the further chapter says, not "just now"', () => {
  const at = (csv) => [...planCsv(emptyLibrary(), `URL,Chapter,Last read\n${csv}`, NOW).lib.entries.values()].map((e) => [e.progress.chap, e.progress.ts]);
  const day = new Date(2024, 4, 31).getTime();
  assert.deepEqual(at('https://d.example/manga/a,3,2023-01-01\nhttps://d.example/manga/a,7,2024-05-31\n'), [[7, day]]);
  assert.deepEqual(at('https://d.example/manga/a,7,2024-05-31\nhttps://d.example/manga/a,3,2025-01-01\n'), [[7, day]]);
  assert.deepEqual(at('https://d.example/manga/a,3,\nhttps://d.example/manga/a,7,\n'), [[7, 0]]);
});

test('CSV import: the dry run and the import agree (same ids); two rows of one series count once; a deleted id is not reused', () => {
  const csv = 'URL,Chapter\nhttps://e2e-x.example/manga/twice,3\nhttps://e2e-x.example/manga/twice/chapter-7,7\n';
  const a = planCsv(emptyLibrary(), csv, NOW), b = planCsv(emptyLibrary(), csv, NOW + 5000);
  assert.equal(a.summary.planId, b.summary.planId);
  assert.equal(a.summary.added.length, 1);
  const id = a.summary.added[0].id;
  assert.equal(a.lib.entries.get(id).progress.chap, 7);
  const gone = emptyLibrary();
  gone.tombs.set(id, NOW);
  assert.notEqual(planCsv(gone, csv, NOW).summary.added[0].id, id);
});

test('Export CSV, then import it into the same library: nothing changes (every fixture export)', () => {
  for (const fx of exportFixtures()) {
    const { lib } = planImport(emptyLibrary(), new Set(), fx.text, 'replace', NOW);
    const p = planCsv(lib, libraryCsv(lib), NOW);
    assert.deepEqual([p.summary.added.map((x) => x.name), p.summary.updated.map((x) => x.name)], [[], []], fx.name);
    assert.equal(p.summary.unchanged + p.summary.dropped, lib.entries.size, `${fx.name}: every series is in the file`);
  }
});

test('a CSV that is not UTF-8 (Excel\'s "CSV" on Windows) says so: its accents arrived as �', () => {
  const p = planCsv(emptyLibrary(), 'Name,URL\nCaf\uFFFD Noir,https://arenascan.com/manga/cafe-noir/\n', NOW);
  assert.equal(p.summary.added.length, 1);
  assert.ok(p.summary.problems.some((m) => /not UTF-8/.test(m)), JSON.stringify(p.summary.problems));
  assert.deepEqual(planCsv(emptyLibrary(), 'Name,URL\nCafé Noir,https://arenascan.com/manga/cafe-noir/\n', NOW).summary.problems, []);
});

test('a site that tells its series apart only after the ? (?titleId=): a row never moves another series on', () => {
  const lib = emptyLibrary(), at = (id) => `https://comic.naver.com/webtoon/list?titleId=${id}`;
  addEntry(lib, { siteId: 'comic.naver.com', slug: '/webtoon/list', url: at(1), name: 'Mine', folder: 1, tags: [], ts: 5, createTs: 5, id: 'AAAAAAAAA1', progress: { chap: 10, ts: 5 } }, 5);
  const p = planCsv(lib, `Name,URL,Chapter\nOther,${at(2)},600\nMine,${at(1)}&page=2,12\n`, NOW);
  assert.deepEqual([[...p.lib.entries.values()].map((e) => [e.name, e.progress.chap]), p.summary.dropped, p.summary.fileEntries], [[['Mine', 12], ['Other', 600]], 0, 2]);
  // a path with a name of its own: which part says the series is not known, so the row is left out
  const odd = (id) => `https://app.example/my-shelf?titleId=${id}`, lib2 = emptyLibrary();
  addEntry(lib2, { siteId: 'app.example', slug: '/my-shelf', url: odd(1), name: 'Mine', folder: 1, tags: [], ts: 5, createTs: 5, id: 'AAAAAAAAA1', progress: { chap: 10, ts: 5 } }, 5);
  const p2 = planCsv(lib2, `Name,URL,Chapter\nOther,${odd(2)},600\n`, NOW);
  assert.deepEqual([[...p2.lib.entries.values()].map((e) => e.progress.chap), p2.summary.dropped], [[10], 1]);
  assert.match(p2.summary.problems[0], /Row 2: .*titleId=2.* “Mine” only after the \?/);
});

test('a series you have that a CSV moves on was read when the file says, not just now; it still counts in a sync with a chapter you set back', () => {
  const DAY = 86400e3, was = NOW - 90 * DAY, on = (d) => new Date(d).toISOString();
  const read = (last, ts = was) => {
    const lib = emptyLibrary();
    addEntry(lib, { siteId: 'arena', slug: 'solo-max', name: 'Solo Max', folder: 1, tags: [], ts, createTs: ts, id: 'AAAAAAAAA1', progress: { chap: 30, ts } }, ts);
    setProgress(lib, 'AAAAAAAAA1', 10, { manual: true, now: ts + 5 });
    const out = planCsv(lib, `URL,Chapter,Last read\nhttps://arenascan.com/manga/solo-max/,12,${last}\n`, NOW).lib;
    for (const m of [mergeLibraries(lib, out), mergeLibraries(out, lib)]) assert.equal(m.entries.get('AAAAAAAAA1').progress.chap, 12);
    return out.entries.get('AAAAAAAAA1').progress.ts;
  };
  assert.equal(read(on(NOW - 30 * DAY)), NOW - 30 * DAY);
  assert.equal(read(on(NOW - 200 * DAY)), was + 6); // (before the chapter you had: no news)
  assert.equal(read(''), was + 6);
});

test('a title with "Episode 1" in it is a series, no chapter of a shorter one: two of them stay two, also from Shiori\'s own CSV; unclear ones are left out', () => {
  const at = (n) => `https://toons.example/manga/umineko-episode-${n}`, csv = `Name,Address,Chapter\nUmineko Episode 1: Legend,${at('1-legend')},9\nUmineko Episode 2,${at(2)}/,3\n`;
  const { lib, summary } = planCsv(emptyLibrary(), csv, NOW), list = (l) => [...l.entries.values()].map((e) => [e.slug, e.progress.chap]);
  assert.deepEqual([list(lib), summary.problems], [[['/manga/umineko-episode-1-legend', 9], ['/manga/umineko-episode-2', 3]], []]);
  assert.deepEqual(list(planCsv(emptyLibrary(), libraryCsv(lib), NOW).lib), list(lib));
  assert.equal(planCsv(lib, libraryCsv(lib), NOW).summary.unchanged, 2);
  // the name doesn't say so: the second one's chapter does not go to the first
  const unclear = planCsv(emptyLibrary(), `Name,Address,Chapter\nLegend,${at('1-legend')},9\nTurn,${at('2-turn')},30\n`, NOW);
  assert.deepEqual([[...unclear.lib.entries.values()].map((e) => [e.name, e.progress.chap]), unclear.summary.dropped, unclear.summary.fileEntries], [[['Legend', 9]], 1, 1]);
  assert.match(unclear.summary.problems[0], /^Row 3: .*looks like a chapter of “Legend”/);
  // chapters of one series are still that series
  const one = planCsv(emptyLibrary(), 'Name,Address,Chapter\nSolo,https://toons.example/solo-chapter-3-the-end,3\nSolo,https://toons.example/solo-chapter-4,4\n', NOW);
  assert.deepEqual([list(one.lib), one.summary.dropped], [[['/solo', 4]], 0]);
});

test('a row named like a chapter\'s page ("Solo Leveling Chapter 5", a bookmark) is that chapter of the series, not a series; Shiori\'s own CSV keeps a series that is named so', () => {
  const row = (n, title = `Solo Leveling Chapter ${n}`) => `${title},https://toons.example/solo-leveling-chapter-${n}/,${n}\n`, head = 'Name,Address,Chapter\n';
  const list = (l) => [...l.entries.values()].map((e) => [e.name, e.slug, e.progress.chap]);
  const has = emptyLibrary();
  addEntry(has, { siteId: 'toons.example', slug: '/solo-leveling', name: 'Solo Leveling', folder: 1, progress: { chap: 3, ts: 5 }, ts: 5, createTs: 5, id: 'AAAAAAAAA1' }, 5);
  assert.deepEqual(list(planCsv(has, head + row(5) + row(6), NOW).lib), [['Solo Leveling', '/solo-leveling', 6]]);
  const { lib, summary } = planCsv(emptyLibrary(), head + row(5) + row('6-5', 'Solo Leveling - Chapter 6.5').replace(',6-5', ',6.5'), NOW);
  assert.deepEqual([list(lib), summary.problems], [[['Solo Leveling', '/solo-leveling', 6.5]], []]);
  // pinned as a series of its own (its chapters are under its address): there and back
  const own = emptyLibrary();
  addEntry(own, { siteId: 'toons.example', slug: '/final-chapter-3', name: 'Final Chapter 3', folder: 1, progress: { chap: 9, ts: 5 }, ts: 5, createTs: 5, id: 'AAAAAAAAA2' }, 5);
  assert.deepEqual(list(planCsv(emptyLibrary(), libraryCsv(own), NOW).lib), list(own));
});

test('a list of bookmarks (no Chapter column, or an empty cell): the chapter is the one in the address, forward only, and not in the name', () => {
  const at = (n, s = 'solo-leveling') => `https://arenascanz.example/${s}-chapter-${n}/`;
  const list = (l) => [...l.entries.values()].map((e) => [e.name, e.slug, e.progress?.chap]);
  const plan = (csv, lib = emptyLibrary()) => planCsv(lib, csv, NOW), rows = (l) => list(plan(`Title,URL\n${l.join('\n')}\n`).lib);
  // was: one series "Solo Leveling Chapter 1", not started, no warning
  assert.deepEqual(rows([1, 2, 10, 5].map((n) => `Solo Leveling Chapter ${n} - Arena Scanz,${at(n)}`)), [['Solo Leveling', '/solo-leveling', 10]]);
  assert.deepEqual(rows(['Berserk Chapter 5,https://www.mangaread.org/manga/berserk/chapter-5/']), [['Berserk', 'berserk', 5]]); // a built-in site
  assert.deepEqual(rows([`Chapter 5,${at(5)}`]), [['solo leveling', '/solo-leveling', 5]]);
  // the file's own chapter counts, not the address's; a name without that chapter in it stays as it is
  assert.deepEqual(list(plan(`Title,URL,Chapter\nRead or Die,${at(5)},3\nFinal Chapter 3,https://arenascanz.example/final-chapter-3/chapter-9/,\n`).lib), [['Read or Die', '/solo-leveling', 3], ['Final Chapter 3', '/final-chapter-3', 9]]);
  // a series you have: on to that chapter, never back; one whose own address ends in "chapter-3" is not on chapter 3
  const has = emptyLibrary();
  for (const [id, name, slug, chap] of [['AAAAAAAAA1', 'Solo', '/solo-leveling', 7], ['AAAAAAAAA2', 'Final Chapter 3', '/final-chapter-3', 1]]) addEntry(has, { siteId: 'arenascanz.example', slug, name, folder: 1, progress: { chap, ts: 5 }, ts: 5, createTs: 5, id }, 5);
  const with5 = plan(`Title,URL\nx,${at(5)}\nFinal Chapter 3,https://arenascanz.example/final-chapter-3/\n`, has);
  assert.deepEqual([with5.summary.unchanged, with5.summary.added.length], [2, 0]);
  assert.deepEqual(list(plan(`Title,URL\nx,${at(8)}\n`, has).lib)[0], ['Solo', '/solo-leveling', 8]);
});

test('Export CSV: a NUL in front does not hide a formula (LibreOffice drops it, and ran what came after)', () => {
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'arena', slug: 'solo', name: '\0=1+41', folder: 1, tags: ['\0=2+2x', 'a;\0=3+3'], ts: 5, createTs: 5, id: 'AAAAAAAAA1' }, 5);
  const row = libraryCsv(lib).split('\r\n')[1];
  assert.ok(!row.includes('\0') && row.startsWith("'=1+41,") && row.includes("'=2+2x") && row.includes("a;'=3+3"), JSON.stringify(row));
});

test('CSV import from another tracker: Excel\'s sep= line, scores up to 100, 0 for "none yet", and the columns it does not use', () => {
  const p = planCsv(emptyLibrary(), 'sep=;\r\nTitle;URL;Current chapter;Score;Volumes\r\nA;https://x.example/manga/a;7;85;2\r\nB;https://x.example/manga/b;0;0;\r\nC;;1;;\r\n', NOW);
  const [a, b] = [...p.lib.entries.values()];
  assert.deepEqual([a.progress.chap, a.score, b.progress, b.score], [7, 8.5, undefined, undefined]);
  assert.deepEqual(p.summary.problems, ['Not used: "volumes"', 'The scores in this file go up to 100: each is divided by 10', 'Row 5: no address: left out']);
  assert.equal(p.summary.added[0].at, 'https://x.example/manga/a/'); // the dry run shows where an unknown site's series is
  // Shiori's own export keeps what it says: started over (0), a score of 0
  const lib = emptyLibrary();
  addEntry(lib, { siteId: 'asura', slug: 'x-1', name: 'X', folder: 1, tags: [], progress: { chap: 0, ts: 5 }, score: 0, id: 'Xxxxxxxxx1' }, 5);
  const [x] = [...planCsv(emptyLibrary(), libraryCsv(lib), NOW).lib.entries.values()];
  assert.deepEqual([x.progress.chap, x.score], [0, 0]);
});
