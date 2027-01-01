// The series window: details, editing, covers, moving to another site.
import { h, clear, send, fmtChap, ago, coverUrl, safeHttpUrl } from '../ui/dom.js';
import { formPatch } from '../lib/library.js';
import { COMPLETED, normalizeTags, tagKey } from '../lib/labels.js';
import { bytesToB64 } from '../lib/base64.js';
import { load } from './app.js';
import { $, closeOutside, confirmBox, fillTagPicker, knownKeys, labelFor, pickedTags, state, unreadBy } from './shared.js';

// ---------------------------------------------------------------------------------------
// editor

function numOrEmpty(v) { return v === undefined || v === null ? '' : String(v); }
const toDateInput = (ts) => {
  const d = new Date(ts && typeof ts === 'number' ? ts - new Date(ts).getTimezoneOffset() * 60000 : NaN);
  return isNaN(d) ? '' : d.toISOString().slice(0, 10); // none, or an imported one that is no time (text, out of range)
};
const fromDateInput = (s) => (s ? new Date(s + 'T12:00:00').getTime() : undefined);

// close the series window, but ask first when edits would be lost (set per window in openEditor)
async function closeEditor() {
  const d = $('edit');
  if (d.isDirty && d.isDirty() && !(await confirmBox('Discard your changes?', 'Your edits to this series are not saved.', 'Discard'))) return;
  d.close();
}
// click on the backdrop (outside the window) closes the series dialog and the confirmation
closeOutside($('edit'), closeEditor);
// closing or reloading the page with unsaved edits: the browser asks
addEventListener('beforeunload', (ev) => { const d = $('edit'); if (d.open && d.isDirty?.()) ev.preventDefault(); });
// back to its tile, also when the library was drawn again meanwhile (the browser only knows the old tile)
$('edit').addEventListener('close', (ev) => {
  const at = document.activeElement;
  if (at === document.body || ev.currentTarget.contains(at)) document.querySelector(`#grid .tile[data-id="${CSS.escape(ev.currentTarget.seriesId)}"]`)?.focus({ preventScroll: true });
});
$('edit').addEventListener('input', (ev) => { ev.currentTarget.escArmed = false; }); // typed on after the warning: asked again
// Escape with unsaved edits: the first press warns, the second discards. (No nested dialog: an
// Escape is not a user activation, and Chrome then ties a dialog opened from it to this one.)
$('edit').addEventListener('cancel', (ev) => {
  const d = ev.currentTarget;
  if (ev.target === d && d.isDirty && d.isDirty() && !d.escArmed) { ev.preventDefault(); d.escArmed = true; d.warn('Unsaved changes: press Escape again to discard them, or Save.'); }
});

const shown = (id) => JSON.stringify([state.lib.entries.find((x) => x.id === id), state.lib.urls[id], state.lib.relerr?.[id], state.lib.labels]);
/** The library changed (a chapter read in another tab, a release check, a sync): the open window shows it, unless you are editing. */
export function refreshEditor() {
  const d = $('edit'), id = d.seriesId;
  if (!d.open || d.classList.contains('editing') || d.shows === shown(id) || !state.lib.entries.some((e) => e.id === id)) return;
  const controls = () => [...d.querySelectorAll('.ed-head a, .ed-foot button')], was = document.activeElement, at = controls().indexOf(was);
  openEditor(id, d.msg);
  if (at >= 0) (controls().find((x) => x.textContent === was.textContent) ?? controls()[at])?.focus();
}

export function openEditor(id, msg = h('span', { class: 'small', attrs: { role: 'status' } })) {
  const e = state.lib.entries.find((x) => x.id === id);
  if (!e) return;
  const dlg = clear($('edit'));
  const urls = state.lib.urls[id] || {};
  const f = {
    name: h('input', { type: 'text', value: e.name || '' }),
    folder: h('select', {}, knownKeys('folder').map((v) => h('option', { value: v, text: labelFor('folder', v), selected: v === e.folder }))),
    type: h('select', {}, h('option', { value: '', text: '(none)' }), knownKeys('type').map((v) => h('option', { value: v, text: labelFor('type', v), selected: v === e.type }))),
    tags: h('details', { class: 'tagpick' }, h('summary'), h('div', { class: 'opts', role: 'group', attrs: { 'aria-label': 'Tags' } })),
    newTag: h('input', { type: 'text', placeholder: 'e.g. Tower Climbing', attrs: { maxlength: 40 } }),
    score: h('input', { type: 'number', step: 'any', value: numOrEmpty(e.score) }),
    startTs: h('input', { type: 'date', value: toDateInput(e.startTs), attrs: { min: '1900-01-01', max: '9999-12-31' } }),
    endTs: h('input', { type: 'date', value: toDateInput(e.endTs), attrs: { min: '1900-01-01', max: '9999-12-31' } }),
    progress: h('input', { type: 'number', step: 'any', min: 0, value: numOrEmpty(e.progress?.chap) }),
    latest: h('input', { type: 'number', step: 'any', min: 0, value: numOrEmpty(e.latest?.chap), attrs: { title: 'Correct it when the site listed a wrong one. New chapters still raise it.' } }),
    coverFile: h('input', { type: 'file', accept: 'image/*', attrs: { hidden: true, 'aria-label': 'Cover image file' } }),
    moveUrl: h('input', { type: 'url', class: 'grow', placeholder: 'https://new-site/series/…', attrs: { 'aria-label': 'Address of the series on the new site' } }),
  };
  // its own spelling of a tag another series spells otherwise ("action", "Action"): shown ticked, and kept
  const own = new Map((Array.isArray(e.tags) ? e.tags : []).map((t) => [tagKey(t), t]));
  fillTagPicker(f.tags, knownKeys('tag', true).map((t) => own.get(tagKey(t)) ?? t), new Set(own.values()), '(no tags)');
  // values as shown; Save sends only what differs from this snapshot (see formPatch)
  const readForm = () => ({
    name: f.name.value.trim(), folder: Number(f.folder.value),
    type: f.type.value === '' ? undefined : Number(f.type.value),
    tags: pickedTags(f.tags).concat(f.newTag.value.trim() ? [f.newTag.value.trim()] : []),
    score: f.score.value === '' ? undefined : Number(f.score.value),
    startTs: f.startTs.value === toDateInput(e.startTs) ? e.startTs : fromDateInput(f.startTs.value),
    endTs: f.endTs.value === toDateInput(e.endTs) ? e.endTs : fromDateInput(f.endTs.value),
  });
  const init = { ...readForm(), progress: f.progress.value, latest: f.latest.value };
  const seriesLink = safeHttpUrl(urls.series || e.url); // urls.series: on the domain the site is used on now
  // the form's edits, sent as Save does (also before a Move, so they are not lost)
  const saveForm = async () => {
    const typed = readForm(), cur = { ...typed }, progress = f.progress.value, latest = f.latest.value;
    if (f.newTag.value.trim() && !normalizeTags([f.newTag.value]).length) throw new Error('That is not a tag name: it needs a letter.');
    if (cur.name === '') cur.name = init.name; // an empty name is not a rename
    // checked before anything is sent: a bad number must not leave the other edits half saved
    const pc = progress.trim() === '' ? null : Number(progress);
    if (pc !== null && (!Number.isFinite(pc) || pc < 0)) throw new Error('Progress must be a chapter number');
    if (pc === null && init.progress !== '') throw new Error('Enter a chapter number (0 to start over)');
    const lc = latest.trim() === '' ? null : Number(latest);
    if (lc === null ? init.latest !== '' : !Number.isFinite(lc) || lc < 0) throw new Error('Latest chapter must be a chapter number');
    // finished before and moved to Completed again: keep that date or use today (the reading box asks the same)
    if (cur.folder === COMPLETED && init.folder !== COMPLETED && e.endTs && cur.endTs === e.endTs) {
      const was = new Date(e.endTs).toLocaleDateString();
      const today = await confirmBox('Finished before', `You finished this series on ${was}. Keep that date, or use today?`, 'Use today', `Keep ${was}`);
      if (today === null) throw new Error('Not saved: choose which Finished date to keep.');
      if (today) cur.endTs = Date.now();
    }
    const patch = formPatch(e, init, cur);
    // what is saved is what the next Save compares with: a Move that fails after it leaves the window open
    if (Object.keys(patch).length) await send('edit', { id, patch });
    Object.assign(init, typed);
    if (pc !== null && progress !== init.progress) await send('setProgress', { id, chap: pc, manual: true });
    init.progress = progress;
    if (lc !== null && latest !== init.latest) await send('setLatest', { id, chap: lc });
    init.latest = latest;
  };
  let moving = false; // (a flag: a disabled button would drop the keyboard focus)
  const moveBtn = h('button', { type: 'button', text: 'Move', on: { click: async () => {
    if (moving || !moveBtn.form.reportValidity()) return; // Move saves the form too: a half-typed score or date would be erased
    moving = true;
    msg.textContent = 'Moving… (the new site can take a while to answer)'; msg.className = 'small';
    try {
      await saveForm();
      const r = await send('move', { id, url: f.moveUrl.value });
      // typed on meanwhile: saved to the series as moved
      if (msg.isConnected) { f.moveUrl.value = ''; dlg.seriesId = id = r.id; if (dlg.isDirty()) await saveForm(); }
      // closed meanwhile, or another series' window: left alone. This series opened again: shown as moved, unless you typed in it
      const here = dlg.open && (msg.isConnected || (dlg.seriesId === id && !dlg.isDirty()));
      if (here) dlg.close();
      await load();
      if (here) openEditor(r.id);
    } catch (err) { msg.textContent = err.message; msg.className = 'small err-text'; } finally { moving = false; }
  } } });
  f.moveUrl.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); moveBtn.click(); } }); // not the form's Save
  const movePanel = h('div', { class: 'move-panel', attrs: { hidden: true } },
    h('p', { class: 'small', text: 'Paste this series’ address on the new site (its series or a chapter page). Progress, folder, tags, score, dates and cover stay; the old site’s chapter list is dropped and the new one is checked.' }),
    h('div', { class: 'row tight' }, f.moveUrl, moveBtn,
      h('button', { type: 'button', class: 'ghost', text: 'Cancel', on: { click: () => { f.moveUrl.value = ''; movePanel.hidden = true; dlg.querySelector('.move-open').focus(); } } })));
  // no next chapter known (caught up, say): the last one you read. Neither: only Open series
  const nextLink = safeHttpUrl(urls.next), readLink = nextLink || safeHttpUrl(urls.last);
  dlg.append(h('form', { class: 'editor', attrs: { method: 'dialog' }, on: { submit: async (ev) => {
    ev.preventDefault();
    msg.textContent = 'Saving…'; msg.className = 'small';
    try {
      if (f.moveUrl.value.trim()) throw new Error('Not saved yet: press Move to move the series to that address (your edits are saved too), or Cancel next to it.');
      await saveForm();
      if (msg.isConnected) dlg.close(); // (closed meanwhile, another one opened: that stays)
      await load();
    } catch (err) { msg.textContent = err.message; msg.className = 'small err-text'; }
  } } },
    // details view (default) — "Edit details" switches the same dialog into the form
    h('div', { class: 'ed-head' },
      h('span', { class: 'ed-cover' },
        e.img && coverUrl(e.img, state.covers[e.img]) ? h('img', { class: 'cover', src: coverUrl(e.img, state.covers[e.img]), attrs: { alt: '' } }) : h('span', { class: 'cover tone' }),
        unreadBy(e) > 0 ? h('span', { class: 'badge new', text: `+${fmtChap(unreadBy(e))}` }) : null),
      h('div', { class: 'ed-info' },
        h('h2', { class: 'ed-title', id: 'edTitle', text: e.name, attrs: { title: e.name } }),
        h('div', { class: 'line' },
          h('span', { class: 'chip site', text: e.siteId }),
          h('span', { class: 'chip', text: labelFor('folder', e.folder) }),
          e.type !== undefined ? h('span', { class: 'chip', text: labelFor('type', e.type) }) : null),
        h('div', { class: 'ed-progress' },
          typeof e.progress?.chap === 'number'
            ? h('span', { class: 'stat' }, h('span', { class: 'num big', text: fmtChap(e.progress.chap) }), typeof e.latest?.chap === 'number' ? h('span', { class: 'of', text: `of ${fmtChap(e.latest.chap)}` }) : null)
            : h('span', { class: 'stat' }, h('span', { class: 'num big quiet', text: 'Not started' })),
          typeof e.progress?.chap === 'number' && typeof e.latest?.chap === 'number' ? h('progress', { attrs: { max: e.latest.chap, value: Math.min(e.progress.chap, e.latest.chap), 'aria-hidden': 'true' } }) : null,
          h('span', { class: 'muted small', text: typeof e.latest?.chap === 'number'
            ? `Latest chapter ${fmtChap(e.latest.chap)}${e.latest.ts ? `, found ${ago(e.latest.ts)}` : ''}`
            : 'No chapters found yet. Check releases looks them up.' }),
          state.lib.relerr?.[e.id] ? h('span', { class: 'small err-text', text: `Last check failed ${ago(state.lib.relerr[e.id].at)}: ${state.lib.relerr[e.id].error}` }) : null),
        h('div', { class: 'row tight ed-links' },
          readLink ? h('a', { class: 'btn', href: readLink, text: nextLink ? `Continue: ch ${fmtChap(e.next?.chap)}` : `Back to ch ${fmtChap(e.progress?.chap)}`, target: '_blank', rel: 'noopener noreferrer' }) : null,
          seriesLink ? h('a', { class: readLink ? 'btn ghost' : 'btn', href: seriesLink, text: 'Open series', target: '_blank', rel: 'noopener noreferrer' }) : null),
      )),
    h('div', { class: 'ed-view' },
      Array.isArray(e.tags) && e.tags.length ? h('div', { class: 'tags' }, e.tags.map((t) => h('span', { class: 'chip', text: labelFor('tag', t) }))) : h('p', { class: 'muted small', text: 'No tags yet.' }),
      h('dl', { class: 'facts' },
        h('dt', { text: 'Score' }), h('dd', { text: e.score ?? '–' }),
        h('dt', { text: 'Started' }), h('dd', { text: e.startTs ? new Date(e.startTs).toLocaleDateString() : '–' }),
        h('dt', { text: 'Finished' }), h('dd', { text: e.endTs ? new Date(e.endTs).toLocaleDateString() : '–' }),
        h('dt', { text: 'Source' }), h('dd', { class: 'muted', text: `${e.siteId} / ${e.slug}` }))),
    h('div', { class: 'ed-body' },
      // the site, and moving the series to another one (the old site died or changed its address)
      h('div', { class: 'site-bar' },
        h('span', { class: 'lbl', text: 'Site' }), h('span', { class: 'chip site', text: e.siteId }),
        h('button', { type: 'button', class: 'move-open', text: 'Move to another site…', on: { click: () => { movePanel.hidden = false; f.moveUrl.focus(); } } })),
      movePanel,
      h('fieldset', { class: 'form-grid' }, h('legend', { text: 'Reading' }),
        h('label', {}, 'Progress (chapter)', f.progress),
        h('label', {}, 'Latest chapter', f.latest),
        h('label', {}, 'Score', f.score),
        h('label', {}, 'Started', f.startTs),
        h('label', {}, 'Finished', f.endTs)),
      h('fieldset', { class: 'form-grid' }, h('legend', { text: 'Shelf' }),
        h('label', {}, 'Folder', f.folder),
        h('label', {}, 'Type', f.type),
        h('div', { class: 'full' }, h('div', { class: 'lbl', text: 'Tags' }), f.tags),
        h('label', {}, 'Add a tag', f.newTag)),
      h('fieldset', { class: 'form-grid' }, h('legend', { text: 'Series' }),
        h('label', { class: 'full' }, 'Name', f.name),
        h('div', { class: 'full' }, h('div', { class: 'lbl', text: 'Cover' }),
          h('div', { class: 'row tight' },
            h('button', { type: 'button', class: 'ghost', text: 'Find cover', attrs: { title: 'Look the cover up on the site' }, on: { click: () => coverAction(() => send('findCover', { id })) } }),
            h('button', { type: 'button', class: 'ghost', text: 'Upload image…', on: { click: () => { f.coverFile.value = ''; f.coverFile.click(); } } }),
            f.coverFile))),
      ),
    h('div', { class: 'ed-foot' },
      h('div', { class: 'row tight' },
        h('button', { type: 'button', class: 'danger quiet edit-only', text: 'Delete', on: { click: async () => {
        if (!(await confirmBox(`Delete “${e.name}”?`, 'It waits 30 days in the trash (☰ → Trash), on all your synced computers.', 'Delete'))) return;
        try { await send('remove', { id }); } catch (err) { msg.textContent = err.message; msg.className = 'small err-text'; return; }
        if (!msg.isConnected && dlg.open && dlg.seriesId !== id) { await load(); return; } // another one opened meanwhile
        dlg.close();
        await load();
        $($('tab-library').hidden ? 'duplicates' : 'q').focus(); // (the two places it opens from)
      } } }),
        h('button', { type: 'button', class: 'ghost view-only', text: 'Check releases', on: { click: async () => {
        msg.textContent = 'Checking…';
        try {
          const r = await send('checkReleases', { ids: [id], force: true });
          msg.textContent = r.errors.length ? 'Failed: ' + r.errors[0].error : r.changed ? 'Updated.' : r.checked ? 'No new chapters.' : 'Shiori can\'t check this site for new chapters.';
          await load();
        } catch (err) { msg.textContent = err.message; }
      } } }),
        msg),
      h('div', { class: 'row tight' },
        h('button', { type: 'button', class: 'ghost', text: 'Close', on: { click: closeEditor } }),
        h('button', { type: 'button', class: 'edit-toggle view-only', text: 'Edit details', on: { click: () => { dlg.classList.add('editing'); f.progress.focus(); } } }),
        h('button', { type: 'submit', class: 'edit-only', text: 'Save' }))),
  ));
  // a new cover: from the site or from a file; shown right here, so unsaved edits stay as they are
  const coverAction = async (run) => {
    msg.textContent = 'Getting the cover…'; msg.className = 'small';
    try {
      const { key } = await run();
      if (!state.covers[key]) Object.assign(state.covers, await send('covers', { keys: [key] }));
      msg.closest('form').querySelector('.ed-cover .cover').replaceWith(h('img', { class: 'cover', src: coverUrl(key, state.covers[key]), attrs: { alt: '' } }));
      msg.textContent = 'Cover changed.'; msg.className = 'small ok-text';
      load(); // the library behind the window
    } catch (err) { msg.textContent = err.message; msg.className = 'small err-text'; }
  };
  f.coverFile.addEventListener('change', () => {
    const file = f.coverFile.files[0];
    if (file) coverAction(async () => send('uploadCover', { id, b64: bytesToB64(new Uint8Array(await file.arrayBuffer())) }));
  });
  dlg.seriesId = id; dlg.shows = shown(id); dlg.msg = msg;
  dlg.escArmed = false;
  dlg.warn = (t) => { msg.textContent = t; msg.className = 'small err-text'; };
  dlg.isDirty = () => dlg.classList.contains('editing')
    && (JSON.stringify({ ...readForm(), progress: f.progress.value, latest: f.latest.value }) !== JSON.stringify(init) || !!f.newTag.value.trim() || !!f.moveUrl.value.trim());
  dlg.classList.remove('editing'); // always open on the details view
  if (!dlg.open) dlg.showModal();
}
