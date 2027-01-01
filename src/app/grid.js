// Library tab: filters and the grid of series.
import { h, clear, send, fmtChap, coverUrl, ago } from '../ui/dom.js';
import { tagKey, tagSearch } from '../lib/labels.js';
import { siteName } from '../lib/adapters.js';
import { locate } from '../lib/tracker.js';
import { load, showTab } from './app.js';
import { openEditor } from './editor.js';
import { $, announce, confirmBox, distinct, fillTagPicker, knownKeys, labelFor, pickedTags, state, unreadBy } from './shared.js';

function fillSelect(sel, all, items) {
  const cur = sel.value;
  clear(sel).append(h('option', { value: '', text: all }), ...items.map(([v, t]) => h('option', { value: v, text: t })));
  sel.value = items.some(([v]) => String(v) === cur) ? cur : '';
}
export function renderFilters() {
  fillSelect($('fType'), 'Any type', distinct(state.lib.entries.map((e) => e.type ?? 1)).map((f) => [f, labelFor('type', f)]));
  // only worth showing when the library mixes comics with novels/anime (no type = comic)
  $('fType').hidden = new Set(state.lib.entries.map((e) => e.type ?? 1)).size < 2;
  fillTagPicker($('fTag'), knownKeys('tag'), new Set(pickedTags($('fTag'))), 'Any tag');
  fillSelect($('fSite'), 'All sites', distinct(state.lib.entries.map((e) => e.siteId)).map((s) => [s, s]));
  if (picked) fillBar();
}

const art = (e) => (e.img && state.covers[e.img] ? h('img', { class: 'art', src: coverUrl(e.img, state.covers[e.img]), attrs: { alt: '', loading: 'lazy' } })
  : h('span', { class: 'art tone', text: e.name, attrs: { 'aria-hidden': 'true' } }));
/** Covers that came after the grid was drawn: swapped in, the tiles stay. */
export function fillCovers() {
  const byId = new Map(state.lib.entries.map((e) => [e.id, e]));
  for (const el of $('grid').querySelectorAll('.tile .art.tone')) {
    const e = byId.get(el.closest('.tile').dataset.id);
    if (e?.img && state.covers[e.img]) el.replaceWith(art(e));
  }
}

/** A redraw you did not ask for (a sync, a release check) keeps your place: the tile at the top of the screen stays there. Call the result after it. */
export function holdPlace() {
  const was = tiles(), i = scrollY > 0 ? was.findIndex((t) => t.getBoundingClientRect().bottom > 0) : -1;
  if (i < 0) return () => {};
  const id = was[i].dataset.id, top = was[i].getBoundingClientRect().top;
  return () => {
    const now = tiles(), at = now.findIndex((t) => t.dataset.id === id);
    // gone, or moved to the other end of the list (the one you just edited): the tile in its place
    const t = now[at < 0 || Math.abs(at - i) > 30 ? Math.min(i, now.length - 1) : at];
    if (t) scrollBy({ top: t.getBoundingClientRect().top - top, behavior: 'instant' });
  };
}

/** Text to search in: case, accents, apostrophes and punctuation don't count. */
const words = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f'’‘`]/g, '').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
/** What the search box finds: the text as typed, its words in any order, a tag, or the series of a pasted address. */
function searchFor(q) {
  const inTag = tagSearch(q), all = words(q).split(' ').filter(Boolean);
  const at = /^https?:\/\//.test(q) ? locate({ entries: new Map(state.lib.entries.map((e) => [e.id, e])) }, $('q').value.trim()).entry?.id : null;
  return (e) => {
    const text = `${e.name} ${e.siteId} ${siteName(e.siteId)} ${e.slug}`, series = String(state.lib.urls[e.id]?.series ?? '').toLowerCase().replace(/\/+$/, '');
    return text.toLowerCase().includes(q) || (all.length > 0 && ((t) => all.every((w) => t.includes(w)))(words(text)))
      || (Array.isArray(e.tags) && e.tags.some(inTag)) || e.id === at || (!!series && (q === series || q.startsWith(`${series}/`)));
  };
}

export function renderGrid() {
  const q = $('q').value.trim().toLowerCase(), found = q && searchFor(q);
  const f = { folder: state.folder, type: $('fType').value, tags: pickedTags($('fTag')), site: $('fSite').value, unread: $('fUnread').checked };
  let list = state.lib.entries.filter((e) => {
    if (q && !found(e)) return false;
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
    read: (a, b) => (b.progress?.ts || 0) - (a.progress?.ts || 0),
  }[sort];
  list = [...list].sort(by);
  // selecting: one that a filter, a search or a sync took off the screen is no longer picked
  if (picked) picked = new Set(list.filter((e) => picked.has(e.id)).map((e) => e.id));
  $('count').textContent = `${list.length} / ${state.lib.entries.length}`;
  // re-rendering removes the focused tile: remember it, so the page keeps its place and focus
  const focusId = document.activeElement?.closest?.('#grid .tile')?.dataset.id;
  if (focusId) document.activeElement.blur();
  const drawn = new Map(tiles().map((t) => [t.dataset.id, t])), grid = clear($('grid'));
  grid.classList.toggle('list', view === 'list');
  grid.classList.toggle('picking', !!picked);
  for (const e of list) {
    const n = unreadBy(e);
    const err = state.lib.relerr?.[e.id];
    const t = h('button', { type: 'button', class: 'tile', dataset: { id: e.id }, on: { click: (ev) => ev.detail < 2 /* a double click ticks it once */ && (picked ? pick(ev.currentTarget) : openEditor(e.id)) }, attrs: { title: e.name, 'aria-pressed': picked && String(picked.has(e.id)) } },
      h('span', { class: 'spine' },
        art(e),
        n > 0 ? h('span', { class: 'badge new', text: `+${fmtChap(n)}` }) : null),
      h('span', { class: 'meta' },
        h('span', { class: 'name', text: e.name }),
        h('span', { class: 'line' }, h('span', { class: 'site', text: e.siteId }), h('span', { class: 'folder', text: labelFor('folder', e.folder) })),
        typeof e.progress?.chap === 'number' && typeof e.latest?.chap === 'number' ? h('progress', { attrs: { max: e.latest.chap, value: Math.min(e.progress.chap, e.latest.chap), 'aria-hidden': 'true' } }) : null,
        h('span', { class: 'small read', text: typeof e.progress?.chap === 'number' ? `Read ${fmtChap(e.progress.chap)}${e.latest?.chap < e.progress.chap ? '' : ` / ${fmtChap(e.latest?.chap)}`}` : `Not started${typeof e.latest?.chap === 'number' ? ` · ${fmtChap(e.latest.chap)} ch` : ''}` }),
        err ? h('span', { class: 'small err-text chip', text: 'check failed', attrs: { title: err.error } }) : null,
        // the list view's own columns (hidden in the grid, where the badge sits on the cover)
        n > 0 ? h('span', { class: 'badge new unread', text: `+${fmtChap(n)}` }) : null,
        e.progress?.ts ? h('span', { class: 'small when', text: `Last read ${ago(e.progress.ts)}` }) : null,
      ));
    const was = drawn.get(e.id); // one that looks the same stays: the browser knows its height, so the page does not shift
    grid.append(was?.isEqualNode(t) ? was : t);
  }
  if (focusId) [...grid.children].find((t) => t.dataset.id === focusId)?.focus({ preventScroll: true });
  if (picked) showPicked();
  if (!list.length) grid.append(state.lib.entries.length ? h('p', { class: 'muted empty', text: f.folder && !q && !f.type && !f.tags.length && !f.site && !f.unread ? 'No series in this folder.' : 'No series match the filters.' }) : welcome());
}

// Select: a click on a series ticks it instead of opening it, and the bar acts on all ticked ones
let picked = null; // the ticked ids; null: not selecting
const bar = $('pickBar'), tiles = () => [...$('grid').querySelectorAll('.tile')];
const series = (n) => (n === 1 ? '1 series' : `${n} series`);
function setTile(t, on) { t.setAttribute('aria-pressed', String(on)); if (on) picked.add(t.dataset.id); else picked.delete(t.dataset.id); }
function pick(t) { setTile(t, !picked.has(t.dataset.id)); showPicked(); }
function showPicked() {
  const n = picked.size, shown = tiles().length;
  $('pickCount').textContent = `${n} selected`;
  $('pickAll').textContent = n && n === shown ? 'Select none' : `Select all shown (${shown})`;
  for (const b of bar.querySelectorAll('[data-do]')) b.disabled = !n;
}
// how much of the page the bar covers, at any width: the last row, and the row the keyboard is on, stay clear of it (app.css)
new ResizeObserver(() => document.documentElement.style.setProperty('--pickbar', `${bar.offsetHeight}px`)).observe(bar);
function fillBar() {
  fillSelect(bar.elements.folder, 'Folder…', knownKeys('folder').map((v) => [v, labelFor('folder', v)]));
  clear($('pickTags')).append(...knownKeys('tag', true).map((v) => h('option', { value: v })));
}
function selecting(on) {
  picked = on ? new Set() : null;
  bar.hidden = !on;
  $('pick').setAttribute('aria-pressed', String(on));
  $('pickMsg').textContent = '';
  if (on) { bar.reset(); fillBar(); }
  renderGrid();
}
$('pick').addEventListener('click', () => selecting(!picked));
$('pickDone').addEventListener('click', () => { selecting(false); $('pick').focus(); });
$('pickAll').addEventListener('click', () => { const all = tiles(), on = picked.size < all.length; for (const t of all) setTile(t, on); showPicked(); });
bar.addEventListener('submit', (ev) => ev.preventDefault()); // Enter in the tag box: Add or Remove is yours to press
let acting = false;
bar.addEventListener('click', async (ev) => {
  const what = ev.target.closest('[data-do]')?.dataset.do;
  if (!what || acting) return;
  const ids = [...picked], folder = Number(bar.elements.folder.value), tag = bar.elements.tag.value.trim(); // as they are at this click
  const say = (text, cls = '') => { $('pickMsg').textContent = text; $('pickMsg').className = `small ${cls}`; };
  if (/Tag$/.test(what) && !tag) { say('Type or choose a tag first.', 'err-text'); bar.elements.tag.focus(); return; }
  if (what === 'move' && !folder) { say('Choose a folder first.', 'err-text'); bar.elements.folder.focus(); return; } // none is preset: a slip would move them all there
  acting = true;
  try {
    if (what === 'delete') {
      if (!(await confirmBox(`Delete ${series(ids.length)}?`, `${ids.length === 1 ? 'It waits' : 'They wait'} 30 days in the trash (☰ → Trash), on all your synced computers.`, 'Delete'))) return;
      const { removed } = await send('removeMany', { ids });
      say(`${series(removed)} deleted. ☰ → Trash brings ${removed === 1 ? 'it' : 'them'} back.`, 'ok-text');
    } else {
      const { changed } = await send('editMany', { ids, ...(what === 'move' ? { folder } : { [what]: tag }) });
      const did = what === 'move' ? `moved to ${labelFor('folder', folder)}` : what === 'addTag' ? `tagged “${tag}”` : `no longer tagged “${tag}”`;
      say(changed ? `${series(changed)} ${did}.` : 'Nothing to change.', changed ? 'ok-text' : 'muted');
    }
    await load();
    if (!picked?.size) $('pickAll').focus(); // none left here: the button you pressed is off now
  } catch (e) { say(e.message, 'err-text'); } finally { acting = false; }
});

// the first thing a new library shows: how Shiori is used (static text, no entry data)
function welcome() {
  return h('section', { class: 'empty welcome', attrs: { 'aria-labelledby': 'welcomeTitle' } },
    h('h2', { id: 'welcomeTitle', text: 'Welcome to Shiori' }),
    h('p', { text: 'Shiori keeps your manga library in this browser. It follows the chapter you are on and checks your series for new chapters.' }),
    h('ol', {},
      h('li', {}, h('strong', { text: 'Pin a series. ' }), 'Open its page, or any of its chapters, on a manga site. Point at or click Shiori’s small tab at the edge of the page and press Pin in the box that opens, or press Pin in Shiori’s popup on the toolbar.'),
      h('li', {}, h('strong', { text: 'Read as usual. ' }), 'A chapter counts once its tab has been in front for 5 seconds, and the box takes you to the next one.'),
      h('li', {}, h('strong', { text: 'New chapters. ' }), 'Shiori checks the series in your Reading folder every 6 hours. The number on its toolbar icon says how many of them have new chapters.')),
    h('div', { class: 'row tight' },
      h('button', { type: 'button', text: 'Add a series by its address', on: { click: openAdd } }),
      h('button', { type: 'button', class: 'ghost', text: 'Import a library', on: { click: () => showTab('io') } }),
      h('button', { type: 'button', class: 'ghost', text: 'Set up sync (optional)', on: { click: () => showTab('settings') } })),
    h('p', { class: 'muted small', text: 'Sync keeps one library on all your computers through your own WebDAV cloud (Nextcloud, OpenCloud and others). Without it, export a backup now and then: ☰ → Import / Export.' }),
    h('p', { class: 'muted small', text: 'Had a library on this computer before? You may have loaded Shiori from another folder. Load the old folder again, export a backup there, and import it here.' }));
}

// Add series: a series by its address, on a site Shiori knows or not (like Pin)
const addForm = $('addForm'), addBox = $('addSeries');
// an add on its way can't be called back: until it is done, Esc and Cancel don't close the dialog as if it hadn't happened
let adding = false, opened = 0;
function openAdd() {
  opened++;
  addForm.reset();
  const into = state.st?.cfg?.releaseFolder ?? 1; // as Pin: where release checks look
  clear(addForm.folder).append(...knownKeys('folder').map((v) => h('option', { value: v, text: labelFor('folder', v), selected: v === into })));
  $('addErr').hidden = true;
  addBox.showModal();
}
$('addOpen').addEventListener('click', openAdd);
addBox.addEventListener('cancel', (ev) => { if (adding) ev.preventDefault(); }); // Esc
addForm.querySelector('button[value=cancel]').addEventListener('click', () => { if (!adding) addBox.close(); });
addForm.addEventListener('submit', async (ev) => {
  ev.preventDefault(); // (the browser checked the address and the chapter first)
  const btn = addForm.querySelector('button[type=submit]');
  if (adding) return; // busy (not disabled: that would drop the keyboard focus)
  adding = true; btn.setAttribute('aria-disabled', 'true'); btn.textContent = 'Adding…';
  $('addErr').hidden = true;
  const mine = opened;
  try {
    const chap = addForm.chap.value.trim();
    const r = await send('addByUrl', { url: addForm.url.value, name: addForm.name.value, folder: Number(addForm.folder.value), chap: chap === '' ? undefined : Number(chap) || null /* 0: not started */ });
    const here = mine === opened && addBox.open; // (a second Esc closes it in Chrome all the same: then only the library shows it)
    if (here) addBox.close();
    await load();
    announce(r.already ? 'That series is already in your library.' : 'Added.');
    if (here) openEditor(r.id, r.already ? h('span', { class: 'small', attrs: { role: 'status' }, text: `That series is already in your library.${chap === '' ? '' : ' The chapter you typed was not saved: change it under Edit details.'}` }) : undefined);
  } catch (e) {
    if (mine === opened && addBox.open) { $('addErr').textContent = e.message; $('addErr').hidden = false; } else announce(e.message);
  } finally { adding = false; btn.removeAttribute('aria-disabled'); btn.textContent = 'Add'; }
});

// grid or list: kept on this device, like the tab you left
let view = 'grid';
try { if (localStorage.getItem('shiori.view') === 'list') view = 'list'; } catch { /* ignore */ }
const views = [['viewGrid', 'grid'], ['viewList', 'list']];
const showView = () => { for (const [id, v] of views) $(id).setAttribute('aria-pressed', String(view === v)); };
for (const [id, v] of views) $(id).addEventListener('click', () => {
  view = v;
  try { localStorage.setItem('shiori.view', v); } catch { /* ignore */ }
  showView(); renderGrid();
});
showView();

for (const id of ['fType', 'fTag', 'fSite', 'fUnread', 'sort']) $(id).addEventListener('input', renderGrid);
// a big library takes a good part of a second to draw: search once typing pauses, not on every letter
let typing = null;
$('q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(renderGrid, 150); });
// "/" goes to the search box, on the library only and never while you type or have a window or a list open
document.addEventListener('keydown', (ev) => {
  if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing || $('tab-library').hidden) return;
  if (ev.target.closest?.('input:not([type=checkbox]), textarea, select') || document.querySelector('dialog[open], :popover-open, details.tagpick[open]')) return;
  ev.preventDefault(); // not typed into the box, and not Firefox's own quick find
  $('q').focus(); $('q').select();
});
$('checkAll').addEventListener('click', async () => {
  if ($('checkAll').getAttribute('aria-disabled')) return; // busy (not disabled: that would drop the keyboard focus)
  $('checkAll').setAttribute('aria-disabled', 'true'); $('checkAll').textContent = 'Checking…';
  try {
    const r = await send('checkReleases', { force: true });
    $('checkAll').textContent = r.skipped ? 'Disabled' : `Checked ${r.checked}, ${r.changed} new, ${r.errors.length} failed${r.covers ? `, ${r.covers} covers found` : ''}`;
  } catch (e) { $('checkAll').textContent = e.message; }
  announce($('checkAll').textContent);
  setTimeout(() => { $('checkAll').textContent = 'Check releases'; $('checkAll').removeAttribute('aria-disabled'); }, 4000);
  load();
});
