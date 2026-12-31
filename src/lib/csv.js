// CSV: the library as a spreadsheet (Export CSV), and a spreadsheet or another tracker's list merged into it.
// Only ever a merge: a row adds a series you don't have; a series you have only moves on to a further
// chapter (its name, folder, tags, score and dates stay yours).
import { md5 } from './md5.js';
import { seriesOf, locator, trackerHost, chapterWords } from './tracker.js';
import { matchUrl, seriesUrl, liveUrl, keepUrl, CONTROLS, cleanName, idIn } from './adapters.js';
import { folderChoices, normalizeTags } from './labels.js';
import { ENTRY_FIELD_ORDER, withField } from './mangapin.js';
import { addEntry, setProgress, planId, short } from './library.js';
import { seriesKey, metaOf } from './merge.js';

export const MAX_ROWS = 20000;
const COLUMNS = ['Name', 'Address', 'Site', 'Folder', 'Chapter', 'Latest', 'Tags', 'Score', 'Started', 'Finished', 'Added', 'Last read'];

// ---- writing -------------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const day = (ts) => { if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return ''; const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }; // (0: not known)
const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? String(n) : '');
// names, tags and addresses come from sites: text a spreadsheet would run as a formula (= + - @ first) gets a ' in front.
// Also in the middle, after a ; or a tab: a spreadsheet that splits there (; is the default in many countries) starts a new
// cell at it, in quotes or not (LibreOffice, which also skips a NUL in front of one)
const text = (v) => { const s = (typeof v === 'string' ? v : '').replaceAll('\0', '').replace(/([;\t\r\n][ "]*)(?=[=+\-@])/g, "$1'"); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
const unText = (s) => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1).trim() : s).replace(/([;\t\r\n][ "]*)'(?=[=+\-@])/g, '$1');
const quote = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The library as CSV, in its order: UTF-8 with a BOM (so Excel shows accents), comma-separated, CRLF lines. */
export function libraryCsv(lib) {
  const folders = new Map(folderChoices(lib.labels, [...lib.entries.values()]));
  const rows = [COLUMNS];
  for (const id of lib.order) {
    const e = lib.entries.get(id);
    if (!e) continue;
    rows.push([text(e.name), text(liveUrl(e.siteId, e.url) || seriesUrl(e, { link: true }) || ''), text(e.siteId), text(folders.get(e.folder) ?? ''),
      num(e.progress?.chap), num(e.latest?.chap), text(Array.isArray(e.tags) ? e.tags.join(', ') : ''), num(e.score),
      day(e.startTs), day(e.endTs), day(e.createTs), day(e.progress?.ts)]);
  }
  return '\ufeff' + rows.map((r) => r.map(quote).join(',')).join('\r\n') + '\r\n';
}

// ---- reading -------------------------------------------------------------------------------

/** RFC 4180 rows: quoted fields, "" inside them, line breaks inside them, CRLF or LF. The delimiter is the header line's comma, semicolon or tab. */
export function parseCsv(input) {
  let s = String(input);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const sep = /^sep=(.)(?=[\r\n])/i.exec(s); // Excel's own first line: which separator the file uses
  if (sep) s = s.slice(sep[0].length).replace(/^\r?\n|^\r/, '');
  const end = s.search(/[\r\n]/), head = (end < 0 ? s : s.slice(0, end)).replace(/"[^"]*"/g, ''); // a separator in quotes doesn't count
  const delim = sep?.[1] ?? [',', ';', '\t'].map((d) => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = sep ? [['']] : []; // (that line, empty: the row numbers stay the file's)
  let row = [], field = '', quoted = false, opened = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
    } else if (c === '"' && field === '') { quoted = true; opened = rows.length + 1; }
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
      if (rows.length > MAX_ROWS + 1) throw new Error(`this file has more than ${MAX_ROWS} rows: import it in parts`);
    } else field += c;
  }
  // (else every row after it would be one cell, silently)
  if (quoted) throw new Error(`row ${opened} opens a quote (") that is never closed: close it in the file and import it again`);
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return { rows, delim };
}

const norm = (t) => String(t).toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
// header names Shiori's own export, spreadsheets and other trackers use (compared lowercased, _ and - as spaces),
// the most specific first: a list's "Reading Status" over a "Status" that is the series' own, "Chapters read" over "Chapter"
const ALIASES = {
  name: ['name', 'series name', 'series title', 'title', 'series', 'manga'],
  url: ['address', 'series url', 'series link', 'url', 'link'],
  chap: ['last chapter read', 'last read chapter', 'chapters read', 'read chapter', 'current chapter', 'progress', 'chapter'],
  folder: ['folder', 'reading status', 'list', 'shelf', 'status'],
  tags: ['tags', 'tag', 'genres', 'genre'],
  score: ['score', 'rating'],
  startTs: ['started', 'start date', 'started at', 'date started'],
  endTs: ['finished', 'end date', 'finished at', 'completed at', 'date finished', 'date completed'],
  createTs: ['added', 'date added', 'added at'],
  readTs: ['last read', 'last read at', 'last read date'],
};
// other trackers' status words, by folder number (Reading, Hiatus, Planned, Completed, Dropped)
const STATUS = {
  reading: 1, 'currently reading': 1, current: 1, rereading: 1, 're reading': 1,
  'on hold': 2, onhold: 2, paused: 2, hiatus: 2,
  'plan to read': 3, planned: 3, planning: 3, 'want to read': 3, 'to read': 3,
  completed: 4, complete: 4, finished: 4, done: 4,
  dropped: 5,
};
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// a new series gets the same id in the dry run and when applied (the plan's fingerprint holds the ids); with this computer's
// id in it, so a shared backup can't aim at a series by its address (two computers that import one file make two: merged as one series)
function idFor(key, taken, device) {
  for (let n = 0; ; n++) {
    const hex = md5(new TextEncoder().encode(`${device}|${key}|${n}`));
    let id = '';
    for (let i = 0; i < 20; i += 2) id += ALNUM[parseInt(hex.slice(i, i + 2), 16) % 62];
    if (!taken.has(id)) return id;
  }
}
const nameFromSlug = (slug) => {
  const last = String(slug).split('/').filter(Boolean).pop() || String(slug);
  try { return decodeURIComponent(last).replace(CONTROLS, '').replace(/[-_]+/g, ' ').trim() || last; } catch { return last; }
};

/**
 * What importing this CSV would do, as planImport says it ({ summary, lib, covers }), merge only. A row
 * needs the series' address (any manga site, like Pin); rows without one are left out and listed.
 */
export function planCsv(local, input, now = Date.now(), device = '') {
  const { rows, delim } = parseCsv(input);
  const lines = rows.map((r, i) => [r, i + 1]).filter(([r]) => r.some((c) => c.trim() !== '')); // [cells, row number]
  if (!lines.length) throw new Error('this file is empty');
  const head = lines.shift()[0].map(norm);
  const own = head.join() === COLUMNS.map(norm).join(); // Shiori's own export: every address there is a series'
  const col = {};
  for (const [field, names] of Object.entries(ALIASES)) for (const n of names) { const i = head.indexOf(n); if (i >= 0) { col[field] = i; break; } }
  if (col.url === undefined) throw new Error('this CSV has no Address column (or URL, Link): Shiori finds each series by its address');

  const lib = { ...local, entries: new Map(local.entries), meta: new Map(local.meta), order: [...local.order] };
  const folders = new Map(folderChoices(local.labels, [...local.entries.values()]).map(([k, n]) => [norm(n), k]));
  // one series whether a site Shiori doesn't know is written with www. or without (as Pin finds it; built-in ids have none)
  const keyOf = (siteId, slug) => seriesKey({ siteId: String(siteId).replace(/^www\./i, ''), slug });
  const bySeries = new Map([...local.entries.values()].map((e) => [keyOf(e.siteId, e.slug), e.id])); // + the ones this file adds
  // a site Shiori doesn't know: found as Pin finds it (MangaPin wrote some paths decoded, the address has them encoded)
  const find = locator(local);
  const taken = new Set([...local.entries.keys(), ...local.tombs.keys()]);
  const summary = { mode: 'merge', kind: 'csv', fileEntries: 0, dropped: 0, fileCovers: 0, problems: [], problemCount: 0,
    added: [], updated: [], unchanged: 0, removed: [], skippedDeleted: [], restored: [], missingCovers: [], unverifiedCovers: [], newCovers: 0 };
  const warn = (msg) => { summary.problemCount++; if (summary.problems.length < 50) summary.problems.push(msg); };
  // saved in another encoding than UTF-8 (Excel's "CSV" on Windows): its letters with accents arrived as �
  if (String(input).includes('\uFFFD')) warn('This file is not UTF-8 text: letters with accents came through as �. Save it as "CSV UTF-8" (Excel: Save As) and import that instead.');
  if (!own) {
    const used = Object.values(col), left = lines.length ? head.filter((n, i) => n && !used.includes(i)) : [];
    if (left.length) warn(`Not used: ${left.slice(0, 12).map((n) => `"${n.slice(0, 40)}"`).join(', ')}${left.length > 12 ? ` and ${left.length - 12} more columns` : ''}`);
  }
  // another tracker's list: scores can go up to 100, and 0 is "none yet" (chapters too)
  const of100 = !own && lines.some(([r]) => { const n = Number(String(r[col.score] ?? '').trim()); return n > 10 && n <= 100; });
  if (of100) warn('The scores in this file go up to 100: each is divided by 10');
  const inFile = new Map(); // id -> the entry as it was here (null: added by this file)
  for (const [r, line] of lines) {
    const cell = (f) => {
      return unText(col[f] === undefined ? '' : String(r[col[f]] ?? '').trim()); // without the ' Export CSV puts before what a spreadsheet would run
    };
    const number = (f, label) => {
      const v = cell(f);
      if (!v) return undefined;
      const n = /^\d{1,6}(?:[.,]\d+)?$/.test(v) ? Number(v.replace(',', '.')) : NaN; // 12,5: a semicolon file's decimal comma
      if (Number.isFinite(n) && (delim !== ',' || !v.includes(','))) return n;
      warn(`Row ${line}: ${label} "${v.slice(0, 40)}" is not a number: left empty`);
      return undefined;
    };
    const given = (f, label) => { const n = number(f, label); return n === 0 && !own ? undefined : n; };
    const time = (f, label) => {
      const v = cell(f);
      if (!v) return undefined;
      const m = /^(\d{4})-(\d{2})-(\d{2})([T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(v); // (a space before the time, as databases write it)
      const [y, mo, d] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [];
      // a real day only: 0000-00-00 ("no date" in some exports) or 2024-02-31 would roll over to another day
      const t = m && y >= 1900 && mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate()
        ? (m[4] ? Date.parse(v.replace(' ', 'T')) : new Date(y, mo - 1, d).getTime()) : NaN;
      if (Number.isFinite(t)) return Math.min(t, now); // a date in the future can't outrank what you do later
      warn(`Row ${line}: ${label} "${v.slice(0, 40)}" is not a date like 2024-05-31: left empty`);
      return undefined;
    };
    const href = cell('url');
    let s = null, u = null;
    try { u = /^https?:\/\//i.test(href) ? new URL(href).href : null; s = u && seriesOf(u); } catch { /* not an address */ }
    if (s && trackerHost(s.siteId)) { summary.dropped++; warn(`Row ${line}: ${s.siteId} is a tracker, not a site you read on (use the series' address on the site you read it on): left out`); continue; }
    if (!s || s.slug === '/') {
      summary.dropped++;
      warn(`Row ${line}: ${!href ? 'no address' : !u ? `"${href.slice(0, 80)}" is not a full address (https://…)` : `no series in "${href.slice(0, 80)}" (use the address of its series page)`}: left out`);
      continue;
    }
    summary.fileEntries++;
    // /manga/x-episode-1-the-legend: "X Episode 1: The Legend" is the series itself, no chapter of "x" (Pin sees that on its page)
    // (/solo-leveling-chapter-5 is a chapter also when the row is named "Solo Leveling Chapter 5": that page's title, from a bookmark, say)
    const path = new URL(u).pathname, page = !own && /-(?:chapter|chap|ch)[-_]?\d+(?:[-_]\d+)?\/?$/i.test(path);
    const words = s.generic && typeof s.chap === 'number' && !page ? chapterWords(path) : null, named = norm(cell('name')), title = words && named.includes(words);
    if (title) s = { ...s, slug: path.replace(/\/+$/, ''), chap: null };
    const key = keyOf(s.siteId, s.slug);
    const at = s.generic && !bySeries.has(key) ? find(u) : null;
    const have = bySeries.get(key) ?? (title && at.match?.kind === 'chapter' ? undefined : at?.entry?.id);
    // a chapter's page whose row has no chapter (a bookmark): the one in its address, as Add series does, and not in the name
    const here = own ? null : have && have === at?.entry?.id ? at.match.chap : s.chap, onPage = Number.isFinite(here);
    const chap = onPage && !cell('chap') ? here : given('chap', 'Chapter');
    const typed = cell('name'), says = onPage && [...typed.matchAll(/\b(?:chapter|ch\.?|episode|ep\.?)\s*(\d+(?:\.\d+)?)/gi)].some((m) => Number(m[1]) === here);
    const name = says ? cleanName(typed, new URL(u).hostname, true) : typed.replace(CONTROLS, '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (have && words && name && inFile.get(have) === null && norm(name) !== norm(lib.entries.get(have).name)) {
      summary.fileEntries--; summary.dropped++;
      warn(`Row ${line}: "${href.slice(0, 80)}" looks like a chapter of “${String(lib.entries.get(have).name).slice(0, 80)}”, another row of this file: left out. If it is a series of its own, add it with Add series`);
      continue;
    }
    if (have && s.generic && idIn(u).toLowerCase() !== idIn(lib.entries.get(have).url).toLowerCase()) { // its chapter would go to the other one
      summary.fileEntries--; summary.dropped++;
      warn(`Row ${line}: "${href.slice(0, 80)}" differs from “${String(lib.entries.get(have).name).slice(0, 80)}” only after the ?, and Shiori can't tell such series apart: left out`);
      continue;
    }
    if (have) { // only a further chapter: the rest of a series you have is yours
      if (!inFile.has(have)) inFile.set(have, local.entries.get(have) ?? null);
      const was = lib.entries.get(have).progress?.ts || 0;
      if (chap !== undefined && setProgress(lib, have, chap, { now })) { // read when the file says, as below; never before the chapter you had (it would lose to it in a sync)
        const e = lib.entries.get(have);
        lib.entries.set(have, withField(e, 'progress', { ...e.progress, ts: Math.max(time('readTs', 'Last read') ?? 0, was && was + 1) }));
      }
      continue;
    }
    const status = cell('folder');
    let folder = folders.get(norm(status)) ?? (Object.hasOwn(STATUS, norm(status)) ? STATUS[norm(status)] : undefined); // ("constructor" is no status)
    if (folder === undefined) { if (status) warn(`Row ${line}: no folder "${status.slice(0, 40)}": put in Reading`); folder = 1; }
    const points = given('score', 'Score'), score = of100 && points !== undefined ? points / 10 : points;
    const fields = {
      siteId: s.siteId, slug: s.slug, url: keepUrl(s.siteId, s.slug, matchUrl(u), u),
      name: name || nameFromSlug(s.slug),
      // when you read it, if the file says: else not known (0), not "just now" (the Last read sort and column, Stats)
      progress: chap !== undefined ? { chap, ts: time('readTs', 'Last read') ?? 0 } : undefined,
      cLang: 'en', folder, tags: normalizeTags(cell('tags').split(/[,;|]/)).slice(0, 80) /* as Pin: a cell can't flood your tags */, score,
      startTs: time('startTs', 'Started'), endTs: time('endTs', 'Finished'), ts: now, createTs: time('createTs', 'Added') ?? now,
      id: idFor(key, taken, device),
    };
    const e = {};
    for (const k of ENTRY_FIELD_ORDER) if (fields[k] !== undefined) e[k] = fields[k];
    taken.add(e.id);
    addEntry(lib, e, now);
    // its fields as the oldest edits: the same series pinned on another computer that has not synced yet keeps
    // its name, folder, tags and dates there and here (the further chapter still counts, as for a series you have)
    lib.meta.set(e.id, metaOf(e, { r: 0 }));
    bySeries.set(key, e.id);
    inFile.set(e.id, null);
  }
  for (const [id, was] of inFile) {
    const e = lib.entries.get(id);
    if (!was) summary.added.push(short(e));
    else if (e !== was) summary.updated.push(short(e)); // (setProgress replaced it)
    else summary.unchanged++;
  }
  summary.planId = planId('merge', summary);
  return { summary, lib, covers: new Map() };
}
