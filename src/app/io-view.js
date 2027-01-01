// Import / Export tab.
import { h, clear, send } from '../ui/dom.js';
import { load } from './app.js';
import { $, confirmBox, state } from './shared.js';

// ---------------------------------------------------------------------------------------
// import / export

let fileText = null, runs = 0;
const PART = 8 * 1024 * 1024; // characters per message: one message holds at most 64 MiB
// the file goes to the background in parts first (a big MangaPin export is more than one message holds)
async function importFile(opts) {
  const text = fileText, id = crypto.randomUUID(), n = Math.max(1, Math.ceil(text.length / PART)); // (its own copy: another file may be picked meanwhile)
  for (let i = 0; i < n; i++) await send('importPart', { id, i, part: text.slice(i * PART, (i + 1) * PART) });
  return send('importFile', { ...opts, upload: id, parts: n });
}
async function dryRun() {
  const box = clear($('summary'));
  const run = ++runs; // only the latest dry run may show (a Replace one syncs first and comes back late)
  if (fileText === null) return; // (an empty file is refused, in words)
  const mode = document.querySelector('input[name=mode]:checked').value;
  const source = document.querySelector('input[name=source]:checked').value;
  box.append(h('p', { class: 'muted', text: 'Analysing…' }));
  let r;
  try { r = await importFile({ mode, source, apply: false }); }
  catch (e) { if (run === runs) clear(box).append(h('p', { class: 'err-text', text: 'Cannot import: ' + e.message })); return; }
  if (run !== runs) return;
  const s = r.summary;
  const names = (list) => h('ul', {}, list.slice(0, 200).map((x) => h('li', { text: `${x.name} (${x.siteId})${x.at ? `: ${x.at}` : ''}` })));
  const n = s.added.length + s.updated.length + s.removed.length + s.restored.length;
  clear(box).append(h('div', { class: 'summary' },
    h('h2', { text: `Dry run — ${mode === 'replace' ? 'replace' : 'merge'}` }),
    h('p', { class: 'muted small', text: mode === 'replace'
      ? 'Series not in the file are deleted on all devices; series in the file are kept and merged like sync (newer reading and edits are never rolled back). One you moved to another site since the file was made goes back to the old site.'
      : s.kind === 'csv' ? 'A series from the file that you don\'t have is added; one you have only moves on to a further chapter (its name, folder, tags and dates stay yours).'
        : 'Series from the file are merged in like sync (newer reading and edits win).' }),
    s.syncWarning ? h('p', { class: 'err-text small', text: s.syncWarning }) : null,
    // MangaPin makes new ids on every export: a series deleted here is not recognised as deleted
    mode === 'merge' && s.kind !== 'shiori' && s.kind !== 'snapshot' && s.added.length ? h('p', { class: 'small', text: s.kind === 'csv' ? 'A CSV has no ids, so a series you deleted in Shiori shows under New and would come back: check that list.' : 'MangaPin gives every series a new id in each export, so a series you deleted in Shiori shows under New and would come back: check that list.' }) : null,
    h('dl', {},
      h('dt', { text: 'In file' }), h('dd', { text: s.kind === 'csv' ? `${s.fileEntries} series` : `${s.fileEntries} entries, ${s.fileCovers} covers` }),
      s.dropped ? [h('dt', { text: 'Left out' }), h('dd', { class: 'err-text', text: s.kind === 'csv' ? `${s.dropped} ${s.dropped === 1 ? 'row' : 'rows'} with no series Shiori can add (see Warnings)` : `${s.dropped} entries Shiori can't read (see Warnings)` })] : null,
      h('dt', { text: 'New' }), h('dd', { text: String(s.added.length) }),
      h('dt', { text: 'Updated' }), h('dd', { text: String(s.updated.length) }),
      h('dt', { text: 'Unchanged' }), h('dd', { text: String(s.unchanged) }),
      mode === 'replace' || s.removed.length ? [h('dt', { text: 'Removed from library' }), h('dd', { class: s.removed.length ? 'err-text' : '', text: String(s.removed.length) })] : null,
      s.skippedDeleted.length ? [h('dt', { text: 'Deleted here — not re-added' }), h('dd', { text: `${s.skippedDeleted.length} (use Replace to bring them back)` })] : null,
      s.restored.length ? [h('dt', { text: 'Restored (were deleted)' }), h('dd', { text: String(s.restored.length) })] : null,
      s.folders?.length ? [h('dt', { text: 'Folder names' }), h('dd', { text: s.folders.map(([k, name]) => `${k}: ${name}`).join(', ') })] : null,
      s.daysChanged ? [h('dt', { text: 'Reading log' }), h('dd', { text: 'chapters per day are added from the file' })] : null,
      s.trash ? [h('dt', { text: 'Trash' }), h('dd', { text: `${Math.abs(s.trash)} ${s.trash > 0 ? 'more' : 'fewer'}` })] : null,
      h('dt', { text: 'New covers' }), h('dd', { text: String(s.newCovers) }),
      h('dt', { text: 'Covers missing everywhere' }), h('dd', { text: `${s.missingCovers.length} (kept as references)` }),
      s.unverifiedCovers.length ? [h('dt', { text: 'Covers not matching their key' }), h('dd', { class: 'err-text', text: `${s.unverifiedCovers.length} (kept for export, not synced)` })] : null,
      h('dt', { text: 'File' }), h('dd', { text: s.kind === 'shiori' ? 'Shiori backup' : s.kind === 'snapshot' ? 'Server snapshot (covers come from your server)' : s.kind === 'csv' ? 'CSV' : 'MangaPin export' }),
      s.problemCount ? [h('dt', { text: 'Warnings' }), h('dd', { text: String(s.problemCount) })] : null,
    ),
    s.added.length ? h('details', {}, h('summary', { text: 'New entries' }), names(s.added)) : null,
    s.updated.length ? h('details', {}, h('summary', { text: 'Updated entries' }), names(s.updated)) : null,
    s.restored.length ? h('details', {}, h('summary', { text: 'Restored entries' }), names(s.restored)) : null,
    s.removed.length ? h('details', { attrs: { open: true } }, h('summary', { text: 'Entries that will be deleted' }), names(s.removed)) : null,
    s.problems.length ? h('details', {}, h('summary', { text: 'Warnings' }), h('ul', {}, s.problems.map((p) => h('li', { text: p })))) : null,
    h('div', { class: 'row tight' },
      h('button', { type: 'button', text: mode === 'replace' ? `Replace library (${s.fileEntries} entries)` : n ? `Merge ${n} ${n === 1 ? 'change' : 'changes'}` : 'Merge', on: { click: async (ev) => {
        if (s.removed.length && !(await confirmBox(mode === 'replace' ? 'Replace your library?' : 'Import this file?',
          mode === 'replace' ? `${s.removed.length} series that are not in the file will be deleted on all synced devices.` : `${s.removed.length} series deleted on the device this backup came from will be deleted here and on all synced devices.`,
          mode === 'replace' ? 'Replace library' : 'Import'))) return;
        ev.target.disabled = true;
        try {
          await importFile({ mode, source, apply: true, planId: s.planId });
          const done = h('p', { class: 'ok-text', attrs: { tabindex: -1 }, text: `Imported. Library now has ${(await send('state')).count} entries.` });
          clear(box).append(done); done.focus();
          fileText = null; $('file').value = ''; clearCloud(); // switching Merge/Replace must not re-offer the same file
          state.covers = {};
          await load();
        } catch (e) {
          if (/^PLAN_CHANGED/.test(e.message)) { await dryRun(); box.prepend(h('p', { class: 'err-text', text: 'Nothing is imported yet: your library changed meanwhile. This is the new dry run: check it, then press the button again.' })); return; }
          box.append(h('p', { class: 'err-text', text: e.message })); ev.target.disabled = false;
        }
      } } }),
    ),
  ));
}
// a copy from your own server goes the way of a file: dry run first
const clearCloud = () => { $('cloudList').value = ''; $('cloudMsg').textContent = ''; };
$('cloudOpen').addEventListener('click', async () => {
  if ($('cloudOpen').getAttribute('aria-disabled')) return; // busy (not disabled: that would drop the keyboard focus)
  clearCloud(); $('file').value = ''; fileText = null; dryRun(); // a new list: what was picked before is not
  $('cloudOpen').setAttribute('aria-disabled', 'true'); $('cloudMsg').textContent = 'Looking…';
  try {
    const list = await send('cloudBackups'), day = { dateStyle: 'medium' };
    const label = (b) => (b.at ? `${new Date(b.at).toLocaleString([], { ...day, timeStyle: 'short' })}, before an import` : new Date(`${b.day}T12:00`).toLocaleDateString([], day));
    clear($('cloudList')).append(h('option', { value: '', text: 'Choose one…' }), ...list.map((b) => h('option', { value: b.name, text: `${label(b)} (${Math.ceil((b.size || 0) / 1024)} KB)`, dataset: { size: String(b.size || 0) } })));
    $('cloudPick').hidden = $('cloudNote').hidden = !list.length;
    $('cloudMsg').textContent = list.length ? '' : 'None yet: the first is made when a sync changes your library there.';
  } catch (e) { $('cloudMsg').textContent = e.message; } finally { $('cloudOpen').removeAttribute('aria-disabled'); }
});
$('cloudList').addEventListener('change', async () => {
  const { value: name, selectedOptions: [o] } = $('cloudList');
  $('file').value = ''; fileText = null; dryRun(); // (empties the summary)
  if (!name) return;
  $('cloudMsg').textContent = 'Downloading…';
  let text = null, err = null;
  try { text = await send('cloudBackup', { name, size: o.dataset.size }); } catch (e) { err = e; }
  if ($('cloudList').value !== name) return; // another one, or a file, was picked meanwhile
  $('cloudMsg').textContent = err ? err.message : '';
  if (err) { $('cloudList').value = ''; return; } // (the same one can be picked again)
  document.querySelector('input[name=source][value=shiori]').checked = true; sourceChanged();
  fileText = text;
  dryRun();
});
// the browser says nothing when the same file is picked again (a CSV fixed after its dry run): forget it first
$('file').addEventListener('click', () => { clearCloud(); $('file').value = ''; fileText = null; dryRun(); });
$('file').addEventListener('change', async () => {
  clearCloud(); // a file dropped on the box comes without a click
  const file = $('file').files[0];
  let text = null, err = null;
  try { text = file ? await file.text() : null; } catch (e) { err = e; } // moved, deleted or changed since it was picked
  if (file !== $('file').files[0]) return; // another one was picked while this one was read
  fileText = text;
  dryRun();
  if (err) $('summary').append(h('p', { class: 'err-text', text: `Cannot read the file: ${err.message}` }));
});
// a CSV only merges: Replace is off while it is chosen
function sourceChanged() {
  const csv = document.querySelector('input[name=source]:checked').value === 'csv';
  const replace = document.querySelector('input[name=mode][value=replace]');
  if (csv && replace.checked) document.querySelector('input[name=mode][value=merge]').checked = true;
  replace.disabled = csv;
  $('csvNote').hidden = !csv;
}
for (const r of document.querySelectorAll('input[name=source]')) r.addEventListener('change', sourceChanged);
sourceChanged();
for (const r of document.querySelectorAll('input[name=mode], input[name=source]')) r.addEventListener('change', dryRun);

$('exportCsv').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const { name, text } = await send('exportCsv');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = h('a', { attrs: { download: name } });
    a.href = url;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    $('exportCsvMsg').textContent = name;
  } catch (e) { $('exportCsvMsg').textContent = e.message; } finally { btn.disabled = false; }
});

$('export').addEventListener('click', async (ev) => {
  $('exportMsg').textContent = 'Building…';
  ev.currentTarget.disabled = true;
  try {
    const { id, name, size } = await send('exportFile');
    const parts = [];
    for (let from = 0; from < size; from += PART) parts.push(await send('exportPart', { id, from, to: Math.min(size, from + PART) }));
    if (parts.reduce((n, p) => n + p.length, 0) !== size) throw new Error('Export was interrupted: try again.');
    const url = URL.createObjectURL(new Blob([parts.join('')], { type: 'application/json' })); // (each part alone: an emoji split between two parts was saved as two �)
    const a = h('a', { attrs: { download: name } });
    a.href = url;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    $('exportMsg').textContent = `${name} (${(size / 1024 / 1024).toFixed(2)} MB)`;
  } catch (e) { $('exportMsg').textContent = e.message; } finally { $('export').disabled = false; }
});
