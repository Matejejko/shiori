// Sync: /Shiori/library.json via GET -> merge -> conditional PUT, retry on 412.
// Covers are content-addressed files /Shiori/covers/<bytes>-<md5>.webp, uploaded once.

import { mergeLibraries, libraryFingerprint, metaOf, emptyLabels, mergeSites, mergeTrash } from './merge.js';
import { coverKeyToFile, parseCoverKey, verifyCover, referencedImgKeys, usableEntry, parseLibrary } from './mangapin.js';
import { md5 } from './md5.js';
import { b64ToBytes, bytesToB64 } from './base64.js';
import { DavError } from './webdav.js';

export const REMOTE_DIR = 'Shiori';
const FORMAT = 'shiori-library';
// Bump when library.json changes shape. A device that meets a newer version stops syncing instead
// of rewriting the file in a shape it doesn't understand; an older one (before 0.3) is not read.
// 3: tags are names, labels are folder names only, per-series bookkeeping is {r, f, pm, pf, rs}.
// 4: `sites`, the domain each built-in site is used on (a site that moved).
// 5: `trash`, the series you deleted, for 30 days (merge.mergeTrash). A Shiori of format 4 would drop it.
export const LIB_VERSION = 5;
const OLDEST_READ = 3;
const pathsFor = (dir = REMOTE_DIR) => ({ DIR: dir, DOC: `${dir}/library.json`, COVERS: `${dir}/covers`, BACKUPS: `${dir}/backups` });
// Server-side snapshots of library.json (the undo for a final delete or a wrong replace import):
// the server's copy is saved before the first overwrite of each day and before the push that
// follows a replace import; the newest KEEP_SNAPSHOTS of each kind stay. Covers on the server are never
// deleted, so a snapshot + /covers is a complete restore (Import -> Replace with the snapshot).
export const KEEP_SNAPSHOTS = 14;
const SNAP_RE = /^library-[0-9T:-]+(-before-import)?\.json$/;

const FULL_READ_MS = 3600e3; // see the no-op check in syncOnce
const bytes = (text) => new TextEncoder().encode(text).length;

const sortObj = (m) => Object.fromEntries([...m].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));

/** Library -> library.json object. Entries stay verbatim (their own key order). */
export function docOf(lib, now = Date.now()) {
  const order = lib.order.filter((id) => lib.entries.has(id));
  return {
    format: FORMAT,
    version: LIB_VERSION,
    updated: now,
    entries: order.map((id) => lib.entries.get(id)),
    meta: sortObj(new Map(order.map((id) => [id, metaOf(lib.entries.get(id), lib.meta.get(id))]))),
    tombs: sortObj(lib.tombs),
    labels: lib.labels || emptyLabels(),
    days: lib.days || {},
    seen: lib.seen || {},
    folds: [...(lib.folds || [])].sort(),
    sites: lib.sites || {},
    trash: mergeTrash(lib.trash, {}),
    layoutTs: lib.layoutTs || 0,
  };
}
export const toDoc = (lib, now) => JSON.stringify(docOf(lib, now));
/** The copies on the server, newest first: {name, size, day | at (the moment of an import)}. */
export async function listBackups(dav, dir = REMOTE_DIR) {
  const list = (await dav.propfind(pathsFor(dir).BACKUPS + '/', 1)) || []; // (null: none yet)
  return list.filter((x) => !x.self && !x.dir && SNAP_RE.test(x.name)).map(({ name, size }) => {
    const [, day, hh, mm, ss] = /^library-(\d{4}-\d\d-\d\d)(?:T(\d\d)[:-](\d\d)[:-](\d\d))?/.exec(name) || [];
    return { name, size, day, ...(hh ? { at: Date.parse(`${day}T${hh}:${mm}:${ss}Z`) } : {}) };
  }).sort((a, b) => (a.name < b.name ? 1 : -1));
}
/** One of them, as text (library.planImport reads it). The name comes from a message: only ever a file of that folder. */
export async function readBackup(dav, name, size, dir = REMOTE_DIR) {
  if (!SNAP_RE.test(name)) throw new Error('Not a backup of Shiori.');
  const got = await dav.getText(`${pathsFor(dir).BACKUPS}/${name}`, { size: Number(size) || 0 });
  if (!got) throw new Error('That backup is not on your server any more: open the list again.');
  return got.text;
}

const FIX_DOC = ' Delete it on your server and the next sync writes it again from this device (the backups folder next to it keeps its last good copies).';

export function fromDoc(text) {
  let d;
  if (/^\s*</.test(text)) throw new DavError('The server answered with a web page (a sign-in page?) instead of library.json. Nothing was changed; the next sync tries again.', 0, 'format');
  try { d = parseLibrary(text); } catch { throw Object.assign(new DavError(`library.json on the server is not valid JSON, so Shiori won't overwrite it.${FIX_DOC}`, 0, 'format'), { torn: true }); }
  return libFromDoc(d, 'library.json on the server');
}

/** Parsed library.json (or the library inside a backup) -> library. */
export function libFromDoc(d, what = 'library') {
  if (!d || d.format !== FORMAT || !Array.isArray(d.entries)) {
    throw new DavError(`${what} is not a Shiori library, so Shiori won't overwrite it.${what === 'library.json on the server' ? FIX_DOC : ''}`, 0, 'format');
  }
  if (!(typeof d.version === 'number' && d.version <= LIB_VERSION)) {
    throw new DavError(`${what} was written by a newer Shiori (format ${d.version}). Update Shiori on this device; until then it does not sync, so it can't damage the newer data.`, 0, 'format');
  }
  if (d.version < OLDEST_READ) {
    throw new DavError(`${what} is from Shiori before 0.3 (format ${d.version}), which this version no longer reads.`, 0, 'format');
  }
  const entries = new Map(), meta = new Map(), order = [];
  for (const e of d.entries) {
    if (!usableEntry(e)) continue; // crafted: unusable (see usableEntry)
    if (!entries.has(e.id)) order.push(e.id);
    entries.set(e.id, e);
    if (d.meta && d.meta[e.id]) meta.set(e.id, d.meta[e.id]);
  }
  return {
    order, entries, meta,
    tombs: new Map(Object.entries(d.tombs || {}).filter(([, t]) => typeof t === 'number')),
    labels: { folder: d.labels && typeof d.labels.folder === 'object' && d.labels.folder ? d.labels.folder : {} },
    days: d.days && typeof d.days === 'object' && !Array.isArray(d.days) ? d.days : {},
    seen: d.seen && typeof d.seen === 'object' && !Array.isArray(d.seen) ? d.seen : {},
    folds: new Set(Array.isArray(d.folds) ? d.folds.filter((x) => typeof x === 'string') : []),
    sites: mergeSites(d.sites, {}), // only well-formed {host, ts}
    trash: mergeTrash(d.trash, {}), // only well-formed items, none older than 30 days
    layoutTs: typeof d.layoutTs === 'number' ? d.layoutTs : 0,
  };
}

// Every merge decision compares device timestamps, so a device whose clock is far off would
// win (or lose) every conflict, and a clock in the future could pin progress or delete series
// for as long as it is ahead. Refuse to write until the clock agrees with the server's.
export const MAX_CLOCK_SKEW_MS = 10 * 60e3;
function checkClock(remote, t) {
  const server = remote && remote.date ? Date.parse(remote.date) : NaN;
  if (!Number.isFinite(server) || Math.abs(t - server) <= MAX_CLOCK_SKEW_MS) return;
  const min = Math.round((t - server) / 60e3);
  throw new DavError(`This computer's clock is ${Math.abs(min)} min ${min > 0 ? 'ahead of' : 'behind'} the server's. Sync is paused until it is fixed (set the time automatically), because every merge decision compares times.`, 0, 'clock');
}

const isEmpty = (lib) => libraryFingerprint(lib) === libraryFingerprint({ entries: new Map(), tombs: new Map(), folds: new Set(), labels: emptyLabels(), days: {}, seen: {}, sites: {} });
const sameContent = (a, b) => libraryFingerprint(a) === libraryFingerprint(b)
  && JSON.stringify(a.order) === JSON.stringify(b.order)
  && (a.layoutTs || 0) === (b.layoutTs || 0);

/**
 * One sync round. Never throws for "nothing to do"; throws DavError on failure.
 * @param {{store: import('./store.js').Store, dav: import('./webdav.js').WebDav, now?: ()=>number, log?: (s:string)=>void}} o
 * @returns {Promise<{pushed:boolean, pulled:number, attempts:number, conflicts:number, coversUp:number, coversDown:number}>}
 */
export async function syncOnce({ store, dav, now = Date.now, log = () => {}, dir = REMOTE_DIR, onMerge = () => {} }) {
  const { DIR, DOC, COVERS, BACKUPS } = pathsFor(dir);

  async function snapshot(text) {
    const st = await store.getSyncState();
    const iso = new Date(now()).toISOString();
    const day = iso.slice(0, 10);
    if (!st.snapNext && st.snapDay === day) return;
    const name = st.snapNext ? `library-${iso.slice(0, 23).replace(/[:.]/g, '-')}-before-import.json` : `library-${day}.json`;
    let taken = false, put = false;
    try {
      await dav.mkcol(BACKUPS);
      // another device may have taken today's snapshot already: that one is older, keep it
      // (snapCut: this device's own upload of it broke off, and the server may have kept the half)
      if (st.snapNext || st.snapCut === name || !(await dav.head(`${BACKUPS}/${name}`))) { put = true; await dav.put(`${BACKUPS}/${name}`, text, { contentType: 'application/json' }); }
      taken = true;
      await store.setSyncState({ snapDay: day, ...(st.snapNext ? { snapNext: false } : {}) /* (an import meanwhile asked for its own) */, snapCut: null, snapError: null }); // taken: a failing cleanup below must not repeat it
      const list = (await dav.propfind(BACKUPS + '/', 1)) || [];
      const names = list.filter((x) => !x.self && !x.dir && SNAP_RE.test(x.name)).map((x) => x.name);
      // each kind on its own: a day of imports must not push out the daily copies
      const old = [false, true].flatMap((imp) => names.filter((n) => n.endsWith('-before-import.json') === imp).sort().slice(0, -KEEP_SNAPSHOTS));
      for (const n of old) await dav.delete(`${BACKUPS}/${n}`);
    } catch (err) {
      log(`snapshot failed, sync continues: ${err.message}`); // a missing snapshot must never block sync
      if (!taken) await store.setSyncState({ snapError: err.message, ...(put ? { snapCut: name } : {}) }); // shown in Status: the undo is missing
    }
  }
  const state = await store.getSyncState();
  const seqAtStart = state.seq || 0;
  const stats = { pushed: false, pulled: 0, attempts: 0, conflicts: 0, coversUp: 0, coversDown: 0 };

  const makeDirs = async () => { await dav.mkcol(DIR); await dav.mkcol(COVERS); await store.setSyncState({ dirsOk: true }); };
  let dirsOld = state.dirsOk; // made by an earlier sync: may be gone since
  if (!dirsOld) await makeDirs();

  let merged, unchanged = false, head = null;
  // Cheap no-op check: nothing changed locally and the server still has what we last saw. The ETag
  // alone is not enough: Nextcloud (35, verified) can keep it for a different file written in the same
  // second, so the size must match too, and a full read happens at least hourly whatever HEAD says.
  if (!state.dirty && state.etag && now() - (state.readAt || 0) < FULL_READ_MS) {
    head = await dav.head(DOC);
    if (head && head.etag === state.etag && (!head.size || !state.size || head.size === state.size)) { merged = await store.loadLibrary(); unchanged = true; }
  }
  while (!merged) {
    stats.attempts++;
    if (stats.attempts > 6) throw new DavError('gave up after repeated 412 conflicts', 412, 'conflict');
    let remote;
    try {
      // its time grows with its size: as HEAD just said or as last read here (a new device doesn't know it: up to 5 MB)
      remote = await dav.getText(DOC, { size: Math.max(head?.size || 0, state.size || 0) || 5e6 });
    } catch (err) {
      if (err.status === 409) await store.setSyncState({ dirsOk: false });
      // timed out: the file may have grown on another device since this one last read it; the next try allows 5 MB
      if (err.kind === 'network' && state.size) await store.setSyncState({ size: 0 });
      throw err;
    }
    checkClock(remote || { date: dav.lastDate }, now());
    let remoteLib = null;
    try { if (remote) remoteLib = fromDoc(remote.text); } catch (err) {
      // this device's own upload of it broke off and the server kept the half: what it had read there is merged in here, so write it again
      if (!err.torn || !(await store.getSyncState()).docPut) throw err;
      log('library.json is cut off where this device wrote it: writing it again');
    }

    // merge + persist locally under the store lock (tracker/UI edits wait for us)
    const plan = await store.withLock(async () => {
      const local = await store.loadLibrary();
      const m = remoteLib ? mergeLibraries(remoteLib, local) : local;
      if (!sameContent(m, local)) { stats.pulled = await store.saveLibrary(m, { silent: true }); onMerge(local, m); } // what this merge changed (saved), nothing done meanwhile
      return { m, needPush: !remoteLib || !sameContent(m, remoteLib) };
    });
    if (!plan.needPush) { merged = plan.m; await store.setSyncState({ etag: remote.etag || null, size: bytes(remote.text), readAt: now() }); break; }
    // nothing at all to create it from (a new device): one wrong 404 would put an empty library over everyone's
    if (!remoteLib && isEmpty(plan.m)) { merged = plan.m; break; }

    if (remoteLib) await snapshot(remote.text);
    const body = toDoc(plan.m, now());
    const cond = remote ? (remote.etag ? { ifMatch: remote.etag } : {}) : { ifNoneMatch: '*' };
    let res;
    await store.setSyncState({ docPut: true }); // until it is through (also when the browser is closed meanwhile)
    try {
      res = await dav.put(DOC, body, { contentType: 'application/json', ...cond });
    } catch (err) {
      // oCIS 7 answers a stale If-Match with 409, not 412 (verified); without If-Match, 409 is a missing folder
      if (err.status === 412 || (err.status === 409 && cond.ifMatch)) {
        stats.conflicts++; log(`${err.status} on PUT (attempt ${stats.attempts}), re-reading`);
        // Apache marks a file's ETag weak (W/) for 1 s after a write, and If-Match never matches a weak one
        if (/^W\//.test(remote?.etag || '')) await new Promise((r) => setTimeout(r, 1100));
        continue;
      }
      if (err.status === 409 && dirsOld) { dirsOld = false; await makeDirs(); continue; } // you deleted the folder on the server
      if (err.status === 409) await store.setSyncState({ dirsOk: false });
      throw err;
    }
    if (!remote) {
      // OpenCloud ignores If-None-Match:* (verified: it overwrites with 204), so two devices
      // creating library.json at the same moment would clobber each other. Read it back; if
      // it is not what we wrote, go round again and merge with the winner via If-Match.
      // (Any remaining overwrite is healed on the next sync: local data is never discarded.)
      const check = await dav.getText(DOC, { size: bytes(body) });
      if (!check || check.text !== body) { stats.conflicts++; log('first write was overwritten by another device, re-merging'); continue; }
      res.etag = check.etag;
    }
    stats.pushed = true;
    merged = plan.m;
    await store.setSyncState({ etag: res.etag || null, size: bytes(body), readAt: now(), docPut: false });
  }

  // the library itself is on the server now: a cover failure below must not keep it "unsynced"
  await store.setSyncState({ syncedSeq: seqAtStart });

  // ---- covers ---------------------------------------------------------------------------
  // nothing changed on either side since a cover pass that went through: no cover to move either (a new
  // cover comes with a change to its series; one another device uploads late comes with the hourly full read)
  if (unchanged && state.coversOk) {
    await store.setSyncState({ lastOk: now(), lastError: '', lastStats: stats });
    return stats;
  }
  if (state.coversOk) await store.setSyncState({ coversOk: false }); // until this pass is through (a worker stopped mid-way)
  const needed = referencedImgKeys([...merged.entries.values(), ...Object.values(merged.trash || {}).map((t) => t.e)]); // + the trash's: restored anywhere with its cover
  // the listing grows with the covers (~400 B each on OpenCloud): 5,000 of them are 2 MB, more than 30 s on a slow link
  const listing = await dav.propfind(COVERS + '/', 1, { size: needed.length * 500 });
  if (listing === null) { await store.setSyncState({ dirsOk: false }); throw new DavError('covers folder missing on server', 404); }
  const remoteFiles = new Map(listing.filter((x) => !x.self && !x.dir).map((x) => [x.name, x.size]));
  const localKeys = new Set(await store.coverKeys());

  // one cover the server refuses must not stop the others: remember the first error, go on
  let coverErr = null;
  const got = []; // covers downloaded, stored 50 at a time: each store rewrites the list of all covers
  for (const key of needed) {
    const file = coverKeyToFile(key);
    if (!file) continue; // not a local:<bytes>:<md5>.webp key (e.g. a plain URL) — nothing to sync
    try {
    // cut off there (its name says its size): written again by a device that has it
    const cut = remoteFiles.get(file) > 0 && remoteFiles.get(file) !== parseCoverKey(key).bytes;
    if (localKeys.has(key) && (!remoteFiles.has(file) || cut)) {
      const b64 = await store.getCover(key);
      if (!verifyCover(key, b64)) { log(`cover ${key} does not match its key — kept locally, not uploaded`); continue; }
      const bytes = b64ToBytes(b64);
      try {
        await dav.put(`${COVERS}/${file}`, bytes, { ...(cut ? {} : { ifNoneMatch: '*' }), contentType: 'image/webp' });
      } catch (err) {
        if (err.status !== 412) throw err; // 412: someone uploaded it meanwhile — same content by construction
      }
      stats.coversUp++;
    } else if (!localKeys.has(key) && remoteFiles.has(file)) {
      const bytes = await dav.getBytes(`${COVERS}/${file}`);
      const p = parseCoverKey(key);
      if (bytes && bytes.length === p.bytes && md5(bytes) === p.md5) {
        got.push([key, bytesToB64(bytes)]);
        if (got.length >= 50) await store.putCovers(got.splice(0));
        stats.coversDown++;
      } else {
        log(`cover ${file} on server does not match its name — ignored`);
      }
    }
    } catch (err) {
      log(`cover ${file} failed: ${err.message}`);
      // a refused login (refused again and again, it gets your address locked out), "too many requests",
      // maintenance or no answer: every other cover would fail the same way, so stop here
      if (err.status === 401 || err.status === 429 || err.status === 503 || err.kind === 'network') { coverErr = err; break; }
      // the library itself synced, so a refused cover (403) is that file, not your login
      coverErr ||= err.kind === 'auth' ? new Error(`The server refused cover ${file} (HTTP ${err.status}); the rest synced.`) : err;
    }
  }
  await store.putCovers(got);
  if (coverErr) throw Object.assign(coverErr, { synced: true }); // (the library is on the server: background.js syncFailed)

  await store.setSyncState({ lastOk: now(), lastError: '', lastStats: stats, syncedSeq: seqAtStart, coversOk: true });
  return stats;
}
