// Sites Shiori doesn't know (lib/shapes.js, tracker learnPage): reading counts whatever their chapter addresses look like
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seriesOf, locate, learnPage, genericPage, chapterSeries, trackVisit, readTarget, seriesLink } from '../src/lib/tracker.js';
import { titleChapter, titleNames, shapeOf, byShape, setTaught, taughtAll, teach, dropHash, pageOf } from '../src/lib/shapes.js';
import { emptyLibrary, addEntry } from '../src/lib/library.js';
import { keepUrl, anchorsIn, seriesUrl, chapterUrl, cleanName } from '../src/lib/adapters.js';
import { fetchChapters, applyChapters, canCheck } from '../src/lib/releases.js';

const H = 'https://reader.example', abs = (p) => H + p;
const pinned = (fields) => { const lib = emptyLibrary(); addEntry(lib, { id: 'A', siteId: 'reader.example', name: 'Solo', folder: 1, tags: [], ts: 1, createTs: 1, ...fields }, 1); return lib; };

// what, series page, chapter 5, chapter 6, title of chapter 5, and where chapter 6 is found (an id says no number: by the text on the series' page, or not at all)
const SITES = [
  ['chapter-5', '/manga/solo', '/manga/solo/chapter-5', '/manga/solo/chapter-6', 'Solo Chapter 5'],
  ['number only', '/manga/solo', '/manga/solo/5', '/manga/solo/6', 'Solo Chapter 5'],
  ['a series number', '/manga/1234', '/manga/1234/5', '/manga/1234/6', 'Solo Chapter 5'],
  ['c005', '/manga/solo', '/manga/solo/c005', '/manga/solo/c006', 'Solo Chapter 5'],
  ['/read/x/en/5', '/title/solo', '/read/solo/en/5', '/read/solo/en/6', 'Solo Ch. 5'],
  ['FoolSlide', '/series/solo/', '/read/solo/en/0/5/', '/read/solo/en/0/6/', 'Solo :: Chapter 5'],
  ['id only', '/series/solo', '/chapter/98121', '/chapter/98177', 'Solo Chapter 5', 'nowhere'],
  ['id under the series', '/series/solo', '/series/solo/98121', '/series/solo/98177', 'Solo Chapter 5', 'series page'],
  ['?titleId&no', '/webtoon/list?titleId=183559', '/webtoon/detail?titleId=183559&no=5', '/webtoon/detail?titleId=183559&no=6', 'Solo - 5화'],
  ['?id&chapter', '/manga?id=33', '/read?id=33&chapter=5', '/read?id=33&chapter=6', 'Solo Chapter 5'],
  ['#/ routes', '/#/manga/solo', '/#/manga/solo/5', '/#/manga/solo/6', 'Solo Chapter 5'],
  ['Spanish', '/manga/solo', '/manga/solo/capitulo-5', '/manga/solo/capitulo-6', 'Solo Capítulo 5'],
  ['French', '/manga/solo', '/manga/solo/chapitre-5', '/manga/solo/chapitre-6', 'Solo Chapitre 5'],
  ['Indonesian', '/komik/solo', '/komik/solo/bab-5', '/komik/solo/bab-6', 'Solo Bab 5'],
  ['an id before each chapter (mangapill)', '/manga/7529/solo', '/chapters/7529-10005000/solo-chapter-5', '/chapters/7529-10006000/solo-chapter-6', 'Solo Chapter 5'],
  ['_ch05 (Dynasty Scans)', '/series/solo_hero', '/chapters/solo_hero_ch05', '/chapters/solo_hero_ch06', 'Solo ch05'],
  ['bato', '/title/81-solo', '/title/81-solo/22-ch_5', '/title/81-solo/23-ch_6', 'Solo Chapter 5'],
];
for (const [what, series, five, six, title, next = 'chapter page'] of SITES) {
  test(`a site Shiori doesn't know, ${what}: the box, pinning from either page, reading on, its new chapters`, async () => {
    const chapterPage = { titles: [title], links: [[abs('/'), 'Home'], [abs('/genres/manga'), 'Manga'], [abs(series), 'Solo'], [abs('/series/other'), 'Other'], [abs(six), 'Next']] };
    const seriesPage = { titles: ['Solo - read manga'], links: [[abs('/series/other'), 'Other'], [abs(five), 'Chapter 5'], [abs(six), 'Chapter 6 2 days ago']] };
    const links = (p) => p.links.map(([l]) => l), fresh = () => setTaught([]);

    fresh(); learnPage(abs(five), chapterPage);
    assert.equal(seriesOf(abs(five)).chap, 5);
    assert.ok(genericPage(abs(five), { links: links(chapterPage), text: `${title} manga` }), 'the box on the chapter');
    // pinned from the chapter's page
    const s = seriesOf(abs(five)), home = seriesLink(s.slug, links(chapterPage));
    const lib = pinned({ slug: s.slug, url: home ? dropHash(home) : keepUrl(s.siteId, s.slug, null, abs(five)), progress: { chap: 5, slug: s.chapSlug, ts: 1 } });
    assert.equal(chapterUrl(lib.entries.get('A'), lib.entries.get('A').progress), abs(five)); // "Back to ch 5"
    if (next === 'chapter page') assert.equal(readTarget(lib, abs(five), links(chapterPage), 5)?.url, abs(six));
    // the browser was restarted, or it is the other computer: the library alone says how the site numbers its chapters
    fresh();
    assert.equal(locate(lib, abs(five)).match?.chap, 5);
    if (!/98177/.test(six)) assert.equal(locate(lib, abs(six)).match?.chap, 6);
    assert.notEqual(locate(lib, abs(series)).match?.kind, 'chapter');
    assert.equal(locate(lib, abs('/series/other')).entry, null);
    learnPage(abs(six), { ...chapterPage, titles: [title.replace('5', '6')] });
    assert.equal(trackVisit(lib, abs(six)), 'A');
    assert.equal(lib.entries.get('A').progress.chap, 6);

    // pinned from the series' page
    fresh(); learnPage(abs(series), seriesPage);
    const p = seriesOf(abs(series));
    assert.equal(p.chap, null);
    const slug = chapterSeries(p, links(seriesPage).join('\n'), abs(series));
    const lib2 = pinned({ slug, url: slug === p.slug ? keepUrl(p.siteId, slug, null, abs(series)) : abs(series), progress: { chap: 1, ts: 1 } }), e = lib2.entries.get('A');
    fresh(); learnPage(abs(five), chapterPage);
    assert.equal(locate(lib2, abs(series)).match?.kind, 'series');
    assert.equal(trackVisit(lib2, abs(five)), 'A');
    assert.equal(lib2.entries.get('A').progress.chap, 5);
    // release checks: from the series' page as the site sends it; a page after a # is never sent
    fresh();
    assert.equal(canCheck(e), !series.includes('#'));
    if (!series.includes('#')) {
      const html = seriesPage.links.map(([l, t]) => `<li><a class="x" href="${l.replace(H, '').replace(/&/g, '&amp;')}"><b>${t}</b></a></li>`).join('');
      const { chapters } = await fetchChapters(e, async () => html);
      if (next !== 'nowhere') assert.equal(applyChapters(e, chapters, 9, { complete: false }).latest.chap, 6);
    }
    fresh();
  });
}

test('titleChapter: the chapter a title names, in the languages manga sites use; a range is a list', () => {
  for (const [t, n] of [['Solo Chapter 5 - Read online', 5], ['Solo Ch.10.5', 10.5], ['Solo Capítulo 7 | Site', 7], ['Solo - Глава 12', 12], ['ソロ 第8話', 8], ['솔로 9화', 9], ['Solo Bölüm 3', 3], ['Solo Chương 4', 4],
    ['Solo Chapter 1-179 online', null], ['Solo Leveling 2', null], ['Batch 5', null], ['', null], [null, null]]) assert.equal(titleChapter(t), n, t);
  assert.deepEqual([titleNames('Read Solo Chapter 5 online | Num'), titleNames('Chapter 5 - Solo: Ragnarok'), titleNames('솔로 5화')], [['Solo', 'Num'], ['Solo', 'Ragnarok'], ['솔로']]);
  for (const s of ['Solo Capítulo 5', 'Solo Chapter 5 | Num', 'Solo - Chapter 5: The End - Site', 'Solo 5화']) assert.equal(cleanName(s, '', true), 'Solo', s);
});

test('a chapter number in an address counts only where it stands as one', () => {
  assert.equal(byShape('/manga/x/12', shapeOf('/manga/x/5', 5)), 12);
  assert.equal(byShape('/manga/x/10-5/', shapeOf('/manga/x/5/', 5)), 10.5);
  for (const other of ['/manga/y/12', '/manga/x/12/comments', '/manga/x/about', '/manga/x']) assert.equal(byShape(other, shapeOf('/manga/x/5', 5)), null, other);
  for (const [at, n] of [['/manga/level-5-hero', 5], ['/manga/x-5', 5], ['/x/1/1', 1], ['/chapter/5', 5], ['/manga/5', 5], ['/x/15', 5], ['/x/5', NaN]]) assert.equal(shapeOf(at, n), null, at);
});

test('learnPage: no wrong series, no wrong chapter', () => {
  setTaught([]);
  // a series' page whose title names its newest chapter; a series with a number for a name
  for (const [path, title] of [['/manga/solo', 'Solo Chapter 200 is out'], ['/series/solo-12', 'Solo Chapter 12'], ['/manga/12', 'Solo Chapter 12']]) {
    learnPage(abs(path), { titles: [title], links: [[abs(path), 'Solo'], [abs('/genres/manga'), 'Manga']] });
    assert.equal(seriesOf(abs(path)).chap, null, path);
  }
  // a second part of a series, named after the first: never a chapter of the first
  for (const path of ['/series/solo-leveling-2', '/chapter/98121', '/series/98121']) learnPage(abs(path), { titles: ['Solo Leveling 2 Chapter 6 | Site'], links: [[abs('/series/solo-leveling'), 'Solo Leveling']] });
  assert.deepEqual(taughtAll(), []);
  // other series' chapters in a side list; pages of a chapter list; another site's links
  learnPage(abs('/series/solo'), { titles: ['Solo'], links: [[abs('/chapter/777'), 'Chapter 9'], [abs('/series/other/31'), 'Chapter 31'], [abs('/series/solo/2'), '2'], ['https://else.example/series/solo/4', 'Chapter 4']] });
  assert.deepEqual(taughtAll(), []);
  // an address that says it itself is believed over a title a page has not replaced yet
  learnPage(abs('/manga/solo/chapter-6'), { titles: ['Solo Chapter 5'] });
  assert.equal(seriesOf(abs('/manga/solo/chapter-6')).chap, 6);
  learnPage(abs('/manga/solo/5'), { titles: ['Solo Chapter 5'] }); learnPage(abs('/manga/solo/6'), { titles: ['Solo Chapter 5'] });
  assert.equal(seriesOf(abs('/manga/solo/6')).chap, 6);
  // built-in sites have their own rules
  assert.equal(learnPage('https://asurascans.com/comics/solo-1a2b3c4d/chapter/5', { titles: ['Solo Chapter 7'] }), false);
  setTaught([]);
});

test('a chapter you type teaches only what its address says too', () => {
  setTaught([]);
  assert.equal(learnPage(abs('/manga/solo'), { typed: 12 }), false);
  assert.equal(learnPage(abs('/series/solo/98121'), { typed: 12 }), false);
  assert.equal(learnPage(abs('/manga/solo/12'), { typed: 12 }), true);
  assert.deepEqual([seriesOf(abs('/manga/solo/13')).slug, seriesOf(abs('/manga/solo/13')).chap], ['/manga/solo', 13]);
  setTaught([]);
});

test('a chapter at the start of a site of one series, noted by hand, is followed', () => {
  const lib = pinned({ slug: '/chapter-5', url: abs('/chapter-5/'), progress: { chap: 5, slug: '/chapter-5/', ts: 1 } });
  assert.equal(trackVisit(lib, abs('/chapter-6/')), 'A');
  assert.equal(locate(lib, abs('/about')).entry, null);
});

test('a page noted by hand whose address says it only after a ?', () => {
  const at = abs('/viewer?book=x7&sid=3'), lib = pinned({ slug: '/viewer?book=x7&sid=3', url: keepUrl('reader.example', '/viewer?book=x7&sid=3', null, at), progress: { chap: 5, ts: 1 } });
  assert.equal(lib.entries.get('A').url, at);
  assert.equal(locate(lib, at).entry?.id, 'A');
  assert.equal(locate(lib, abs('/viewer?book=x8&sid=3')).entry, null);
});

test('what was learnt survives the background\'s sleep, and a season keeps its own chapters', () => {
  setTaught([]); teach(new URL(abs('/manga/solo/5')), '/manga/solo', 5);
  const kept = JSON.parse(JSON.stringify(taughtAll())); setTaught([]); setTaught(kept);
  assert.equal(seriesOf(abs('/manga/solo/7')).chap, 7);
  setTaught([]);
  const lib = pinned({ slug: '/manga/solo', progress: { chap: 5, slug: '/manga/solo/season-2-chapter-5', ts: 1 } });
  assert.equal(readTarget(lib, abs('/manga/solo'), [abs('/manga/solo/season-2-chapter-6'), abs('/manga/solo/chapter-6')], 5).url, abs('/manga/solo/chapter-6'));
});

test('links and addresses: bounded, and only what names the page', () => {
  assert.deepEqual(anchorsIn('<a data-href="/no" href="/x?a=1&amp;b=2"> Chapter <b>5</b>\n</a><a>none</a><a href=\'//h.example/y\'>Y</a>', H), [[abs('/x?a=1&b=2'), 'Chapter 5'], ['https://h.example/y', 'Y']]);
  const t = Date.now(); anchorsIn('<a href="' + 'x'.repeat(5e5), H); anchorsIn('<a x>'.repeat(1e5), H); assert.ok(Date.now() - t < 2000);
  assert.equal(pageOf(new URL(abs('/manga/solo/chapter-5#/page/3'))), '/manga/solo/chapter-5');
  assert.equal(pageOf(new URL(abs('/read?id=3&chapter=5&page=2&utm_source=x'))), '/read?id=3&chapter=5');
  assert.equal(seriesUrl({ siteId: 'reader.example', slug: '/?id=3' }), abs('/?id=3'));
  assert.equal(keepUrl('reader.example', '/?id=3', null, abs('/read?chapter=5&id=3#top')), abs('/read?id=3'));
});
