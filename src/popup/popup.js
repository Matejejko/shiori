import { api, h, clear, send, getCovers, fmtChap, coverUrl, syncSummary, folderName, safeHttpUrl, applyTheme, finishUpdate } from '../ui/dom.js';
import { renderNotices } from '../ui/notices.js';
import { folderChoices } from '../lib/labels.js';
import { isUnread } from '../lib/library.js';

const $ = (id) => document.getElementById(id);
let tabId = null;
let typed = false; // you typed, or pressed Set or Pin: a change elsewhere doesn't draw over it
let drawn = ''; // the open page's series as shown
const pageKey = (cur) => JSON.stringify([cur.url, cur.entry]);
let said = ''; // "Saved", "Pinned.": the popup redraws right after, so the new view shows it, with focus on its chapter box

async function renderSync() {
  const st = await send('state');
  finishUpdate(st);
  applyTheme(st.cfg); // in case it changed since theme-boot.js read the cache
  const s = syncSummary(st.sync, st.cfg, st.hasToken);
  const pill = $('sync');
  pill.className = 'pill ' + s.cls;
  pill.textContent = s.cls === 'err' ? 'Sync error' : s.text; // the same words as the library page
  pill.title = s.text;
  return st;
}

function cover(e, covers, cls = 'thumb') {
  const url = e.img && covers[e.img] ? coverUrl(e.img, covers[e.img]) : null;
  return url ? h('img', { class: cls, src: url, attrs: { alt: '' } }) : h('div', { class: cls + ' none', attrs: { 'aria-hidden': 'true' } });
}

async function renderCurrent(lib, cfg) {
  const flash = said; said = '';
  const had = $('current').contains(document.activeElement), box = clear($('current'));
  if (tabId === null) { box.append(h('p', { class: 'muted', text: 'No active tab.' })); return; }
  let cur;
  try { cur = await send('currentTab', { tabId }); } catch (e) { box.append(h('p', { class: 'muted', text: e.message })); return; }
  drawn = pageKey(cur);
  clear(box); // Set pressed twice draws twice at once: only one card stays
  if (!cur.url || !/^https?:/.test(cur.url)) { box.append(h('p', { class: 'muted', text: 'Open a manga page to track or pin it.' })); return; }

  if (cur.entry) {
    const e = cur.entry;
    const covers = e.img ? await send('covers', { keys: [e.img] }) : {};
    clear(box);
    const p = e.progress?.chap, l = e.latest?.chap;
    const chapHere = cur.match && cur.match.kind === 'chapter' ? cur.match.chap : null;
    const input = h('input', { type: 'number', step: 'any', min: 0, value: p ?? '', attrs: { 'aria-label': 'Chapter read' }, class: 'chap' });
    const msg = h('span', { class: 'muted small', text: flash });
    box.append(
      h('div', { class: 'row now' },
        cover(e, covers, 'cover'),
        h('div', { class: 'grow' },
          h('div', { class: 'title', text: e.name }),
          h('div', { class: 'muted small line' }, h('span', { text: cur.site || e.siteId }), h('span', { text: folderName(lib.labels, e.folder) })),
          h('div', { class: 'small read', text: `Read ${fmtChap(p)}${l < p ? '' : ` / latest ${fmtChap(l)}`}` }),
          typeof p === 'number' && typeof l === 'number' ? h('progress', { attrs: { max: l, value: Math.min(p, l), 'aria-hidden': 'true' } }) : null,
          chapHere !== null && chapHere !== undefined ? h('div', { class: 'small', text: `This page: chapter ${fmtChap(chapHere)}` }) : null,
        ),
      ),
      h('form', { class: 'row tight correct', on: { submit: async (ev) => {
        ev.preventDefault();
        const chap = input.value.trim() === '' ? NaN : Number(input.value);
        if (!Number.isFinite(chap) || chap < 0) { msg.textContent = 'Enter a chapter number'; return; }
        try {
          const r = await send('setProgress', { id: e.id, chap, manual: true, url: cur.url });
          msg.textContent = said = r.ok ? 'Saved' : 'Unchanged';
          refresh();
        } catch (err) { msg.textContent = err.message; }
      } } },
        h('label', { class: 'small', text: 'Progress' }), input, h('button', { type: 'submit', class: 'ghost', text: 'Set' }), msg),
    );
    if (flash || had) input.focus();
    return;
  }

  if (cur.match && cur.match.siteId && !cur.match.slug) {
    box.append(h('div', { class: 'title', text: cur.site }), h('p', { class: 'muted small', text: 'Open a series or chapter page to pin or track it.' }));
    return;
  }
  if (cur.match || cur.url) {
    const supported = !!(cur.match && cur.match.siteId);
    const name = h('input', { type: 'text', placeholder: 'Name (leave empty: taken from the page)', attrs: { 'aria-label': 'Name' }, class: 'grow' });
    const folder = h('select', { attrs: { 'aria-label': 'Folder' } }, // every folder you have; starts in the release-check one
      folderChoices(lib.labels, lib.entries).map(([f, n]) => h('option', { value: f, text: n, selected: f === cfg.releaseFolder })));
    const at = Math.max(cur.here ?? -1, cur.seen?.chap ?? -1), from = at < 0 ? '' : String(at);
    const chapter = h('input', { type: 'number', step: 'any', min: 0, value: from, attrs: { id: 'chapterRead' } });
    const status = h('span', { class: 'muted small', text: flash, attrs: { role: 'status' } });
    const btn = h('button', { type: 'submit', text: 'Pin series' });
    // a page of a series you have, which its address doesn't say: the chapter goes to that one
    const which = cur.others.length ? h('select', { attrs: { 'aria-label': 'Series' }, on: { change: () => {
      for (const el of [name, folder]) el.hidden = !!which.value;
      btn.textContent = which.value ? 'Save chapter' : 'Pin series';
    } } }, h('option', { value: '', text: 'A new series' }), cur.others.map((o) => h('option', { value: o.id, text: typeof o.read === 'number' ? `${o.name} (at ${fmtChap(o.read)})` : o.name }))) : null;
    box.append(
      h('div', { class: 'title', text: supported ? `${cur.site} series` : new URL(cur.url).hostname }),
      h('div', { class: 'muted small', text: supported
        ? (cur.match.kind === 'chapter' ? `Chapter ${fmtChap(cur.match.chap)} of “${cur.match.slug}”` : `“${cur.match.slug}”`)
        : cur.here !== null ? `This page: chapter ${fmtChap(cur.here)}` : 'No chapter found on this page. On a chapter, type its number: Shiori follows on from there where it can.' }),
      cur.seen ? h('div', { class: 'small read', text: `You've read up to chapter ${fmtChap(cur.seen.chap)}. Pinning starts there.` }) : '', // (native append would print null)
      h('form', { class: 'stack', on: { submit: async (ev) => {
        ev.preventDefault();
        const chap = chapter.value.trim() === '' ? null : Number(chapter.value);
        if (which?.value && chap === null) { status.textContent = 'Enter a chapter number'; return; }
        btn.disabled = true; status.textContent = which?.value ? 'Saving…' : 'Pinning… (fetching cover)';
        try {
          if (which?.value) {
            const r = await send('setProgress', { id: which.value, chap, manual: true, url: cur.url });
            status.textContent = said = r.ok ? 'Saved' : 'Unchanged';
            refresh();
            return;
          }
          const r = await send('pin', { tabId, name: name.value, folder: Number(folder.value), chap: chapter.value === from ? undefined : chap, url: cur.url }); // (a page's script may have moved it on since)
          status.textContent = said = r.already ? 'Already pinned.' : r.cover ? 'Pinned.' : 'Pinned (no cover found).';
          refresh();
        } catch (err) { status.textContent = err.message; btn.disabled = false; }
      } } }, which ?? '', name, h('div', { class: 'row tight' }, h('label', { class: 'small', text: 'Chapter', attrs: { for: 'chapterRead' } }), chapter, folder), h('div', { class: 'row tight' }, btn, status)),
    );
  }
}

async function renderUnread(lib, cfg) {
  const ul = clear($('unread'));
  const min = cfg.unreadMin, waiting = lib.entries.filter((e) => e.folder === cfg.releaseFolder && isUnread(e));
  const list = waiting.filter((e) => isUnread(e, min))
    .sort((a, b) => (b.latest.ts || 0) - (a.latest.ts || 0));
  // only the release-check folder is checked for new chapters, so that is what this counts
  $('unreadCount').textContent = `in ${folderName(lib.labels, cfg.releaseFolder)}${list.length ? ` (${list.length})` : ''}`;
  const fewer = waiting.length - list.length;
  if (!list.length && !fewer) ul.append(h('li', { class: 'muted small', text: cfg.releaseChecks ? 'Nothing new. Release checks run every 6 h.' : 'Nothing new. Release checks are off (Library → ☰ → Sync settings).' }));
  // the rows first, their covers as they come (200 per message, top first): at 2,000 unread, waiting for all took seconds
  const thumbs = new Map(); // cover key -> the empty thumbnails waiting for it
  for (const e of list) {
    const u = lib.urls[e.id] || {};
    const target = safeHttpUrl(u.next) || safeHttpUrl(u.series);
    const behind = e.latest.chap - e.progress.chap;
    const thumb = cover(e, {});
    if (e.img) thumbs.set(e.img, [...(thumbs.get(e.img) || []), thumb]);
    ul.append(h('li', {},
      h('a', { class: 'row item', href: target || undefined, on: { click: (ev) => { ev.preventDefault(); if (target) api.tabs.create({ url: target }); } } },
        thumb,
        h('span', { class: 'grow' },
          h('span', { class: 'title small', text: e.name }),
          h('span', { class: 'muted small block read', text: `${fmtChap(e.progress?.chap)} → ${fmtChap(e.latest.chap)}` })),
        behind > 0 && Number.isFinite(behind) ? h('span', { class: 'badge new', text: `+${fmtChap(behind)}` }) : null,
      )));
  }
  // Settings → New chapters: what is left out is said, or a set number looks like nothing came
  if (fewer) ul.append(h('li', { class: 'muted small', text: `${fewer} ${list.length ? 'more ' : ''}series ${fewer === 1 ? 'has' : 'have'} new chapters, but fewer than ${min} (Library → ☰ → Settings).` }));
  // "nothing new" is not the same as "could not look"
  const failed = cfg.releaseChecks ? lib.entries.filter((e) => lib.relerr[e.id]).length : 0;
  if (failed) ul.append(h('li', { class: 'muted small', text: `${failed} series could not be checked for new chapters (Library → ☰ → Sites).` }));
  const keys = [...thumbs.keys()];
  for (let i = 0; i < keys.length; i += 200) {
    const part = keys.slice(i, i + 200);
    const covers = await getCovers(part);
    for (const k of part) if (covers[k]) for (const t of thumbs.get(k)) t.replaceWith(cover({ img: k }, covers));
  }
}

async function refresh() {
  const [st, lib] = await Promise.all([renderSync(), send('library')]);
  await Promise.all([renderCurrent(lib, st.cfg).then(() => { typed = false; }) /* (not once every cover is there: you may be typing by then) */, renderUnread(lib, st.cfg), renderNotices()]);
}

$('openApp').addEventListener('click', () => { api.tabs.create({ url: api.runtime.getURL('src/app/app.html') }); window.close(); });
$('syncNow').addEventListener('click', async () => {
  $('sync').textContent = 'Syncing…';
  const r = await send('syncNow').catch((e) => ({ ok: false, error: e.message }));
  if (r && r.skipped) { try { localStorage.setItem('shiori.tab', 'settings'); } catch { /* ignore */ } $('openApp').click(); } // the library opens on Sync settings
  else await renderSync();
});
for (const t of ['input', 'submit']) $('current').addEventListener(t, () => { typed = true; });
/** The library changed: a chapter read on the open page is shown, or Set would put the old one back. */
async function pageChanged() {
  if (!typed && pageKey(await send('currentTab', { tabId })) !== drawn && !typed) await refresh();
}
api.runtime.onMessage.addListener((m) => {
  if (m && (m.type === 'sync' || m.type === 'changed')) renderSync().catch(() => {});
  if (m && m.type === 'changed' && tabId !== null) pageChanged().catch(() => {});
  if (m && m.type === 'noticesChanged') renderNotices();
});

(async () => {
  // ?tab=<id> lets the popup be opened as a page for a given tab (used by the e2e test)
  const forced = Number(new URLSearchParams(location.search).get('tab'));
  if (forced) tabId = forced;
  else {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    tabId = tab ? tab.id : null;
  }
  await refresh();
})().catch((e) => { clear($('current')).append(h('p', { class: 'muted', text: 'Error: ' + e.message })); });
