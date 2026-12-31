// Site adapters as data. Hosts, title bases and trailing slashes are MangaPin's own
// (sites.json, MangaPin web app 6.14.0, fetched 2026-11-23); URL shapes and chapter-list
// methods were checked against the live sites the same day (fixtures: test/fixtures/sites/).
//
// Per site:
//   host, mirrors[], legacyHosts[]   hostnames (first = canonical for building URLs)
//   seriesRe[], chapterRe[]          regex sources matched against URL.pathname. Named groups:
//                                      slug  = MangaPin `slug`
//                                      cslug = MangaPin chapter slug (progress.slug / next.slug):
//                                              everything after readerBase/<slug>/, like MangaPin
//                                      chap  = chapter number as written in the URL
//                                      cid   = numeric chapter id if present
//   seriesUrl                        path template; {slug} {cslug} {chap} {cid} {slugBase}
//   chapterUrl[]                     path templates, first one whose fields are known wins
//   chapSep                          how decimals are written when building from a number
//   slugKey(slug)                    volatile parts removed, for fuzzy matching
//   slugBase(slug)                   slug as the site's APIs / redirects want it
//   linkSlug                         'base' -> user-facing links use slugBase (redirects to current)
//   list                             how release checks fetch the chapter list (see adapters.js)
//   family                           regex source: domains that are this site (its other and future domains,
//                                    e.g. comix.li); default: the host's name with any ending (comix.*).
//                                    Only to find and offer a new domain: pages count on the ones listed here, and the one you switched to
//   domainPages[]                    the site's own page that lists its working domains (when it moves)
//   readerList                       {open, item, num} selectors of the reader's own chapter list: the box's
//                                    Next goes through it when no address of the next chapter is known
//   fromPage                         regex source with the chapter number as group 1: chapter addresses that
//                                    don't say what they are (an id only) are learnt from the page's title
//                                    and its chapter links (adapters.chaptersOnPage); chapterRe has `cid`

const NUM_DASH = '\\d{1,5}(?:-\\d{1,3})?';
const NUM_DOT = '\\d{1,5}(?:\\.\\d{1,3})?';
const NUM_ANY = '\\d{1,5}(?:[.-]\\d{1,3})?';
const SEG = '[^/?#]+';

// MangaThemesia: "0086250808-title" — a rotating 9–12 digit id (MangaPin's own titleId
// derivation strips ^\d{9,12}- and \d{9,12}$).
const stripThemesiaId = (s) => s.replace(/^\d{9,12}-/, '').replace(/-?\d{9,12}$/, '');
// Asura: "title-7de80a82" — 8-hex suffix that the site rotates.
const stripAsuraHash = (s) => s.replace(/-[0-9a-f]{8}$/, '');

// When the series is known, a root-level chapter path is unambiguous: "/{id-}{title}-{N}/".
const reEscape = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Only a one-digit decimal counts ("-10-5" = 10.5): "-2-15" is chapter 15 of the sequel "…-2", not
// chapter 2.15 of the pinned original.
const themesiaChapterForSlug = (slug) =>
  `^/(?<cslug>(?:\\d{9,12}-)?${reEscape(stripThemesiaId(slug))}-(?:chapter-)?(?<chap>\\d{1,5}(?:-\\d)?))/?$`;
// words after the number ("-chapter-120-end"), unless a chapter number follows them ("re-life-chapter-2-volume-chapter-41")
const TAIL = '(?:-(?![^/]*-chapter-\\d)[a-z][^/?#]*)?';
// Its series page lists `<li data-num="23"> <a href="…">`, also chapters whose address does not name the series ("/chapter-23/")
function themesiaList(e, text, url, h) {
  const chapters = h.extractChapterLinks(e, text, url), had = new Set(chapters.map((c) => c.chap)), site = new URL(url).host;
  for (const m of text.matchAll(/<li data-num="(\d{1,5}(?:\.\d{1,3})?)"[^<>]*>\s*<a\s[^<>]*?href="([^"<>]+)"/g)) {
    const chap = Number(m[1]);
    let u;
    try { u = new URL(m[2], url); } catch { continue; }
    const slug = /^\/([^/]+)\/?$/.exec(u.pathname)?.[1];
    if (!slug || u.host !== site || had.has(chap)) continue;
    had.add(chap); chapters.push({ chap, slug });
  }
  return { chapters, complete: true };
}

// "Chapter 12", "Ch. 12.5", "Episode 3" in a page title or a link
// (not from inside a word: "Night Watch 2")
const CHAP_TEXT = '(?<![a-z])(?:Chapter|Chap\\.?|Ch\\.?|Episode|Ep\\.?)\\s*(\\d{1,5}(?:\\.\\d{1,3})?)';
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };

// Comix: the series page embeds its data (incl. the poster) as JSON; the "detail" query is this
// series (the others are recommendations).
function comixPoster(html) {
  html = String(html);
  // tag by tag, as metaImage does, and the end found once: one pattern across the page, or a lazy match up to
  // the end, rescans the rest of the page for every unclosed opening (the square of its length)
  for (const m of html.matchAll(/<script\b[^<>]*>/gi)) {
    if (!/\bid="initial-data"/.test(m[0])) continue;
    const from = m.index + m[0].length, end = html.indexOf('</script>', from);
    const d = end >= 0 && json(html.slice(from, end));
    for (const [k, q] of Object.entries(d?.queries || {})) if (k.includes('"detail"')) return q?.poster?.large || q?.poster?.medium || null;
    return null;
  }
  return null;
}

function valirCover(text, slug) {
  const flat = String(text).replace(/\\"/g, '"');
  const at = flat.indexOf(`"slug":${JSON.stringify(String(slug))}`);
  if (at < 0) return null;
  let best = null;
  for (const m of flat.matchAll(/"coverImage":"(\/uploads\/series\/[^"]+)"/g)) {
    const d = Math.abs(m.index - at);
    if (d < 3000 && (!best || d < best.d)) best = { d, url: m[1] };
  }
  return best ? best.url : null;
}

export const SITES = {
  comix: {
    // where a missing cover is found (adapters.coverSource / coverFromResponse); default: og:image of the series page
    cover: { url: (e, a) => `https://${a.host}/title/${encodeURIComponent(e.slug)}`, pick: comixPoster },
    // comix.to closed (2026-12, redirects to /user/domain-move); mycomix.info lists the working domains
    name: 'Comix', host: 'comix.ws', mirrors: ['comix.st', 'comix.li'], legacyHosts: ['comix.to'],
    domainPages: ['https://mycomix.info/'],
    // its reader's chapter list (every group's uploads around this chapter): Next through it where this group stops
    readerList: { open: 'button[aria-label="Chapter list"]', item: '.rpage-chaplist__item', num: '.rpage-chaplist__num' },
    seriesRe: [`^/title/(?<slug>${SEG})/?$`],
    chapterRe: [`^/title/(?<slug>${SEG})/(?<cslug>(?<cid>\\d+)-chapter-(?<chap>${NUM_DOT}))/?$`],
    seriesUrl: '/title/{slug}',
    chapterUrl: ['/title/{slug}/{cslug}'], // chapter ids are not derivable from the number (verified: 404)
    slugKey: (s) => s.split('-')[0],       // "1j7n-not-interested-in-dating": the hid is the stable id
    // The series page embeds only firstChapterUrl/latestChapterUrl (full list API is token-gated),
    // so the list is partial: good for "is there something new", not for "which one is next".
    list: { complete: false },
  },
  vortex: {
    // the page's link-preview image is a wide promo card, not the cover
    cover: { url: (e) => `https://api.vortexscans.org/api/post?postSlug=${encodeURIComponent(e.slug)}`, pick: (t) => json(t)?.post?.featuredImage || null },
    name: 'Vortex Scans', host: 'vortexscans.org', mirrors: ['vortexmanga.com'],
    seriesRe: [`^/series/(?<slug>${SEG})/?$`],
    chapterRe: [`^/series/(?<slug>${SEG})/(?<cslug>chapter-(?<chap>${NUM_ANY})[^/?#]*)/?$`],
    seriesUrl: '/series/{slug}',
    chapterUrl: ['/series/{slug}/{cslug}', '/series/{slug}/chapter-{chap}'],
    chapSep: '.',
    list: {
      requests: (e) => [
        { url: `https://api.vortexscans.org/api/post?postSlug=${encodeURIComponent(e.slug)}`, step: 'post' },
        (ctx) => ctx.postId ? { url: `https://api.vortexscans.org/api/chapters?postId=${ctx.postId}&skip=0&take=999&order=desc`, step: 'chapters' } : null,
      ],
      parse: (e, text, req) => {
        const d = json(text);
        if (req.step === 'post') {
          return { ctx: { postId: d && d.post && d.post.id }, chapters: [] }; // its lastChapter may be coin-locked (no flag here)
        }
        const list = (d && d.post && d.post.chapters) || [];
        // isLocked: coin early access, not out for you yet (as asura's is_premium)
        return { chapters: list.filter((c) => typeof c.number === 'number' && c.isLocked !== true).map((c) => ({ chap: c.number, slug: c.slug, id: c.id })), complete: true, locked: list.filter((c) => c.isLocked === true).map((c) => c.number) };
      },
    },
  },
  thunder: {
    name: 'Thunderscans EN', host: 'en-thunderscans.com',
    seriesRe: [`^/comics/(?<slug>${SEG})/?$`],
    chapterRe: [
      `^/(?<cslug>(?<slug>[a-z0-9-]+?)-chapter-(?<chap>${NUM_DASH})${TAIL})/?$`,
      `^/(?<cslug>\\d{9,12}-(?<slug>[a-z0-9-]+?)-(?<chap>\\d{1,5}))/?$`, // some chapters drop "chapter-" (integer only: "-8-12" is ambiguous)
    ],
    seriesUrl: '/comics/{slug}/',
    chapterUrl: ['/{cslug}/', '/{slugBase}-chapter-{chap}/'],
    chapSep: '-',
    slugKey: stripThemesiaId, slugBase: stripThemesiaId,
    chapterForSlug: themesiaChapterForSlug,
    linkSlug: 'base', // /comics/<title>/ 301-redirects to the current prefixed URL; a stale prefix 404s
    list: {
      requests: (e, a) => [{ url: `https://${a.host}/comics/${encodeURIComponent(stripThemesiaId(e.slug))}/` }],
      // coin-locked chapters: no link in the list, but the "New Chapter" button still points at the newest
      parse: (e, text, req, ctx, h) => {
        const locked = new Set([...text.matchAll(/<li data-num="([\d.]+)">\s*<a[^<>]*lockedChapterModal/g)].map((m) => Number(m[1])));
        return { chapters: themesiaList(e, text, req.url, h).chapters.filter((c) => !locked.has(c.chap)), complete: true, locked: [...locked] };
      },
    },
  },
  asura: {
    // the API also lists a linked novel's and recommendations' covers: only `series` is this one
    cover: { url: (e) => `https://api.asurascans.com/api/series/${encodeURIComponent(stripAsuraHash(e.slug))}`, pick: (t) => { const d = json(t); return (d?.series || d?.data?.series)?.cover || null; } }, // sometimes wrapped in {data}
    name: 'Asura Scans', host: 'asurascans.com', legacyHosts: ['asuracomic.net', 'asura.gg', 'asuratoon.com'],
    seriesRe: [`^/comics/(?<slug>${SEG})/?$`, `^/series/(?<slug>${SEG})/?$`],
    chapterRe: [`^/comics/(?<slug>${SEG})/chapter/(?<cslug>(?<chap>${NUM_DOT}))/?$`, `^/series/(?<slug>${SEG})/chapter/(?<cslug>(?<chap>${NUM_DOT}))/?$`],
    seriesUrl: '/comics/{slug}',
    chapterUrl: ['/comics/{slug}/chapter/{chap}'],
    chapSep: '.',
    slugKey: stripAsuraHash, slugBase: stripAsuraHash,
    // HTML is behind a Cloudflare challenge; the JSON API is not, and accepts the hash-less slug.
    list: {
      requests: (e) => [{ url: `https://api.asurascans.com/api/series/${encodeURIComponent(stripAsuraHash(e.slug))}/chapters` }],
      parse: (e, text) => {
        const d = json(text);
        const list = (d && Array.isArray(d.data) && d.data) || [];
        // is_premium: still in paid early access, not out for you yet (counting it would skip it once it is)
        return { chapters: list.filter((c) => typeof c.number === 'number' && c.is_premium !== true).map((c) => ({ chap: c.number, slug: String(c.number), id: c.id })), complete: true, locked: list.filter((c) => c.is_premium === true).map((c) => c.number) };
      },
    },
  },
  arena: {
    name: 'Arena Scans', host: 'arenascan.com',
    seriesRe: [`^/manga/(?<slug>${SEG})/?$`],
    chapterRe: [`^/(?<cslug>(?<slug>[a-z0-9-]+?)-chapter-(?<chap>${NUM_DASH})${TAIL})/?$`],
    seriesUrl: '/manga/{slug}/',
    chapterUrl: ['/{cslug}/', '/{slug}-chapter-{chap}/'],
    chapSep: '-',
    slugKey: stripThemesiaId,
    chapterForSlug: themesiaChapterForSlug,
    list: { parse: (e, text, req, ctx, h) => themesiaList(e, text, req.url, h) },
  },
  kingofshojo: {
    name: 'King of Shojo', host: 'kingofshojo.com',
    seriesRe: [`^/manga/(?<slug>${SEG})/?$`],
    chapterRe: [`^/(?<cslug>(?<slug>[a-z0-9-]+?)-chapter-(?<chap>${NUM_DASH})${TAIL})/?$`],
    seriesUrl: '/manga/{slug}/',
    chapterUrl: ['/{cslug}/', '/{slug}-chapter-{chap}/'],
    chapSep: '-',
    slugKey: stripThemesiaId,
    chapterForSlug: themesiaChapterForSlug,
    list: { parse: (e, text, req, ctx, h) => themesiaList(e, text, req.url, h) },
  },
  rolia: {
    name: 'Rolia Scans', host: 'roliascan.com',
    seriesRe: [`^/manga/(?<slug>${SEG})/?$`],
    chapterRe: [`^/read/(?<slug>${SEG})/(?<cslug>ch(?<chap>${NUM_DASH})-(?<cid>\\d+))/?$`],
    seriesUrl: '/manga/{slug}/',
    chapterUrl: ['/read/{slug}/{cslug}/'], // the trailing id is a per-chapter post id
    chapSep: '-',
    // Chapter list comes from a JSON endpoint keyed by the numeric manga id: MangaPin's
    // rawId when present, otherwise <body data-manga-id> on the series page.
    list: {
      requests: (e, a) => [
        /^\d+$/.test(String(e.rawId || '')) ? null : { url: `https://${a.host}/manga/${encodeURIComponent(e.slug)}/`, step: 'page' },
        (ctx) => {
          const id = /^\d+$/.test(String(e.rawId || '')) ? e.rawId : ctx.mangaId;
          return id ? { url: `https://${a.host}/auth/manga-chapters?manga_id=${id}&offset=0&limit=500&order=DESC`, step: 'api' } : null;
        },
      ],
      parse: (e, text, req, ctx, h) => {
        if (req.step === 'page') {
          const m = /data-manga-id="(\d+)"/.exec(text);
          return { ctx: { mangaId: m && m[1] }, chapters: [] };
        }
        const d = json(text);
        const out = new Map();
        for (const c of (d && d.chapters) || []) {
          const chap = h.parseChapNumber(c.chapter);
          const m = typeof c.url === 'string' ? /\/read\/[^/]+\/([^/]+)\/?$/.exec(c.url) : null;
          if (chap === null || (out.has(chap) && !(m && m[1] === e.next?.slug))) continue; // several groups may upload the same number: the one already linked, else the first
          out.set(chap, { chap, slug: m ? m[1] : undefined, id: c.id });
        }
        return { chapters: [...out.values()], complete: !(d && d.has_more) };
      },
    },
  },
  ezmanga: {
    cover: { url: (e) => `https://vapi.ezmanga.org/api/v1/series/${encodeURIComponent(e.slug)}`, pick: (t) => json(t)?.cover || null },
    name: 'EZ Manga', host: 'ezmanga.org',
    seriesRe: [`^/series/(?<slug>${SEG})/?$`],
    chapterRe: [`^/series/(?<slug>${SEG})/(?<cslug>chapter-(?<chap>${NUM_ANY})[^/?#]*)/?$`],
    seriesUrl: '/series/{slug}',
    chapterUrl: ['/series/{slug}/{cslug}', '/series/{slug}/chapter-{chap}'],
    chapSep: '-',
    // MangaPin's own chapters endpoint for this site (its only JSON-configured site)
    list: {
      requests: (e) => [{ url: `https://vapi.ezmanga.org/api/v1/series/${encodeURIComponent(e.slug)}/chapters?page=1&perPage=100&sort=desc` }],
      parse: (e, text) => {
        const d = json(text);
        const list = (d && Array.isArray(d.data) && d.data) || [];
        return { chapters: list.filter((c) => typeof c.number === 'number' && c.requiresPurchase !== true).map((c) => ({ chap: c.number, slug: c.slug, id: c.id })), complete: !(d && d.totalPages > 1), locked: list.filter((c) => c.requiresPurchase === true).map((c) => c.number) }; // paid: not out for you yet
      },
    },
  },
  valir: {
    // the link-preview image is a generated promo card; the page data has every series' cover
    // (recommendations too): this series' is the one next to its own slug
    cover: { url: (e, a) => `https://${a.host}/series/comic/${encodeURIComponent(e.slug)}`, pick: (t, e) => valirCover(t, e.slug) },
    name: 'Valir Scans', host: 'valirscans.org',
    seriesRe: [`^/series/comic/(?<slug>${SEG})/?$`],
    chapterRe: [`^/series/comic/(?<slug>${SEG})/chapter/(?<cslug>(?<chap>${NUM_DOT}))/?$`],
    seriesUrl: '/series/comic/{slug}',
    chapterUrl: ['/series/comic/{slug}/chapter/{chap}'],
    chapSep: '.',
    // Next.js: every chapter is in the RSC flight data ("chapters":[{"number":1,…}]) even when
    // only some are rendered as links; the page may be paged (?page=N, "totalPages").
    list: {
      requests: (e, a) => [{ url: `https://${a.host}/series/comic/${encodeURIComponent(e.slug)}?sort=desc` }], // newest 100 first
      parse: (e, text, req, ctx, h) => {
        const flat = text.replace(/\\"/g, '"');
        const pages = /"totalPages":(\d+)/.exec(flat);
        const byNum = new Map(h.extractChapterLinks(e, text, req.url).map((c) => [c.chap, c]));
        const start = flat.indexOf('"chapters":[');
        const locked = new Set(); // coin early access: not out for you yet (as asura's is_premium)
        if (start >= 0) {
          const end = flat.indexOf('"currentPage"', start);
          const body = flat.slice(start, end > start ? end : start + 500000);
          // a chapter's own number directly follows its id (nested objects may carry other "number"s)
          for (const m of body.matchAll(/\{"id":"[^"]*","number":(\d{1,5}(?:\.\d{1,3})?)(?:[^{}]*?("isLocked":true))?/g)) {
            const chap = Number(m[1]);
            if (m[2]) locked.add(chap);
            if (!byNum.has(chap)) byNum.set(chap, { chap, slug: m[1] });
          }
        }
        return { chapters: [...byNum.values()].filter((c) => !locked.has(c.chap)), complete: !(pages && Number(pages[1]) > 1), locked: [...locked] };
      },
    },
  },
  mangareadorg: {
    name: 'MangaRead', host: 'www.mangaread.org', mirrors: ['mangaread.org'],
    seriesRe: [`^/manga/(?<slug>${SEG})/?$`],
    // a decimal only when nothing follows: "chapter-92-100-seconds" is chapter 92 titled "100 Seconds"
    chapterRe: [`^/manga/(?<slug>${SEG})/(?<cslug>chapter-(?<chap>\\d{1,5}(?:-\\d{1,3}(?=(?:/p/\\d{1,4})?/?$))?)[^/?#]*)(?:/p/\\d{1,4})?/?$`], // (/p/2/: a page of the chapter)
    seriesUrl: '/manga/{slug}/',
    chapterUrl: ['/manga/{slug}/{cslug}/', '/manga/{slug}/chapter-{chap}/'],
    chapSep: '-',
    // Madara: chapters are in the series HTML; newer installs load them via POST <series>/ajax/chapters/
    list: {
      requests: (e, a) => [
        { url: `https://${a.host}/manga/${encodeURIComponent(e.slug)}/`, step: 'page' },
        (ctx) => ctx.found ? null : { url: `https://${a.host}/manga/${encodeURIComponent(e.slug)}/ajax/chapters/`, method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' }, step: 'ajax' },
      ],
      parse: (e, text, req, ctx, h) => {
        const chapters = h.extractChapterLinks(e, text, req.url);
        return { chapters, ctx: { found: chapters.length > 0 }, complete: true };
      },
    },
  },
  manganato: {
    // one site under several domains (2026-12: manganato.gg, natomanga.com, mangakakalot.gg, nelomanga.net),
    // the same addresses on each; it moves often (manganato.com, chapmanganato.to before)
    // (its chapter pages link their neighbours on yet another one: saiyanmanga.com)
    name: 'MangaNato', host: 'www.manganato.gg', mirrors: ['www.natomanga.com', 'www.mangakakalot.gg', 'www.nelomanga.net', 'www.saiyanmanga.com'],
    legacyHosts: ['manganato.com', 'readmanganato.com', 'chapmanganato.com', 'chapmanganato.to', 'mangakakalot.com'],
    family: '^(www\\.)?(manganato|natomanga|mangakakalot|nelomanga|saiyanmanga|chapmanganato|readmanganato)\\.[a-z]{2,}$',
    seriesRe: [`^/manga/(?<slug>${SEG})/?$`],
    chapterRe: [`^/manga/(?<slug>${SEG})/(?<cslug>chapter-(?<chap>${NUM_DASH}))/?$`],
    seriesUrl: '/manga/{slug}',
    chapterUrl: ['/manga/{slug}/{cslug}', '/manga/{slug}/chapter-{chap}'],
    chapSep: '-',
    list: {
      // its own API, every chapter in one answer (the page shows only some, the rest by script)
      requests: (e, a) => [{ url: `https://${a.host}/api/manga/${encodeURIComponent(e.slug)}/chapters?limit=2000&offset=0` }],
      parse: (e, text) => {
        const d = json(text)?.data;
        const list = Array.isArray(d?.chapters) ? d.chapters : [];
        return { chapters: list.filter((c) => typeof c.chapter_num === 'number').map((c) => ({ chap: c.chapter_num, slug: String(c.chapter_slug || '') || undefined })), complete: !d?.pagination?.has_more };
      },
    },
  },
  weebcentral: {
    name: 'Weeb Central', host: 'weebcentral.com',
    seriesRe: [`^/series/(?<slug>[0-9A-Z]{26})(?:/[^/?#]*)?/?$`],
    chapterRe: [`^/chapters/(?<cslug>(?<cid>[0-9A-Z]{26}))/?$`], // an id only: which series and chapter, from its page (fromPage)
    seriesUrl: '/series/{slug}',
    chapterUrl: ['/chapters/{cid}'],
    fromPage: CHAP_TEXT,
    list: {
      requests: (e, a) => [{ url: `https://${a.host}/series/${encodeURIComponent(e.slug)}/full-chapter-list` }],
      parse: (e, text) => {
        // each chapter link, and the "Chapter N" in what follows it up to the next one
        const t = String(text), links = [...t.matchAll(/href="[^"]*\/chapters\/([0-9A-Z]{26})"/g)];
        const chapters = [];
        links.forEach((m, i) => {
          const n = new RegExp(CHAP_TEXT, 'i').exec(t.slice(m.index, links[i + 1]?.index ?? m.index + 4000).replace(/<[^<>]+>/g, ' '));
          if (n) chapters.push({ chap: Number(n[1]), id: m[1], slug: m[1] });
        });
        return { chapters, complete: true };
      },
    },
  },
  mangadex: {
    name: 'MangaDex', host: 'mangadex.org',
    seriesRe: [`^/title/(?<slug>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:/[^/?#]*)?/?$`],
    chapterRe: [`^/chapter/(?<cslug>(?<cid>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))(?:/\\d+)?/?$`],
    seriesUrl: '/title/{slug}',
    chapterUrl: ['/chapter/{cid}'],
    fromPage: CHAP_TEXT,
    list: {
      // its public API (api.mangadex.org); English chapters only
      // shortcut: English only, add a language setting if you read others
      requests: (e) => [{ url: `https://api.mangadex.org/manga/${encodeURIComponent(e.slug)}/feed?translatedLanguage[]=en&order[chapter]=desc&limit=500&includeExternalUrl=0&contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica&contentRating[]=pornographic` }],
      parse: (e, text) => {
        const d = json(text);
        const list = Array.isArray(d?.data) ? d.data : [];
        const chapters = list.filter((c) => typeof c?.attributes?.chapter === 'string' && c.attributes.chapter.trim()) // a oneshot has none (not "0")
          .map((c) => ({ chap: Number(c.attributes.chapter), id: String(c.id || ''), slug: String(c.id || '') }))
          .filter((c) => Number.isFinite(c.chap) && c.id);
        return { chapters, complete: !(d && d.total > list.length), none: d?.total === 0 }; // (none in English)
      },
    },
  },
  mangafire: {
    // the comix engine: /title/<id>-<name>, but chapter addresses carry an id, not the number (from the page)
    name: 'MangaFire', host: 'mangafire.to',
    seriesRe: [`^/title/(?<slug>${SEG})/?$`],
    chapterRe: [`^/title/(?<slug>${SEG})/chapter/(?<cslug>(?<cid>[a-z0-9]+))/?$`],
    seriesUrl: '/title/{slug}',
    chapterUrl: ['/title/{slug}/chapter/{cid}'],
    slugKey: (s) => s.split('-')[0],
    fromPage: CHAP_TEXT,
    list: null, // its chapter list comes from a signed, scrambled API: no new-chapter checks
  },
  kagane: {
    name: 'Kagane', host: 'kagane.moe', mirrors: ['kagane.to', 'kagane.cx', 'kagane.si', 'kagane.net', 'kagane.org'],
    seriesRe: [`^/series/(?<slug>${SEG})/?$`],
    // reader URLs carry an opaque chapter id, not a number -> pages are recognised but chapters
    // cannot be tracked from the URL; everything is behind a Cloudflare challenge -> no list.
    chapterRe: [`^/series/(?<slug>${SEG})/reader/(?<cslug>${SEG})/?$`],
    seriesUrl: '/series/{slug}',
    chapterUrl: ['/series/{slug}/reader/{cslug}'],
    list: null,
  },
};
