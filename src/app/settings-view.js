// Sync settings, Settings (appearance, reading indicator) and folder names.
import { api, h, clear, send, ago, labelName, safeHttpUrl, applyTheme } from '../ui/dom.js';
import { DEFAULT_LABELS } from '../lib/labels.js';
import { ACCENTS, DEFAULT_ACCENT, accentOf } from '../lib/page-indicator.js';
import { load } from './app.js';
import { $, closeOutside, knownKeys, labelFor, state } from './shared.js';

// ---------------------------------------------------------------------------------------
// settings

/** The folder release checks count (its list needs the library: empty while that loads). */
export function renderReleaseFolder() {
  if (state.lib && state.st) clear($('settings').releaseFolder).append(...knownKeys('folder').map((v) => h('option', { value: v, text: labelFor('folder', v), selected: v === state.st.cfg.releaseFolder })));
}
let edited = false; // you changed a field since the form was filled in: a late answer must not put it back
$('settings').addEventListener('input', () => { edited = true; });
let filled = {}; // the settings as filled in: Save sends only what you changed (another library page may have saved since)
function fillSettings() {
  const st = state.st, form = $('settings');
  form.davUrl.value = st.cfg.davUrl || '';
  form.user.value = st.cfg.user || '';
  form.token.value = '';
  form.token.placeholder = st.hasToken ? '(saved — leave empty to keep)' : 'paste the app password';
  form.autoSync.checked = !!st.cfg.autoSync;
  form.releaseChecks.checked = !!st.cfg.releaseChecks;
  renderReleaseFolder();
  filled = formCfg().cfg;
}
export async function renderSettings() { // unsaved typing survives another tab, Sync now and a grant (as folder names)
  const known = !!state.st;
  if (known && !edited) fillSettings(); // at once, with what the page knows
  const st = await send('state');
  state.st = st;
  if (!edited) fillSettings();
  try {
    const all = await api.permissions.contains({ origins: ['<all_urls>'] });
    $('hostAccess').hidden = all;
  } catch { $('hostAccess').hidden = true; }
  renderStatus(st);
}

export function renderStatus(st) {
  const s = st.sync;
  clear($('status')).append(h('dl', { class: 'summary' },
    h('dt', { text: 'Library' }), h('dd', { text: `${st.count} entries, ${st.covers} covers stored locally` }),
    h('dt', { text: 'Last successful sync' }), h('dd', { text: s.lastOk ? `${new Date(s.lastOk).toLocaleString()} (${ago(s.lastOk)})` : 'never' }),
    h('dt', { text: 'Last attempt' }), h('dd', { text: s.lastAttempt ? new Date(s.lastAttempt).toLocaleString() : 'never' }),
    h('dt', { text: 'Pending local changes' }), h('dd', { text: s.dirty ? 'yes' : 'no' }),
    s.lastError ? [h('dt', { text: 'Last error' }), h('dd', { class: 'err-text', text: s.lastError })] : null,
    s.snapError ? [h('dt', { text: 'Server snapshots' }), h('dd', { class: 'err-text', text: `Today's copy failed, so the undo for a wrong delete or import is missing: ${s.snapError}` })] : null,
    s.authPaused ? [h('dt', { text: 'Automatic sync' }), h('dd', { class: 'err-text', text: 'Paused: the server refused the password. Fix it and Save, or press Sync now. (Repeated failed logins make servers lock out your whole connection.)' })] : null,
    s.lastStats ? [h('dt', { text: 'Last sync' }), h('dd', { text: `your changes ${s.lastStats.pushed ? 'uploaded' : 'needed no upload'}, ${s.lastStats.pulled} series changed here, covers: ${s.lastStats.coversUp} uploaded, ${s.lastStats.coversDown} downloaded${s.lastStats.conflicts ? `, tried again ${s.lastStats.conflicts}× because another computer saved meanwhile` : ''}` })] : null,
  ));
}

function formCfg() {
  const form = $('settings');
  return {
    cfg: { davUrl: form.davUrl.value.trim(), user: form.user.value.trim(), autoSync: form.autoSync.checked, releaseChecks: form.releaseChecks.checked, releaseFolder: Number(form.releaseFolder.value) || state.st?.cfg?.releaseFolder || 1 }, // (no list yet: the library is still loading)
    token: form.token.value,
  };
}
function ensureHostPermission(url) {
  // Firefox MV3 treats host permissions as optional until granted. request() must be the first
  // await in the click handler (user gesture); it resolves true at once when already granted.
  // (without the port: Firefox grants a pattern with one, and it then matches nothing; without, it covers every port)
  try { const u = new URL(url); return api.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] }).catch(() => false); } catch { return Promise.resolve(false); }
}
// Copy diagnostics: shown in full before it goes anywhere, and copied when the browser allows it
$('copyDiag').addEventListener('click', async () => {
  const msg = $('diagMsg');
  try {
    const text = await send('diagnostics');
    const box = $('diagText');
    box.value = text; box.hidden = false;
    try { await navigator.clipboard.writeText(text); msg.textContent = 'Copied. Paste it into your report.'; msg.className = 'small ok-text'; }
    catch { box.select(); msg.textContent = 'Select the text below and copy it.'; msg.className = 'small'; }
  } catch (err) { msg.textContent = err.message; msg.className = 'small err-text'; }
});
$('syncHelpOpen').addEventListener('click', () => $('syncHelp').showModal());
closeOutside($('syncHelp'));
$('settings').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const { cfg, token } = formCfg();
  const msg = $('settingsMsg');
  // no server is fine (release checks and their folder are here too); a server needs a username
  const bad = !cfg.davUrl ? '' : !safeHttpUrl(cfg.davUrl) ? 'URL must be http(s)' : !cfg.user ? 'Enter your username on this server' : '';
  if (bad) { msg.textContent = bad; msg.className = 'small err-text'; return; }
  msg.textContent = 'Saving…'; msg.className = 'small';
  await ensureHostPermission(cfg.davUrl); // first await: keeps the user gesture for Firefox
  let saved;
  edited = false; // (typed on while it saves: that stays)
  const gone = !cfg.davUrl && cfg.davUrl !== filled.davUrl; // you emptied the address: its password goes too
  try { ({ cfg: saved } = await send('saveSettings', { cfg: Object.fromEntries(Object.entries(cfg).filter(([k, v]) => v !== filled[k])), token: gone ? null : token || undefined })); }
  catch (e) { edited = true; msg.textContent = e.message; msg.className = 'small err-text'; return; }
  msg.textContent = saved.davUrl && saved.davUrl !== cfg.davUrl ? `Saved. WebDAV folder: ${saved.davUrl}` : 'Saved.'; msg.className = 'small ok-text';
  if (state.st) state.st.cfg = saved;
  filled = cfg;
  renderSettings();
  load(); // the sync state on top too
});
$('test').addEventListener('click', async () => {
  const { cfg, token } = formCfg();
  const msg = $('settingsMsg');
  msg.textContent = 'Testing…'; msg.className = 'small';
  await ensureHostPermission(cfg.davUrl);
  const r = await send('testConnection', { cfg, token: token || undefined }).catch((e) => ({ ok: false, error: e.message }));
  if (r.ok && r.davUrl) $('settings').davUrl.value = r.davUrl; // a bare server address, completed
  msg.textContent = r.ok ? r.message : r.error;
  msg.className = 'small ' + (r.ok ? 'ok-text' : 'err-text');
});

$('grantHosts').addEventListener('click', async () => {
  try { await api.permissions.request({ origins: ['<all_urls>'] }); } catch { /* user said no */ }
  renderSettings();
});

// ---------------------------------------------------------------------------------------
// settings: appearance (all of Shiori) and the reading indicator; applied and saved as you pick

const prefsForm = () => $('prefs');
export function renderPrefs() {
  if (!state.st) return;
  $('prefsMsg').textContent = 'Changes apply and save as you pick them.'; $('prefsMsg').className = 'small muted';
  const f = prefsForm(), cfg = state.st.cfg;
  f.pageIndicator.checked = cfg.pageIndicator !== false;
  f.unreadMin.value = cfg.unreadMin;
  f.boxNextUp.checked = cfg.boxNextUp !== false;
  for (const r of f.querySelectorAll('input[name=boxMode]')) r.checked = r.value === (cfg.boxMode || 'compact');
  for (const r of f.querySelectorAll('input[name=boxSide]')) r.checked = r.value === (cfg.boxSide || 'right');
  f.boxHover.checked = cfg.boxHover !== false;
  $('boxHoverRow').hidden = (cfg.boxMode || 'compact') !== 'compact'; // only the small tab opens by itself
  showShortcut();
  for (const r of f.querySelectorAll('input[name=theme]')) r.checked = r.value === (cfg.theme || 'auto');
  const sw = f.querySelector('.swatches');
  for (const old of sw.querySelectorAll('label')) old.remove();
  for (const [name, hex] of ACCENTS) {
    const input = h('input', { type: 'radio', name: 'accent', value: hex, checked: hex === accentOf(cfg), attrs: { 'aria-label': name } });
    const dot = h('span', { class: 'swatch', attrs: { title: name } });
    dot.style.background = hex || `light-dark(${DEFAULT_ACCENT.light}, ${DEFAULT_ACCENT.dark})`; // brighter in dark mode
    sw.append(h('label', { class: 'check' }, input, dot));
  }
}
// the next-chapter shortcut: keys are chosen in the browser's own page (Chrome has no API to set them)
const firefox = navigator.userAgent.includes('Firefox');
async function showShortcut() {
  let key = '';
  try { key = ((await api.commands.getAll()).find((c) => c.name === 'next-chapter') || {}).shortcut || ''; } catch { /* no commands API */ }
  $('shortcutKey').textContent = key || 'not set';
  $('setShortcut').hidden = firefox;
  if (firefox) $('shortcutHelp').textContent = 'Optional: it goes where the box\'s Continue would. Choose the keys in about:addons → ⚙ → Manage Extension Shortcuts.';
}
$('setShortcut').addEventListener('click', () => api.tabs.create({ url: 'chrome://extensions/shortcuts' })); // (hidden in Firefox: extensions can't open about:addons)
window.addEventListener('focus', () => { if (!$('tab-prefs').hidden) showShortcut(); }); // back from the shortcut page

prefsForm().addEventListener('submit', (ev) => ev.preventDefault());
prefsForm().addEventListener('change', async (ev) => {
  const msg = $('prefsMsg'), x = ev.target;
  if (!state.st) return; // your settings are still loading: the form is drawn again with them (app.js load)
  if (!x.checkValidity()) { msg.textContent = 'Not saved: choose a whole number from 1 to 999.'; msg.className = 'small err-text'; x.value = state.st.cfg[x.name]; return; } // (the one number field)
  // only the one you picked: the rest of the form may be older (another library tab saved since) or not drawn yet
  const prefs = { [x.name]: x.type === 'checkbox' ? x.checked : x.type === 'number' ? x.valueAsNumber : x.value };
  if (x.name === 'boxMode') $('boxHoverRow').hidden = x.value !== 'compact';
  // at once, saved just below; a load already on its way read the settings from before this pick (app.js load)
  const was = state.st.cfg;
  state.st.cfg = { ...was, ...prefs }; state.prefsSeq = (state.prefsSeq || 0) + 1;
  applyTheme(state.st.cfg);
  try {
    const cfg = (await send('savePrefs', { prefs })).cfg;
    // "Saved." only when the background really stored it (an old background still running after
    // an update answers, but ignores settings it doesn't know)
    if (Object.entries(prefs).some(([k, v]) => (cfg[k] ?? '') !== v)) {
      throw new Error('Not saved: Shiori\'s background is an older version. Reload the extension (chrome://extensions → ↻ on Shiori) and choose again.');
    }
    state.st.cfg = cfg;
    applyTheme(cfg);
    msg.textContent = 'Saved.'; msg.className = 'small ok-text';
  } catch (e) {
    state.st.cfg = was; applyTheme(was); renderPrefs(); // back to what is really saved
    msg.textContent = e.message; msg.className = 'small err-text';
  }
});

// ---------------------------------------------------------------------------------------
// labels

function labelRow(kind, key, name) {
  const builtIn = key !== '' && DEFAULT_LABELS[kind]?.[key] !== undefined; // can be renamed, not removed
  return h('div', { class: 'row tight' },
    h('input', { class: 'key', type: 'number', step: 1, min: 1, value: key, attrs: { 'aria-label': `${kind} number`, readonly: builtIn } }),
    h('input', { class: 'grow', type: 'text', value: name, placeholder: builtIn ? DEFAULT_LABELS[kind][key] : 'name', attrs: { 'aria-label': `${kind} name`, maxlength: 40 } }),
    builtIn ? h('span', { class: 'icon', attrs: { 'aria-hidden': 'true' } })
      : h('button', { type: 'button', class: 'ghost icon', text: '✕', attrs: { 'aria-label': `remove ${kind} ${key}` }, on: { click: (ev) => { const add = ev.target.closest('.card').querySelector('.add'); ev.target.closest('.row').remove(); add.focus(); } } }));
}
let labelsBase = { folder: {}, type: {}, tag: {} }; // names as rendered: only changes are saved
const labelsForm = () => JSON.stringify([...document.querySelectorAll('.labels .rows .row')].map((r) => [...r.querySelectorAll('input')].map((i) => i.value)));
let labelsShown = null;
export function renderLabels({ force = false } = {}) {
  // unsaved typing survives switching tabs (Save sends it against labelsBase)
  if (!state.lib || (!force && labelsShown !== null && labelsForm() !== labelsShown)) return;
  labelsBase = { folder: {} };
  for (const card of document.querySelectorAll('.labels .card')) {
    const kind = card.dataset.kind;
    const rows = clear(card.querySelector('.rows'));
    for (const k of knownKeys(kind)) {
      const n = labelName(state.lib.labels, kind, k) || '';
      if (n) labelsBase[kind][String(k)] = n;
      rows.append(labelRow(kind, k, n));
    }
    card.querySelector('.add').onclick = () => rows.append(labelRow(kind, '', ''));
  }
  labelsShown = labelsForm();
}
$('saveLabels').addEventListener('click', async () => {
  const labels = { folder: {} };
  const fail = (t) => { $('labelsMsg').textContent = t; $('labelsMsg').className = 'small err-text'; };
  for (const card of document.querySelectorAll('.labels .card')) {
    const kind = card.dataset.kind, used = new Set();
    for (const row of card.querySelectorAll('.rows .row')) {
      const [k, n] = row.querySelectorAll('input');
      if (k.value === '' && !n.value.trim()) continue; // an empty new row
      const num = Number(k.value);
      if (!Number.isSafeInteger(num) /* (1e21 has no plain digits) */ || num < 1) return fail(`Folder numbers are whole numbers from 1 (“${k.value}”).`);
      if (used.has(num)) return fail(`Folder ${num} is listed twice: change one number.`);
      used.add(num);
      if (n.value.trim()) labels[kind][String(num)] = n.value.trim().slice(0, 40);
    }
  }
  try {
    await send('saveLabels', { labels, base: labelsBase });
    $('labelsMsg').textContent = 'Saved.'; $('labelsMsg').className = 'small ok-text';
    await load(); renderLabels({ force: true });
  } catch (e) { $('labelsMsg').textContent = e.message; $('labelsMsg').className = 'small err-text'; }
});
