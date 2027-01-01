// Pure library operations: import planning (dry run + apply), backup export, local edits.

import { referencedImgKeys, verifyCover, withField, ID_RE, parseLibrary } from './mangapin.js';
import { mergeLibraries, metaOf, tombTime, emptyLabels, seriesKey, mergeTrash, trashTimes, mergeDays, mergeLabels, canonical } from './merge.js';
import { docOf, libFromDoc } from './sync.js';
import { readMangaPin } from './mangapin-import.js';
import { getAdapter, matchUrl, liveUrl, chapterUrl, seriesUrl } from './adapters.js';
import { SITES } from './sites.js';
import { sameLook } from './cover.js';
import { HIATUS, PLANNED, COMPLETED } from './labels.js';
import { seenFor, inOrder, locator } from './tracker.js'; // (tracker.js imports this file too: used at call time only)

export function emptyLibrary() {
  return { order: [], entries: new Map(), meta: new Map(), tombs: new Map(), labels: emptyLabels(), days: {}, seen: {}, folds: new Set(), sites: {}, trash: {}, layoutTs: 0 };
}

const BACKUP_FORMAT = 'shiori-backup';
export const BACKUP_VERSION = 1;

/** Shiori backup: the library exactly as it syncs (incl. edit times and deletes) + its covers. */
export function exportBackup(lib, coverData, now = Date.now()) {
  const covers = {};
  for (const k of referencedImgKeys([...lib.entries.values(), ...Object.values(lib.trash || {}).map((t) => t.e)])) { const v = coverData(k); if (typeof v === 'string') covers[k] = v; }
  return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exported: now, library: docOf(lib, now), covers });
}

/** Import file (Shiori backup, server snapshot or MangaPin export) -> { kind, lib, covers: Map<key,b64>, problems }. */
function readImportFile(text) {
  let d;
  try { d = parseLibrary(text); } catch (err) { throw new Error(`not valid JSON (${err.message}). A spreadsheet? Choose "CSV" above`); }
  if (d && d.format === BACKUP_FORMAT) {
    if (!(typeof d.version === 'number' && d.version <= BACKUP_VERSION)) throw new Error(`this backup was made by a newer Shiori (format ${d.version}) — update Shiori first`);
    const covers = new Map(Object.entries(d.covers && typeof d.covers === 'object' ? d.covers : {}).filter(([, v]) => typeof v === 'string'));
    return { kind: 'shiori', lib: libFromDoc(d.library, 'the library in this backup'), covers, problems: [] };
  }
  // a library.json snapshot from the server's backups folder: its covers are on the server already
  if (d && d.format === 'shiori-library') return { kind: 'snapshot', lib: libFromDoc(d, 'this snapshot'), covers: new Map(), problems: [] };
  if (!(d && Array.isArray(d.entries) && !d.format)) throw new Error('this is neither a Shiori backup nor a MangaPin export');
  const mp = readMangaPin(text); // the one MangaPin -> Shiori conversion
  return { kind: 'mangapin', lib: { ...emptyLibrary(), order: mp.order, entries: mp.entries, meta: mp.meta }, covers: mp.covers, problems: mp.problems, dropped: mp.dropped };
}

// (at: on a site Shiori doesn't know, the address the file gives: release checks will ask it)
export const short = (e) => ({ id: e.id, name: typeof e.name === 'string' ? e.name : '', siteId: e.siteId, ...(getAdapter(e.siteId) ? {} : { at: seriesUrl(e) || e.url }) });

/** Short stable fingerprint of what an import will do (dry run vs apply must agree). */
export function planId(mode, summary) {
  const ids = (l) => l.map((x) => x.id).sort().join(',');
  const s = `${mode}|a:${ids(summary.added)}|u:${ids(summary.updated)}|r:${ids(summary.removed)}|s:${ids(summary.skippedDeleted)}|x:${ids(summary.restored)}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36) + '-' + s.length.toString(36);
}

/**
 * Plan an import (dry run). Nothing is written; the caller persists `lib` + `covers`.
 *
 * merge:   file entries merge into the library entry by entry (newer edits / furthest reading
 *          win, exactly like sync). Series you deleted here are NOT re-added.
 * replace: the file decides which series exist: series not in the file are deleted (on every
 *          device), deleted series that are in the file come back, and the file's order/layout
 *          becomes the library's. Per entry it still merges like sync, so it never rolls back
 *          reading or newer edits on another device. The background syncs first so that the
 *          plan sees series that so far only exist on other devices.
 * The file is a Shiori backup (its edit times and deletes merge in like another device's)
 * or a MangaPin export.
 *
 * @param {object} local             current library
 * @param {Set<string>} localCovers  cover keys present locally
 * @param {string} text              file contents
 * @param {'merge'|'replace'} mode
 * @param {'shiori'|'mangapin'} [source]  what the user chose to import (a Shiori backup or server snapshot, or a MangaPin export)
 */
export function planImport(local, localCovers, text, mode, now = Date.now(), source) {
  const read = readImportFile(text);
  // the user says what they are importing; a file of the other kind is refused, not guessed
  if (source && (source === 'mangapin') !== (read.kind === 'mangapin')) {
    throw new Error(read.kind === 'mangapin' ? 'this is a MangaPin export — choose "MangaPin export" above' : 'this is a Shiori file — choose "Shiori backup" above');
  }
  const { lib: file, covers: fileCovers } = read;
  adoptKnown(file, 0); // (a backup from before Shiori knew the site too)
  if (read.kind === 'mangapin') { // a series you have, its address written another way (host name, www., decoded, whole address): that series
    const find = locator(local);
    for (const [id, e] of file.entries) {
      if (getAdapter(e.siteId)) continue;
      const slug = String(e.slug ?? ''), { entry, match } = find(/^https?:/i.test(slug) ? slug : `https://${e.siteId}${slug}`);
      if (entry && match.kind === 'series') file.entries.set(id, withField(withField(e, 'siteId', entry.siteId), 'slug', entry.slug));
    }
    // a cover it has no picture of (MangaPin loses some), or none at all: yours stays
    const mine = new Map([...Object.values(local.trash || {}).map((t) => t.e).filter(Boolean), ...local.entries.values()].map((e) => [seriesKey(e), e.img]));
    for (const [id, e] of file.entries) {
      const img = local.entries.get(id)?.img ?? mine.get(seriesKey(e));
      if (img && !fileCovers.has(e.img) && !localCovers.has(e.img)) file.entries.set(id, withField(e, 'img', img));
    }
  }
  // a file's choices can't outrank yours for good (times capped at now), and a site is only ever put on
  // one of its built-in domains: a shared backup could send a site's series, and their checks, to a look-alike
  const capT = (t) => (typeof t === 'number' && t > now ? now : t);
  const cap = (v) => (v && typeof v === 'object' && typeof v.ts === 'number' && v.ts > now ? { ...v, ts: now } : v);
  const capAll = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).map(([k, v]) => [k, cap(v)]));
  const bare = (h) => h.toLowerCase().replace(/^www\./, '');
  const own = (id, host) => Object.hasOwn(SITES, id) && typeof host === 'string'
    && [SITES[id].host, ...(SITES[id].mirrors || []), ...(SITES[id].legacyHosts || [])].map(bare).includes(bare(host));
  file.sites = Object.fromEntries(Object.entries(capAll(file.sites)).filter(([id, v]) => own(id, v && v.host)));
  file.seen = capAll(file.seen);
  // a count no one reads in a day could never be lowered again (merge.mergeDays keeps the highest)
  file.days = Object.fromEntries(Object.entries(file.days || {}).map(([dev, days]) => [dev, Object.fromEntries(Object.entries(days || {}).filter(([, n]) => n <= 10000))]));
  file.labels = { ...file.labels, folder: capAll(file.labels && file.labels.folder) };
  const capEntry = (e) => {
    let x = capT(e.ts) === e.ts ? e : withField(e, 'ts', now);
    for (const k of ['progress', 'latest', 'next']) { const v = cap(x[k]); if (v !== x[k]) x = withField(x, k, v); }
    return x;
  };
  for (const [id, e] of file.entries) file.entries.set(id, capEntry(e));
  const capMeta = (m) => { // edit, correction and restore times, older names (b, pe) too
    if (!m || typeof m !== 'object') return m;
    const c = { ...m };
    for (const k of ['r', 'b', 'pm', 'pe', 'rs', 'lm']) if (k in c) c[k] = capT(c[k]);
    if (c.f && typeof c.f === 'object') c.f = Object.fromEntries(Object.entries(c.f).map(([k, t]) => [k, capT(t)]));
    if (Array.isArray(c.pf)) c.pf = c.pf.map(cap);
    return c;
  };
  for (const [id, m] of file.meta) file.meta.set(id, capMeta(m));
  for (const [id, t] of file.tombs) file.tombs.set(id, capT(t));
  // its trash too: a delete dated ahead would never leave it, and Restore would bring the series back dated ahead
  file.trash = Object.fromEntries(Object.entries(mergeTrash(file.trash, {}, now)).map(([id, t]) => [id, t.e ? { at: capT(t.at), e: capEntry(t.e), ...(t.m ? { m: capMeta(t.m) } : {}) } : { at: capT(t.at), gone: capT(t.gone) }]));
  const summary = {
    mode,
    kind: read.kind,
    fileEntries: file.entries.size,
    dropped: read.dropped || 0, // entries in the file Shiori can't read (not counted above)
    fileCovers: fileCovers.size,
    problems: read.problems.slice(0, 50),
    problemCount: read.problems.length,
    added: [], updated: [], unchanged: 0, removed: [], skippedDeleted: [], restored: [],
    missingCovers: [], unverifiedCovers: [], newCovers: 0,
  };

  // Cover keys should be local:<bytes>:<md5>.webp of the data. Covers that do not verify are
  // still kept verbatim (the key derivation is MangaPin's, not ours) but are not synced.
  for (const [k, v] of fileCovers) {
    if (!verifyCover(k, v)) summary.unverifiedCovers.push(k);
  }

  let lib;
  if (mode === 'replace') {
    // a series counts as "in the file" whatever id it has here (it is merged, not deleted)
    const fileSeries = new Set([...file.entries.values()].map(seriesKey));
    const keep = new Set([...file.entries.keys(), ...[...local.entries].filter(([, e]) => fileSeries.has(seriesKey(e))).map(([id]) => id)]);
    const tombs = new Map(local.tombs);
    for (const [id, e] of local.entries) {
      if (keep.has(id)) continue;
      tombs.set(id, tombTime(metaOf(e, local.meta.get(id)), now));
    }
    const liveSeries = new Set([...local.entries.values()].map(seriesKey));
    for (const id of file.entries.keys()) {
      // restored = the series was deleted here, not merely folded into an entry that is still live
      if (local.tombs.has(id) && !local.entries.has(id) && !liveSeries.has(seriesKey(file.entries.get(id)))) summary.restored.push(short(file.entries.get(id)));
      tombs.delete(id);
      // keeping/restoring a series is a user decision as of now: it must outlive any
      // tombstone another device still has (rs/u only decide deletes, not field values),
      // also one stamped while this clock ran ahead
      file.meta.set(id, { ...file.meta.get(id), rs: Math.max(now, (local.tombs.get(id) ?? -Infinity) + 1) });
    }
    const kept = { ...local, entries: new Map([...local.entries].filter(([id]) => keep.has(id))), meta: new Map(local.meta), tombs: new Map() };
    // one that waits in the trash comes back as it is there: what you read and edited since the file stays (as Restore)
    const trashed = new Map(Object.entries(local.trash || {}).filter(([, t]) => t.e).sort(([, a], [, b]) => a.at - b.at).map(([, t]) => [seriesKey(t.e), t.e]));
    for (const [id, e] of file.entries) {
      const had = local.trash?.[id]?.e ?? trashed.get(seriesKey(e));
      if (!had || local.entries.has(id) || liveSeries.has(seriesKey(e))) continue;
      kept.entries.set(id, withField(had, 'id', id)); kept.meta.set(id, trashMeta(had));
    }
    const merged = mergeLibraries(file, kept);
    for (const [id, t] of merged.tombs) tombs.set(id, Math.max(tombs.get(id) ?? -Infinity, t)); // incl. folded duplicates
    // the file's order, with each series under the id that survived de-duplication
    const survivor = new Map([...merged.entries].map(([id, e]) => [seriesKey(e), id]));
    const order = [...new Set([...file.order.map((id) => survivor.get(seriesKey(file.entries.get(id)))), ...merged.order])].filter((id) => merged.entries.has(id));
    lib = { ...merged, tombs, order, layoutTs: now };
  } else {
    // deleted here and not live under another id (a folded duplicate is merged, not skipped)
    const liveSeries = new Set([...local.entries.values()].map(seriesKey));
    const skip = new Set([...file.entries].filter(([id, e]) => local.tombs.has(id) && !local.entries.has(id) && !liveSeries.has(seriesKey(e))).map(([id]) => id));
    for (const id of skip) { summary.skippedDeleted.push(short(file.entries.get(id))); file.entries.delete(id); file.meta.delete(id); }
    file.order = file.order.filter((id) => !skip.has(id));
    const merged = mergeLibraries({ ...local, layoutTs: now }, { ...file, layoutTs: 0 });
    lib = { ...merged, layoutTs: now };
  }
  // classify by series, so the same series under another id counts as updated, not added
  const localBySeries = new Map([...local.entries.values()].map((e) => [seriesKey(e), e]));
  const libBySeries = new Map([...lib.entries.values()].map((e) => [seriesKey(e), e]));
  const restoredIds = new Set(summary.restored.map((x) => x.id));
  const counted = new Set(); // one series under two ids in the file counts once
  for (const [id, e] of file.entries) {
    if (restoredIds.has(id) || counted.has(seriesKey(e))) continue;
    counted.add(seriesKey(e));
    const le = local.entries.get(id) || localBySeries.get(seriesKey(e));
    const me = libBySeries.get(seriesKey(e));
    if (!le) summary.added.push(short(e));
    else if (JSON.stringify(le) !== JSON.stringify(me)) summary.updated.push(short(e));
    else summary.unchanged++;
  }

  // every series this import deletes here — replace's "not in the file", and in either mode the
  // deletes a backup carries from its device — so the dry run never hides one
  for (const [id, e] of local.entries) if (!lib.entries.has(id) && !libBySeries.has(seriesKey(e))) summary.removed.push(short(e));

  // covers referenced but present neither in the file nor locally (tolerated, preserved);
  // a snapshot's covers come from the server with the next sync
  for (const e of read.kind === 'snapshot' ? [] : lib.entries.values()) {
    if (typeof e.img === 'string' && e.img.startsWith('local:') && !fileCovers.has(e.img) && !localCovers.has(e.img)) {
      summary.missingCovers.push({ ...short(e), img: e.img });
    }
  }
  // what else of yours it changes, which no list of series shows
  const count = (l) => Object.values(l.trash || {}).filter((t) => t.e).length, same = (a, b) => canonical(a) === canonical(b);
  const names = (l) => mergeLabels(l.labels, emptyLabels()).folder, was = names(local);
  summary.folders = Object.entries(names(lib)).filter(([k, v]) => v.name !== was[k]?.name).map(([k, v]) => [Number(k), v.name]);
  summary.daysChanged = !same(mergeDays(lib.days, {}), mergeDays(local.days, {}));
  summary.trash = count(lib) - count(local);
  summary.planId = planId(mode, summary);

  const used = new Set(referencedImgKeys([...lib.entries.values(), ...Object.values(lib.trash || {}).map((t) => t.e)]));
  const covers = new Map([...fileCovers].filter(([k]) => !localCovers.has(k) && used.has(k)));
  summary.newCovers = covers.size;
  return { summary, lib, covers };
}

// ---- local edits ----------------------------------------------------------------------

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function newId(existing = new Set()) {
  for (;;) {
    let id = '';
    while (id.length < 10) {
      const buf = new Uint8Array(16);
      crypto.getRandomValues(buf);
      for (const b of buf) if (b < 248 && id.length < 10) id += ALNUM[b % 62]; // 248 = 4*62: unbiased
    }
    if (ID_RE.test(id) && !existing.has(id)) return id;
  }
}

/** Deleted or moved (a new id) meanwhile, here or on another computer. */
export const GONE = 'This series is no longer in your library: it was deleted or moved meanwhile.';

/** Apply user edits to "rest" fields. `patch` values of undefined delete the field. */
export function editEntry(lib, id, patch, now = Date.now()) {
  const e = lib.entries.get(id);
  if (!e) throw new Error(GONE);
  let out = e;
  const edited = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'progress' || k === 'latest' || k === 'next' || k === 'ts' || k === 'id' || k === 'createTs') continue;
    edited.push(k);
    if (v === undefined) { if (Object.prototype.hasOwnProperty.call(out, k)) { out = { ...out }; delete out[k]; } }
    else out = withField(out, k, v);
  }
  const ts = now > (e.ts || 0) ? now : (e.ts || 0) + 1;
  out = withField(out, 'ts', ts);
  lib.entries.set(id, out);
  const m = metaOf(e, lib.meta.get(id));
  // only the edited fields get the new time; the rest keep the base time r
  const f = { ...(m.f || {}) };
  for (const k of edited) f[k] = ts;
  lib.meta.set(id, metaOf(out, { ...m, f }));
  return out;
}

/**
 * The dates a folder change sets by itself: Started on leaving Planned, Finished on entering
 * Completed, each only when the entry has none (replaceEnd: you chose to replace the Finished date).
 * Dates already in `patch` (even a cleared one) are yours and win. Returns a new patch.
 */
export function folderDates(e, patch, now, { replaceEnd = false } = {}) {
  if (!('folder' in patch) || patch.folder === undefined || patch.folder === e.folder) return patch;
  const out = { ...patch };
  if (e.folder === PLANNED && !e.startTs && !('startTs' in patch)) out.startTs = now;
  if (patch.folder === COMPLETED && (!e.endTs || replaceEnd) && !('endTs' in patch)) out.endTs = now;
  return out;
}

/**
 * Series pinned on a site before Shiori knew it (stored by host name: "www.manganato.gg" +
 * "/manga/x") belong to that built-in site now: its siteId and slug, so tracking, the box and
 * release checks find them. A normal edit, so it syncs. Returns how many changed.
 */
export function adoptKnown(lib, now = Date.now()) {
  let n = 0;
  for (const [id, e] of lib.entries) {
    if (typeof e.siteId !== 'string' || getAdapter(e.siteId)) continue;
    const s = String(e.slug ?? '');
    const url = /^https?:\/\//i.test(s) ? s : s.startsWith('/') ? `https://${e.siteId}${s}` : typeof e.url === 'string' ? e.url : null;
    const m = url ? matchUrl(url) : null;
    if (!m || !m.slug || m.kind !== 'series') continue;
    editEntry(lib, id, { siteId: m.siteId, slug: m.slug, url: liveUrl(m.siteId, url) }, now);
    n++;
  }
  return n;
}

/**
 * Editor form -> patch with only the fields the user actually changed. `initial` and
 * `current` are the form values when the dialog opened and on Save, so an untouched Save is
 * a no-op and a field edited elsewhere meanwhile is not overwritten with a stale value.
 * Tags keep the entry's own order for kept tags (MangaPin stores them unsorted).
 */
export function formPatch(entry, initial, current) {
  const patch = {};
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const k of Object.keys(current)) {
    if (k === 'tags') {
      const was = [...initial.tags].sort(), now = [...new Set(current.tags)].sort();
      if (same(was, now)) continue;
      const keep = new Set(now);
      const own = (Array.isArray(entry.tags) ? entry.tags : []).filter((t) => keep.has(t));
      patch.tags = [...own, ...now.filter((t) => !own.includes(t))];
    } else if (!same(initial[k], current[k])) {
      patch[k] = current[k] === undefined ? null : current[k]; // cleared: a message drops a key whose value is undefined
    }
  }
  return patch;
}

/**
 * Set progress. `manual` = a deliberate correction (may go backwards; becomes the new
 * reference point, see merge.js); otherwise forward-only (auto-tracking).
 * Returns true if the entry changed.
 */
export function setProgress(lib, id, chap, { manual = false, slug, now = Date.now() } = {}) {
  const e = lib.entries.get(id);
  if (!e || typeof chap !== 'number' || !Number.isFinite(chap) || chap < 0) return false;
  const cur = e.progress;
  if (!manual && cur && typeof cur.chap === 'number' && chap <= cur.chap) return false;
  if (manual && cur && cur.chap === chap) return false;
  const ts = now > (e.ts || 0) ? now : (e.ts || 0) + 1; // strictly newer than the entry
  const m = metaOf(e, lib.meta.get(id));
  // after every read it knows; not after a release check or an edit: another device's reads since the undone one still count
  const at = Math.max(now, ...[cur, ...(m.pf || []), { ts: m.pm }].map((p) => (p?.ts || 0) + 1));
  const progress = { chap };
  if (slug !== undefined && slug !== null && slug !== '') progress.slug = String(slug);
  progress.ts = at;
  let out = withField(e, 'progress', progress);
  out = withField(out, 'ts', Math.max(ts, at));
  lib.entries.set(id, out);
  // the new read is newer than every earlier event and (auto) further than all of them,
  // so it dominates the whole frontier
  const meta = { ...m };
  delete meta.pf; delete meta.pm;
  if (manual) meta.pm = at;
  else if (m.pm !== undefined) meta.pm = m.pm;
  lib.meta.set(id, meta);
  return true;
}

/**
 * Correct the latest chapter (a site listed a wrong one): it may go down, and the wrong one stays gone, here (release
 * checks skip it) and on every device (merge.js). `next` is put right too when it pointed past it. Returns true if it changed.
 */
export function setLatest(lib, id, chap, now = Date.now()) {
  const e = lib.entries.get(id), was = e?.latest?.chap;
  if (!e || typeof chap !== 'number' || !Number.isFinite(chap) || chap < 0 || chap === was) return false;
  const ts = now > (e.ts || 0) ? now : (e.ts || 0) + 1;
  let out = withField(e, 'latest', { chap, ts: e.latest?.ts ?? ts }); // found when it was: a correction is no new chapter
  if (e.next?.chap > chap) out = withField(out, 'next', { chap, ts }); // the next check finds the real one
  out = withField(out, 'ts', ts);
  lib.entries.set(id, out);
  const { lw, ...m } = metaOf(e, lib.meta.get(id));
  const wrong = was > chap && !(lw > was) ? was : lw; // (corrected once more: the site may still list the first wrong one)
  lib.meta.set(id, { ...m, lm: ts, ...(wrong > chap ? { lw: wrong } : {}) });
  return true;
}

export function deleteEntry(lib, id, now = Date.now()) {
  const e = lib.entries.get(id);
  if (!e) return false;
  lib.tombs.set(id, tombTime(metaOf(e, lib.meta.get(id)), now));
  lib.entries.delete(id);
  lib.meta.delete(id);
  lib.order = lib.order.filter((x) => x !== id);
  return true;
}

/** Delete a series you chose to delete: it waits in the trash for 30 days (merge.mergeTrash), on every synced device. */
export const trashEntry = (lib, id, now = Date.now()) => trashEntries(lib, [id], now) > 0;

/** The same for many: the trash is gone through once, not once per series. Returns how many were deleted. */
export function trashEntries(lib, ids, now = Date.now()) {
  const trash = mergeTrash(lib.trash, {}, now);
  let n = 0;
  for (const id of ids) {
    const e = lib.entries.get(id);
    if (!e) continue;
    // at its tombstone's time: after a restore of its id (a replace import), also one stamped while another clock ran ahead
    trash[id] = { at: tombTime(metaOf(e, lib.meta.get(id)), now), e, m: trashTimes(e, lib.meta.get(id)) };
    deleteEntry(lib, id, now);
    n++;
  }
  if (n) lib.trash = trash;
  return n;
}

/** The edit times of a series from the trash, where it has none (deleted by a Shiori up to 0.8.4): its chapter and its empty fields are your last word (without a time, an older backup's further chapter or cleared score came back). */
const trashMeta = (e) => metaOf(e, { r: e.ts, f: Object.fromEntries(['score', 'startTs', 'endTs', 'type', 'img'].filter((k) => !(k in e)).map((k) => [k, e.ts])), pm: e.progress?.ts });

/**
 * Bring a series back from the trash: a new id with everything it had. The old id stays deleted, and is folded into the
 * new one (merge.dedupeSeries): what you read on a device that still holds it, not synced since, joins the restored series.
 * Refused if the series is in the library again.
 */
export function restoreEntry(lib, id, now = Date.now()) {
  const t = mergeTrash(lib.trash, {}, now)[id];
  if (!t?.e) throw new Error('That series is no longer in the trash.');
  const k = seriesKey(t.e);
  for (const o of lib.entries.values()) if (seriesKey(o) === k) throw new Error(`“${o.name}” is already in your library.`);
  const fresh = newId(new Set([...lib.entries.keys(), ...lib.tombs.keys(), ...Object.keys(lib.trash)]));
  const e = withField(withField(t.e, 'id', fresh), 'ts', Math.max(now, (t.e.ts || 0) + 1));
  addEntry(lib, e, now);
  lib.meta.set(fresh, t.m ? metaOf(e, t.m) : trashMeta(e));
  takeSeen(lib, fresh, t.at, now); // read on while it was in the trash
  const at = Math.max(now, t.at); // (see purgeTrash)
  lib.trash = { ...lib.trash, [id]: { at, gone: at } };
  lib.folds = new Set([...(lib.folds || []), id]);
  return fresh;
}

/**
 * Where you read on to there before (noted as read before pinning, since `since`), for Move and Restore: the next chapter is
 * taken (forward only). One further on may have been only a look: it is left as it is, and returned ({id, chap, known, url})
 * for you to save, as a skip is (a notice asks).
 */
export function takeSeen(lib, id, since = 0, now = Date.now()) {
  const e = lib.entries.get(id), r = e && seenFor(lib.seen, e.siteId, e.slug, now);
  if (!r || !(r.ts >= since)) return null;
  const p = e.progress?.chap, read = typeof p === 'number' ? p : null;
  if (inOrder(r.chap, read)) { setProgress(lib, id, r.chap, { slug: r.slug, now }); return null; }
  return { id, chap: r.chap, known: read, url: chapterUrl(e, { chap: r.chap, slug: r.slug }) };
}

/** Delete series from the trash for good (all of it without ids): on every synced device. */
export function purgeTrash(lib, ids, now = Date.now()) {
  const trash = mergeTrash(lib.trash, {}, now);
  // stamped now, and never before the delete (a computer whose clock is behind): it beats every copy of the
  // series it was made from, and outlives them
  for (const id of ids ?? Object.keys(trash)) if (trash[id]?.e) { const at = Math.max(now, trash[id].at); trash[id] = { at, gone: at }; }
  lib.trash = trash;
}

/**
 * Move a series to another site (the old one died or changed domain): a new entry with the new
 * site + slug carries over everything that is yours — progress (as a chapter number), folder,
 * tags, score, dates, cover, name — and the old id is deleted. The old site's chapter data
 * (latest/next, site ids) dies with the old id, so no device can sync it back onto the new site.
 * Returns the new id.
 */
export function moveEntry(lib, id, { siteId, slug, url }, now = Date.now()) {
  const e = lib.entries.get(id);
  if (!e) throw new Error(GONE);
  if (!siteId || !slug) throw new Error('That is not a series page.');
  const target = seriesKey({ siteId, slug });
  if (target === seriesKey(e)) throw new Error('The series is already on that site.');
  for (const o of lib.entries.values()) if (seriesKey(o) === target) throw new Error(`“${o.name}” is already in your library under that site.`);
  const newIdv = newId(new Set([...lib.entries.keys(), ...lib.tombs.keys()]));
  const drop = new Set(['latest', 'next', 'rawId', 'titleId', 'url']);
  let out = {};
  for (const k of Object.keys(e)) if (!drop.has(k)) Object.defineProperty(out, k, { value: e[k], enumerable: true, writable: true, configurable: true });
  out = withField(withField(withField(out, 'siteId', siteId), 'slug', slug), 'id', newIdv);
  if (url) out = withField(out, 'url', url);
  // the chapter and when you read it carry over; the old site's chapter slug does not
  if (typeof e.progress?.chap === 'number') out = withField(out, 'progress', { chap: e.progress.chap, ts: e.progress.ts ?? now }); // (0: not known, a CSV without it)
  out = withField(out, 'ts', Math.max(now, (e.ts || 0) + 1));
  const at = lib.order.indexOf(id);
  lib.entries.set(newIdv, out);
  lib.meta.set(newIdv, metaOf(out, { r: out.ts }));
  lib.order.splice(at < 0 ? lib.order.length : at, 0, newIdv);
  deleteEntry(lib, id, now);
  return newIdv;
}

/** Local calendar day of a time, 'YYYY-MM-DD' (the reading log's key). */
export function dayKey(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** One chapter read on this device today (see mergeDays). */
export function countRead(lib, device, now = Date.now()) {
  const days = lib.days || (lib.days = {});
  const mine = days[device] || (days[device] = {});
  const k = dayKey(now);
  mine[k] = (mine[k] || 0) + 1;
}

/** Add a new entry (already in MangaPin shape). Returns it. */
export function addEntry(lib, entry, now = Date.now()) {
  lib.entries.set(entry.id, entry);
  lib.meta.set(entry.id, metaOf(entry, { r: entry.ts ?? now }));
  lib.order.push(entry.id); // appended, like sync does for entries the server has not seen
  return entry;
}

export function findBySeries(lib, siteId, slug) {
  const k = seriesKey({ siteId, slug });
  for (const e of lib.entries.values()) if (seriesKey(e) === k) return e;
  return null;
}

/** A title for comparing: case, Latin accents, spaces and punctuation don't count; other scripts' marks do (バス is not ハス). */
export const titleKey = (s) => String(s ?? '').slice(0, 300).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}\p{M}]/gu, '');

/** Series with the same title, two or more of them (one pinned on two sites, say). A novel and its comic are two series. */
export function sameTitles(entries) {
  const by = new Map();
  for (const e of entries) {
    const t = titleKey(e.name), k = `${e.type ?? 1}|${t}`; // no type = comic
    if (t) by.set(k, [...(by.get(k) || []), e]);
  }
  return [...by.values()].filter((g) => g.length > 1);
}

/** At most `k` letters (or words) added, dropped or changed from a to b. */
const near = (a, b, k, i = 0, j = 0) => {
  while (i < a.length && a[i] === b[j]) { i++; j++; }
  if (i === a.length || j === b.length) return a.length - i + b.length - j <= k;
  return k > 0 && (near(a, b, k - 1, i + 1, j + 1) || near(a, b, k - 1, i + 1, j) || near(a, b, k - 1, i, j + 1));
};
/**
 * Pairs that may be one series under two titles, for you to look at: one word more or less (of four or more), up to two
 * other letters (of ten or more), or nearly the same cover. Not two with other numbers ("Part 2"), nor the ones sameTitles finds.
 * shortcut: compares every two series: 137 take 2 ms, 5,000 take 1.5 s; index the titles if libraries get that big
 * @param {Map<string, Uint32Array|null>} looks  cover key -> cover.coverLook
 * @returns {{pair: object[], title: boolean, cover: boolean}[]}
 */
export function maybeSame(entries, looks = new Map()) {
  const all = [...entries].map((e) => {
    const t = titleKey(e.name), words = String(e.name ?? '').slice(0, 300).replace(/['’`]/g, '').split(/[^\p{L}\p{N}\p{M}]+/u).map(titleKey).filter(Boolean);
    return { e, t, words, type: e.type ?? 1, nums: t.replace(/\P{Nd}/gu, ''), look: looks.get(e.img), alike: 0 };
  }).filter((x) => x.t);
  const out = [];
  for (const [i, a] of all.entries()) for (let j = i + 1; j < all.length; j++) {
    const b = all[j];
    if (a.type !== b.type || a.t === b.t) continue;
    const few = Math.min(a.words.length, b.words.length), cover = !!a.look && !!b.look && sameLook(a.look, b.look);
    const title = a.nums === b.nums && ((few >= 4 && Math.abs(a.words.length - b.words.length) === 1 && near(a.words, b.words, 1))
      || (Math.min(a.t.length, b.t.length) >= 10 && Math.abs(a.t.length - b.t.length) <= 2 && near(a.t, b.t, 2)));
    if (cover) { a.alike++; b.alike++; }
    if (title || (cover && a.alike < 3 && b.alike < 3)) out.push({ a, b, title, cover }); // (counted so far: a shared picture must not fill the memory with pairs)
  }
  // one picture on many series is the site's own ("no cover", its logo), no sign that they are one
  return out.map(({ a, b, title, cover }) => ({ pair: [a.e, b.e], title, cover: cover && a.alike < 3 && b.alike < 3 })).filter((x) => x.title || x.cover);
}

/**
 * Keep one of what Duplicates shows as the same series: it goes on to the furthest chapter read of them, the others go to
 * the trash. `shown`: their titles by id, as you saw them: one renamed, moved or deleted since is left alone.
 * Forward only, like reading: a chapter further on from another computer still wins. Returns how many went.
 */
export function keepOne(lib, id, shown, now = Date.now()) {
  const asSeen = (x) => lib.entries.has(x) && lib.entries.get(x).name === shown[x];
  const rest = asSeen(id) ? Object.keys(shown).filter((x) => x !== id && asSeen(x)).map((x) => lib.entries.get(x)) : [];
  if (!rest.length) throw new Error('These have changed in your library meanwhile: look at the list again.');
  const day = Math.max(...[lib.entries.get(id), ...rest].map((e) => e.progress?.ts || 0));
  if (setProgress(lib, id, Math.max(...rest.map((e) => (Number.isFinite(e.progress?.chap) ? e.progress.chap : -1))), { now })) {
    const e = lib.entries.get(id); // no reading today: last read the newest day of them (never before its own: a correction of it would win)
    lib.entries.set(id, withField(e, 'progress', { ...e.progress, ts: day }));
  }
  return trashEntries(lib, rest.map((e) => e.id), now);
}

/** New chapters past your progress. Series you have not started are not "unread". */
export function isUnread(e, min = 1) {
  const l = e.latest && typeof e.latest.chap === 'number' ? e.latest.chap : null;
  const p = e.progress && typeof e.progress.chap === 'number' ? e.progress.chap : null;
  // from 1: also half a chapter (10.5 after 10). The 1e-6: 4.6 - 1.6 is 2.9999999999999996
  return l !== null && p !== null && l > p && (min <= 1 || l - p >= min - 1e-6);
}

/** A series in Hiatus you had read to the end has a new chapter. (One you paused half-way has some waiting anyway: no news. Nor is the first check.) */
export const cameBack = (before, after) => before?.folder === HIATUS && after?.folder === HIATUS && after.latest?.chap > before.latest?.chap && !isUnread(before) && isUnread(after);

/**
 * What a sync or import changed that you may not expect, for a notice that stays until you act:
 * a series you deleted that came back (a backup restored on another device), and, when asked
 * (`progress`: a Replace import), progress that came back from a copy older than the series' pin (you
 * re-pinned it; an old backup still had the old chapter). Normal reading on another device is
 * neither: a sync or a merge import doesn't ask, because there an "older" chapter is that reading (both
 * pinned the series before: the copies fold into the later pin's time). A merge keeps a deleted copy
 * deleted, and a fold doesn't keep which copy a chapter came from, so a sync can't tell one either.
 * @returns {{kind:'restored'|'progress', id:string, name:string, from?:number|null, to?:number}[]}
 */
export function surprises(before, after, { restored = true, progress = false } = {}) {
  const out = [];
  const was = new Map([...before.entries.values()].map((e) => [seriesKey(e), e]));
  for (const e of after.entries.values()) {
    const w = was.get(seriesKey(e));
    if (!w) {
      if (restored && before.tombs.has(e.id)) out.push({ kind: 'restored', id: e.id, name: String(e.name || e.slug) });
      continue;
    }
    const p = e.progress, from = typeof w.progress?.chap === 'number' ? w.progress.chap : null;
    if (progress && typeof p?.chap === 'number' && (from === null || p.chap > from) && typeof p.ts === 'number' && typeof e.createTs === 'number' && p.ts < e.createTs) {
      out.push({ kind: 'progress', id: e.id, name: String(e.name || e.slug), from, to: p.chap });
    }
  }
  return out;
}
