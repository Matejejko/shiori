// Library tab: filters and the grid of series.
import { h, clear, send, fmtChap, coverUrl } from '../ui/dom.js';
import { tagKey } from '../lib/labels.js';
import { load } from './app.js';
import { openEditor } from './editor.js';
import { $, distinct, fillTagPicker, knownKeys, labelFor, pickedTags, state, unreadBy } from './shared.js';

function fillSelect(sel, all, items) {
  const cur = sel.value;
  clear(sel).append(h('option', { value: '', text: all }), ...items.map(([v, t]) => h('option', { value: v, text: t })));
  sel.value = items.some(([v]) => String(v) === cur) ? cur : '';
}
export function renderFilters() {
  fillSelect($('fType'), 'Any type', knownKeys('type').map((f) => [f, labelFor('type', f)]));
  // only worth showing when the library mixes comics with novels/anime (no type = comic)
  $('fType').hidden = new Set(state.lib.entries.map((e) => e.type ?? 1)).size < 2;
  fillTagPicker($('fTag'), knownKeys('tag'), new Set(pickedTags($('fTag'))), 'Any tag');
  fillSelect($('fSite'), 'All sites', distinct(state.lib.entries.map((e) => e.siteId)).map((s) => [s, s]));
}

export function renderGrid() {
  const q = $('q').value.trim().toLowerCase();
  const f = { folder: state.folder, type: $('fType').value, tags: pickedTags($('fTag')), site: $('fSite').value, unread: $('fUnread').checked };
  let list = state.lib.entries.filter((e) => {
    if (q && !(`${e.name} ${e.siteId} ${e.slug}`.toLowerCase().includes(q))) return false;
    if (f.folder && String(e.folder) !== f.folder) return false;
    if (f.type && String(e.type ?? 1) !== f.type) return false;
    if (f.tags.length && !f.tags.every((t) => Array.isArray(e.tags) && e.tags.some((x) => tagKey(x) === tagKey(t)))) return false; // all ticked tags, any spelling
    if (f.site && e.siteId !== f.site) return false;
    if (f.unread && !(unreadBy(e) > 0)) return false;
    return true;
  });
  const sort = $('sort').value;
  const by = {
    updated: (a, b) => (b.ts || 0) - (a.ts || 0),
    name: (a, b) => String(a.name).localeCompare(String(b.name)),
    unread: (a, b) => unreadBy(b) - unreadBy(a),
    created: (a, b) => (b.createTs || 0) - (a.createTs || 0),
    release: (a, b) => (b.latest?.ts || 0) - (a.latest?.ts || 0),
  }[sort];
  list = [...list].sort(by);
  $('count').textContent = `${list.length} / ${state.lib.entries.length}`;
  // re-rendering removes the focused tile: remember it, so the page keeps its place and focus
  const focusId = document.activeElement?.closest?.('#grid .tile')?.dataset.id;
  if (focusId) document.activeElement.blur();
  const grid = clear($('grid'));
  for (const e of list) {
    const url = e.img && state.covers[e.img] ? coverUrl(e.img, state.covers[e.img]) : null;
    const n = unreadBy(e);
    const err = state.lib.relerr?.[e.id];
    grid.append(h('button', { type: 'button', class: 'tile', dataset: { id: e.id }, on: { click: () => openEditor(e.id) }, attrs: { title: e.name } },
      h('span', { class: 'spine' },
        url ? h('img', { class: 'art', src: url, attrs: { alt: '', loading: 'lazy' } }) : h('span', { class: 'art tone', text: e.name, attrs: { 'aria-hidden': 'true' } }),
        n > 0 ? h('span', { class: 'badge new', text: `+${fmtChap(n)}` }) : null),
      h('span', { class: 'meta' },
        h('span', { class: 'name', text: e.name }),
        h('span', { class: 'line' }, h('span', { class: 'site', text: e.siteId }), h('span', { class: 'folder', text: labelFor('folder', e.folder) })),
        typeof e.progress?.chap === 'number' && typeof e.latest?.chap === 'number' ? h('progress', { attrs: { max: e.latest.chap, value: Math.min(e.progress.chap, e.latest.chap), 'aria-hidden': 'true' } }) : null,
        h('span', { class: 'small read', text: typeof e.progress?.chap === 'number' ? `Read ${fmtChap(e.progress.chap)} / ${fmtChap(e.latest?.chap)}` : `Not started${typeof e.latest?.chap === 'number' ? ` · ${fmtChap(e.latest.chap)} ch` : ''}` }),
        err ? h('span', { class: 'small err-text chip', text: 'check failed', attrs: { title: err.error } }) : null,
      )));
  }
  if (focusId) [...grid.children].find((t) => t.dataset.id === focusId)?.focus({ preventScroll: true });
  if (!list.length) grid.append(h('p', { class: 'muted empty', text: state.lib.entries.length ? 'No series match the filters.' : 'Library is empty — import a backup or MangaPin export, or pin a series from the popup.' }));
}

for (const id of ['q', 'fType', 'fTag', 'fSite', 'fUnread', 'sort']) $(id).addEventListener('input', renderGrid);
$('checkAll').addEventListener('click', async () => {
  $('checkAll').disabled = true; $('checkAll').textContent = 'Checking…';
  try {
    const r = await send('checkReleases', { force: true });
    $('checkAll').textContent = r.skipped ? 'Disabled' : `Checked ${r.checked}, ${r.changed} new, ${r.errors.length} failed${r.covers ? `, ${r.covers} covers found` : ''}`;
  } catch (e) { $('checkAll').textContent = e.message; }
  setTimeout(() => { $('checkAll').textContent = 'Check releases'; $('checkAll').disabled = false; }, 4000);
  load();
});
