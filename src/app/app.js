// The library page: tabs, loading the library from the background, the sync pill, live updates.
// Each tab is its own module (grid, editor, stats-view, io-view, settings-view).
import { api, h, clear, send, getCovers, syncSummary, applyTheme, finishUpdate } from '../ui/dom.js';
import { renderNotices } from '../ui/notices.js';
import './io-view.js'; // its buttons and file input wire themselves up
import { refreshEditor } from './editor.js';
import { fillCovers, holdPlace, renderFilters, renderGrid } from './grid.js';
import { renderLabels, renderPrefs, renderReleaseFolder, renderSettings, renderStatus } from './settings-view.js';
import { $, announce, keepFocus, knownKeys, labelFor, state } from './shared.js';
import { renderStats } from './stats-view.js';
import { renderSites } from './sites-view.js';
import { renderDuplicates } from './duplicates-view.js';
import { renderTrash } from './trash-view.js';

// ---------------------------------------------------------------------------------------
// tabs

const SETTINGS_PAGES = ['stats', 'settings', 'io', 'prefs', 'sites', 'duplicates', 'trash'];
let shownAt = null; // the page or folder on screen
const places = new Map(); // how far down each folder was when you left it
/** name: 'library' (folder tabs) or a settings page; folder: '' = all, else the folder number */
export function showTab(name, folder) {
  if (!SETTINGS_PAGES.includes(name)) name = 'library';
  if (name === 'library' && folder !== undefined) state.folder = String(folder);
  const inSettings = name !== 'library', at = `${name} ${state.folder}`, y = scrollY;
  document.body.classList.toggle('in-settings', inSettings);
  $('openSettings').classList.toggle('on', inSettings);
  for (const b of document.querySelectorAll('.tab')) {
    const on = b.dataset.tab === name && (name !== 'library' || (b.dataset.folder ?? '') === state.folder);
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  for (const p of document.querySelectorAll('.pane')) p.hidden = p.id !== 'tab-' + name;
  const from = shownAt;
  if (at !== from) places.set(from, y);
  shownAt = at;
  try { localStorage.setItem('shiori.tab', name); localStorage.setItem('shiori.folder', state.folder); } catch { /* ignore */ }
  if (name === 'library' && state.lib) renderGrid();
  if (at !== from && from !== null) scrollTo(0, (!inSettings && places.get(at)) || 0); // another page: from its top, a folder where you left it
  if (name === 'settings') renderSettings();
  if (name === 'prefs') { renderPrefs(); renderLabels(); }
  if (name === 'stats') renderStats();
  if (name === 'sites') renderSites();
  if (name === 'duplicates') renderDuplicates();
  if (name === 'trash') renderTrash();
}
$('folderTabs').addEventListener('click', (ev) => { const b = ev.target.closest('.tab'); if (b) showTab('library', b.dataset.folder); });
for (const b of $('settingsNav').querySelectorAll('.tab')) b.addEventListener('click', () => showTab(b.dataset.tab));
// ☰ menu (a popover: closes on outside click / Escape by itself)
for (const b of $('menu').querySelectorAll('button')) b.addEventListener('click', () => { $('menu').hidePopover(); showTab(b.dataset.tab); });
$('version').textContent = `Shiori ${api.runtime.getManifest().version}`;

/** One tab per folder (defaults + named + used), each with its series count. */
function renderFolderTabs() {
  const nav = $('folderTabs');
  const count = (f) => state.lib.entries.filter((e) => f === '' || String(e.folder) === f).length;
  const tab = (f, name) => h('button', { type: 'button', class: 'tab', dataset: { tab: 'library', folder: f } },
    name, h('span', { class: 'count', text: String(count(f)) }));
  const folders = knownKeys('folder').map(String);
  if (state.folder && !folders.includes(state.folder)) state.folder = ''; // the one shown is gone (its last series left it): all, not an empty page
  const at = nav.scrollLeft, firstDraw = shownAt === null;
  keepFocus(nav, () => clear(nav).append(tab('', 'All'), ...folders.map((f) => tab(f, labelFor('folder', f)))));
  nav.scrollLeft = at;
  if (!document.body.classList.contains('in-settings')) showTab('library', state.folder);
  const on = firstDraw && nav.querySelector('.on'); // in a narrow window the folder you are in can be off the strip (scrollIntoView would move the page too)
  if (on) nav.scrollLeft += on.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - on.offsetWidth) / 2;
}

// ---------------------------------------------------------------------------------------
// data

export async function load() {
  const seq = state.prefsSeq, first = !state.lib;
  const [st, lib] = await Promise.all([send('state'), send('library')]);
  finishUpdate(st);
  if (seq !== state.prefsSeq) st.cfg = state.st.cfg; // a setting picked meanwhile: what this load read is older
  state.st = st; state.lib = lib;
  applyTheme(st.cfg);
  renderSyncPill();
  const back = holdPlace();
  renderFilters();
  renderFolderTabs(); // draws the grid too (showTab), when the library is in front
  if (first && lastTab !== 'library' && !document.body.classList.contains('in-settings')) showTab(lastTab, lastFolder); // before the covers: they can take seconds
  back();
  refreshEditor();
  renderNotices();
  if (!$('tab-stats').hidden) keepFocus($('stats'), renderStats);
  if (!$('tab-settings').hidden) renderStatus(st);
  // opened before the first load: drawn without your settings and folders
  if (first && !$('tab-prefs').hidden) { renderPrefs(); renderLabels(); }
  if (first && !$('tab-settings').hidden) renderReleaseFolder();
  if (!$('tab-sites').hidden) renderSites();
  if (!$('tab-duplicates').hidden) renderDuplicates();
  if (!$('tab-trash').hidden) renderTrash();
  // the covers after the page is drawn, 200 at a time: at 5,000 series, waiting for them all kept it blank for seconds
  const keys = [...new Set(lib.entries.map((e) => e.img).filter((k) => k && !(k in state.covers)))];
  for (const k of keys) state.covers[k] = null; // asked: a load meanwhile doesn't ask again
  for (let i = 0; i < keys.length; i += 200) {
    const part = keys.slice(i, i + 200);
    Object.assign(state.covers, await getCovers(part));
    for (const k of part) if (state.covers[k] === null) delete state.covers[k]; // not here (yet): asked again next time
    fillCovers();
  }
  if (keys.length && !$('tab-duplicates').hidden) renderDuplicates(); // it compares them
}

let pillWas = null;
function renderSyncPill() {
  const s = syncSummary(state.st.sync, state.st.cfg, state.st.hasToken);
  $('cloud').hidden = !(state.st.cfg.davUrl && state.st.cfg.user && state.st.hasToken); // Import: backups in your cloud
  if (s.cls === 'err' && pillWas && pillWas !== 'err') announce(s.text); // a sync that starts failing is said; the others stay quiet
  pillWas = s.cls;
  $('sync').className = 'pill ' + s.cls;
  $('sync').textContent = s.cls === 'err' ? 'Sync error' : s.text;
  $('sync').title = s.text;
}
// ---------------------------------------------------------------------------------------

$('syncNow').addEventListener('click', async () => {
  $('sync').textContent = 'Syncing…';
  const r = await send('syncNow').catch((e) => ({ ok: false, error: e.message }));
  if (r && r.skipped) { showTab('settings'); }
  await load();
  if (r && r.ok === false) { $('sync').textContent = 'Sync failed: ' + r.error; $('sync').title = r.error; }
  announce(r && r.ok === false ? 'Sync failed: ' + r.error : $('sync').title);
});
// a change (a sync, a release check that found a chapter) redraws the page, at most once per 3× what a redraw
// costs: a release run changes a series every 1.5 s, and redrawing thousands of tiles each time froze the page
let reloadTimer = null, loading = false, again = false, loadMs = 0;
function reload() {
  if (loading) { again = true; return; } // one more once this one is done
  if (reloadTimer) return;
  reloadTimer = setTimeout(async () => {
    reloadTimer = null; loading = true;
    const t = performance.now();
    await load().catch(() => {});
    loadMs = performance.now() - t; loading = false;
    if (again) { again = false; reload(); }
  }, Math.max(300, 3 * loadMs));
}
api.runtime.onMessage.addListener((m) => {
  // progress of "Check releases": one series at a time, politely spaced per site, so it can take minutes
  const checking = $('checkAll').getAttribute('aria-disabled'); // Check releases is busy (grid.js)
  if (m && m.type === 'releases' && checking) $('checkAll').textContent = `Checking ${m.done} / ${m.total}…`;
  if (m && m.type === 'coverProgress' && checking) $('checkAll').textContent = `Finding covers ${m.done} / ${m.total}…`;
  if (m && m.type === 'noticesChanged') renderNotices();
  if (m && (m.type === 'changed' || m.type === 'sync')) reload();
});

// your look, changed in another window of Shiori
addEventListener('storage', (ev) => { if (ev.key === 'shiori.look') reload(); });

// the tab you left (or the one the popup asks for): read before load() shows the library and saves that
let lastTab = 'library', lastFolder = '';
try { lastTab = localStorage.getItem('shiori.tab') || 'library'; lastFolder = localStorage.getItem('shiori.folder') || ''; } catch { /* ignore */ }
state.folder = lastFolder; // load() draws the library with it (renderFolderTabs): once, not again after
load().catch((e) => { clear($('grid')).append(h('p', { class: 'err-text', text: 'Error: ' + e.message })); });
