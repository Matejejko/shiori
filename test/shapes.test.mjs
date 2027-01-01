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
    const s = seriesOf(abs(five)), home = seriesLink(s.slug, links(chapterPage), s.siteId);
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

test('mangadot.net, atsu.moe and chikari.moe, as their pages are (2027-01)', () => {
  const box = (url, p) => { setTaught([]); learnPage(url, p); return genericPage(url, { links: p.links.map(([l]) => l), text: `${p.titles[0]} ${p.about ?? ''}` }); };
  const at = (url) => { const s = seriesOf(url); return [s.slug, s.chap]; };
  // the series' page lists its chapters by links without a text; a chapter's page links back with "Ch. 1"
  const D = 'https://mangadot.net', dot = { titles: ['No Mercy — Chapter 1 | MangaDot', 'No Mercy — Chapter 1'], links: [[`${D}/manga/26226`, 'Ch. 1'], [`${D}/chapter/363823?source=user`, '']], now: ['Next chapter\nCh. 2', '1 / 11\n· 9%'] };
  assert.ok(box(`${D}/manga/26226`, { titles: ['No Mercy Manhwa – Read Online | MangaDot', 'No Mercy'], links: [[`${D}/chapter/363822?source=user`, 'Start Reading'], ['https://www.mangaupdates.com/series/udoxp8x/', ''], [`${D}/chapter/3917198?source=user`, ''], [`${D}/group/magusmanga`, 'MagusManga']] }));
  assert.ok(box(`${D}/chapter/363822?source=user`, dot));
  assert.deepEqual(at(`${D}/chapter/363822?source=user`), ['/manga/26226', 1]);
  assert.equal(seriesOf(`${D}/chapter/363822?source=user`).chapSlug, '/chapter/363822?source=user'); // "Back to ch 1" opens the same one
  assert.ok(!box(`${D}/manga/latest`, { titles: ['Latest manga'], links: [[`${D}/chapter/363822`, 'Chapter 5'], [`${D}/chapter/3917198`, 'Chapter 6']] }), 'a list of many series');
  // going on inside the page: the title is still the last chapter's for a moment
  learnPage(`${D}/chapter/363823?source=user`, dot); 
  learnPage(`${D}/chapter/363823?source=user`, { titles: ['No Mercy — Chapter 2 | MangaDot'], links: [[`${D}/manga/26226`, 'Ch. 2'], [`${D}/chapter/363824?source=user`, '']] });
  assert.deepEqual(at(`${D}/chapter/363823?source=user`), ['/manga/26226', 2]);
  // a reader that links two series says nothing of which it is
  setTaught([]); learnPage(`${D}/chapter/5555`, { ...dot, links: [...dot.links, [`${D}/manga/300`, 'Other']] });
  assert.deepEqual(taughtAll(), []);

  // no title: the chapter is on a button, the series in both addresses
  const A = 'https://atsu.moe', page = `${A}/read/4UIh/HSrXAc#rs=p:0`, atsu = { titles: ['', '', ''], links: [[`${A}/manga/4UIh`, 'Manhwa Info\nGot a Gallery in the Wild']], now: ['Chapter 1 / 20', 'Previous Chapter\nChapter 0 pre release', 'Next Chapter\nChapter 2', 'Chapters', '4'] };
  assert.ok(box(page, atsu));
  assert.deepEqual(at(page), ['/manga/4UIh', 1]);
  setTaught([]); learnPage(page, { ...atsu, now: ['Chapter 1', 'Chapter 2', 'Chapter 3'] }); // its list of chapters is open
  assert.deepEqual(taughtAll(), []);
  assert.ok(box(`${A}/manga/4UIh`, { titles: ['Got a Gallery in the Wild (Manhwa)'], links: [[`${A}/read/4UIh/zXH8dd`, 'Start reading'], [`${A}/manga/4UIh/moments`, 'Moments'], [`${A}/read/4UIh/1QOdT5`, 'Chapter 20\nVortex\n9 minutes ago'], [`${A}/read/4UIh/qj63Hi`, 'Chapter 19\nVortex\n4 days ago'], [`${A}/read/9x6iM/abcdef`, 'Chapter 3']] }));
  assert.deepEqual(at(`${A}/read/4UIh/1QOdT5`), ['/manga/4UIh', 20]);
  const lib = emptyLibrary(); addEntry(lib, { id: 'A', siteId: 'atsu.moe', slug: '/manga/4UIh', url: `${A}/manga/4UIh`, name: 'x', folder: 1, tags: [], progress: { chap: 18, ts: 1 } }, 1);
  assert.equal(readTarget(lib, `${A}/manga/4UIh`, [`${A}/read/4UIh/1QOdT5`, `${A}/read/4UIh/qj63Hi`], 18).url, `${A}/read/4UIh/qj63Hi`);
  assert.equal(trackVisit(lib, `${A}/read/4UIh/qj63Hi`), 'A');

  const S = 'https://chikari.moe/series/the-infinite-mage';
  assert.ok(box(`${S}/200`, { titles: ['Chapter 200 · The Infinite Mage · chikari.moe'], links: [[S, 'The Infinite Mage']] }));
  assert.deepEqual(at(`${S}/200`), ['/series/the-infinite-mage', 200]);
  assert.ok(box(S, { titles: ['The Infinite Mage · chikari.moe'], links: [[`${S}/200`, ''], [`${S}/199`, '']] }));
  setTaught([]);
});

test('titleChapter: the chapter a title names, in the languages manga sites use; a range is a list', () => {
  for (const [t, n] of [['Solo Chapter 5 - Read online', 5], ['Solo Ch.10.5', 10.5], ['Solo Capítulo 7 | Site', 7], ['Solo - Глава 12', 12], ['ソロ 第8話', 8], ['솔로 9화', 9], ['Solo Bölüm 3', 3], ['Solo Chương 4', 4],
    ['Solo Chapter 1-179 online', null], ['Solo Leveling 2', null], ['Batch 5', null], ['', null], [null, null]]) assert.equal(titleChapter(t), n, t);
  assert.deepEqual([titleNames('Read Solo Chapter 5 online | Num'), titleNames('Chapter 5 - Solo: Ragnarok'), titleNames('솔로 5화')], [['Solo', 'Num'], ['Solo', 'Ragnarok'], ['솔로']]);
  for (const s of ['Solo Capítulo 5', 'Solo Chapter 5 | Num', 'Solo - Chapter 5: The End - Site', 'Solo 5화']) assert.equal(cleanName(s, '', true), 'Solo', s);
});

test('titleChapter: seasons, volumes, names with numbers, two numbers (audit of 0.8.5)', () => {
  for (const [t, n] of [['一人之下 第2季 第15话', 15], ['第5巻 第42話', 42], ['Re:Zero Chapter 3: Truth of Zero Chapter 12', null], ['Solo Chapter 1,100', 1100], ['Solo Chapter 10,5', 10.5], ['Solo Chapter 6 - 100 Days Later', 6], ['Chapter 12 - 2 vs 1', 12],
    ['Solo Chapter 1 - 179 | Site', null], ['Solo Chapter 1-179', null], ['Chapter 1 - 179 Online', null], ['Latest chapter 3 hours ago', null], ['Chapter 20\nVortex\n9 minutes ago', 20], ['Chapter 6 2 days ago', 6], ['Solo Chapter 5 - Episode 5', 5]]) assert.equal(titleChapter(t), n, t);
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

test('one series never takes over the others of its site (audit of 0.8.5)', () => {
  const learn = (path, title, ...links) => { learnPage(abs(path), { titles: [title], links: links.map(([p, t]) => [p.startsWith('http') ? p : abs(p), t]) }); const s = seriesOf(abs(path)); return [s?.slug ?? null, s?.chap ?? null]; };
  setTaught([]);
  // the site's own folder before an id or a number is no series; the link with the title's name is
  for (const dir of ['capitulo', 'chapitre', 'baca', 'bab']) assert.deepEqual(learn(`/${dir}/98121`, 'Solo Chapter 5 | Site', ['/series/solo', 'Solo']), ['/series/solo', 5], dir);
  for (const path of ['/c/98121', '/app/chapter/98121', '/news/98121', '/komik/98121', '/xyz/98121', '/xyz/5', '/capitulo/5']) assert.equal(learn(path, 'Solo Chapter 5 | Site', ['/xyz', 'All'], ['/series/other', 'Other'])[1], null, path);
  assert.deepEqual(learn('/solo/98121', 'Solo Chapter 5 | Site', ['/solo', 'Solo']), ['/solo', 5]); // a series right under the site
  // nor the site's name or a genre, from its menu
  assert.equal(learn('/chapter/98122', 'Solo Chapter 5 | Manga', ['/genres/manga', 'Manga'], ['/manga/solo', 'Back to series'])[0], '/');
  assert.equal(learn('/chapter/98123', 'Solo Chapter 5 | Action | Site', ['/genre/action', 'Action'])[0], '/');
  assert.deepEqual(learn('/capitulo/98124', 'Solo Capítulo 5 | Mangas', ['/serie/solo', 'Solo']), ['/serie/solo', 5]);
  // an id after the ? is no chapter number
  assert.equal(shapeOf('/chapter?id=5', 5), null); assert.equal(shapeOf('/webtoon/detail?titleId=33&no=34', 33), null);
  assert.deepEqual(shapeOf('/webtoon/detail?titleId=33&no=34', 34), { pre: '/webtoon/detail?titleId=33&no=', post: '' });
  const lib = pinned({ slug: '/manga/solo', url: abs('/manga/solo'), progress: { chap: 5, slug: '/chapter?id=5', ts: 1 } });
  setTaught([]); assert.equal(trackVisit(lib, abs('/chapter?id=6')), null);
  // a series' address is on its own site, and no forum
  assert.equal(seriesLink('/manga/solo', ['https://evil.example/manga/solo', abs('/manga/solo')], 'reader.example'), abs('/manga/solo'));
  assert.equal(seriesLink('/read/solo', [abs('/forum/solo'), abs('/manga/solo')], 'reader.example'), abs('/manga/solo'));
  setTaught([]);
});

test('what is no chapter: comments, ids, a time, shops and lists (audit of 0.8.5)', () => {
  assert.equal(shapeOf('/manga/solo/6/comments', 6), null);
  assert.ok(shapeOf('/manga/solo/6/en', 6) && shapeOf('/manga/solo/6/2', 6));
  assert.equal(byShape('/manga/solo/48213', shapeOf('/manga/solo/5', 5)), null);
  setTaught([]);
  const links = (...l) => ({ links: l.map(abs), text: 'Comic Heroes manga' });
  assert.ok(!genericPage(abs('/shop/baseball-cap-5'), links('/shop/baseball-cap', '/shop/baseball-cap-6')));
  assert.ok(genericPage(abs('/manga/solo/cap-5'), links('/manga/solo', '/manga/solo/cap-6')));
  for (const list of ['/manga/page/2', '/manga/top-100', '/manga/genre/18']) assert.ok(!genericPage(abs(list), links('/chapter/98121', '/chapter/98122')), list);
  assert.equal(seriesLink('/read/top-floor-hero', [abs('/manga/top-floor-hero')], 'reader.example'), abs('/manga/top-floor-hero'));
  assert.ok(!genericPage('https://cats.moe/topic/5', { links: ['https://cats.moe/topic/5/1', 'https://cats.moe/topic/5/2'], text: 'Cats' }));
});

test('a series with accents in its address counts on a site of ids; long links teach nothing, fast', () => {
  for (const slug of ['/manga/café', '/manga/caf%C3%A9', abs('/manga/caf%C3%A9')]) {
    setTaught([]);
    const lib = pinned({ slug, url: abs('/manga/caf%C3%A9'), progress: { chap: 4, ts: 1 } });
    learnPage(abs('/manga/caf%C3%A9/98121'), { titles: ['Café Chapter 5'], links: [[abs('/manga/caf%C3%A9'), 'Café']] });
    assert.equal(trackVisit(lib, abs('/manga/caf%C3%A9/98121')), 'A', slug);
  }
  setTaught([]);
  const t = performance.now();
  learnPage(abs('/manga/solo'), { titles: ['Solo'], links: Array.from({ length: 3000 }, (_, i) => [abs(`/manga/solo/${i}${'-ch1'.repeat(500)}/zz/yy`), `Chapter ${i}`]) });
  assert.deepEqual(taughtAll(), []);
  assert.ok(performance.now() - t < 2000);
});
