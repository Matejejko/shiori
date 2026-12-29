import { DEFAULT_LABELS } from '../lib/labels.js';
import { accentOf } from '../lib/page-indicator.js';

// the accents are dark enough for white text on them, so as text on the dark theme they need lifting
export const accentText = (ac) => `light-dark(${ac}, color-mix(in srgb, ${ac} 50%, var(--ink)))`;

/**
 * Your look (Settings), for every Shiori page: theme 'auto' | 'light' | 'dark' and an accent ('' =
 * Shiori's orange, else one of ACCENTS). Also cached for theme-boot.js, which applies it before paint.
 */
export function applyTheme(cfg) {
  const r = document.documentElement;
  const theme = cfg && (cfg.theme === 'light' || cfg.theme === 'dark') ? cfg.theme : '';
  if (theme) r.dataset.theme = theme; else delete r.dataset.theme;
  const ac = accentOf(cfg);
  const vars = { '--ai': ac, '--ai-ink': ac && '#ffffff', '--ai-soft': ac && `color-mix(in srgb, ${ac} 12%, var(--sheet))`, '--ai-text': ac && accentText(ac) };
  for (const [k, v] of Object.entries(vars)) { if (v) r.style.setProperty(k, v); else r.style.removeProperty(k); }
  try { localStorage.setItem('shiori.look', JSON.stringify({ theme, accent: ac })); } catch { /* no cache: a brief system-theme flash */ }
}
// Safe DOM construction. Entry data (names, URLs) comes from websites: it only ever goes
// into textContent / validated attributes — never innerHTML.

export const api = globalThis.browser ?? globalThis.chrome;

// "10,5" in a number box is 10.5: a browser in English drops the comma, which made it 105 (a pasted "1,234" stays 1234).
// The reading box has the same line (page-indicator.js can't import).
globalThis.document?.addEventListener('beforeinput', (ev) => {
  const t = ev.target.type === 'number' && ev.data?.replace(/,(?!\d{3})/, '.');
  if (t && t !== ev.data && document.execCommand('insertText', false, t)) ev.preventDefault();
});

/** http(s) only; anything else (javascript:, data:, chrome:) becomes null. */
export function safeHttpUrl(u) {
  if (typeof u !== 'string' || !u) return null;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
  } catch { return null; }
}

/**
 * h('div', {class:'x', text:'hi', on:{click: fn}, attrs:{title:'t'}, href, src, value}, ...children)
 * children: Node | string | number | null | false | arrays thereof
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'attrs') for (const [a, av] of Object.entries(v)) { if (av !== undefined && av !== null && av !== false) el.setAttribute(a, av === true ? '' : String(av)); }
    else if (k === 'dataset') for (const [a, av] of Object.entries(v)) el.dataset[a] = String(av);
    else if (k === 'href') { const u = safeHttpUrl(v); if (u) el.href = u; }
    else if (k === 'src') { if (typeof v === 'string' && (v.startsWith('blob:') || safeHttpUrl(v))) el.src = v; }
    else if (k === 'value') el.value = String(v);
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'multiple' || k === 'required') el[k] = !!v;
    else if (/^(type|name|placeholder|id|for|min|max|step|title|role|autocomplete|accept|tabindex|aria-[a-z]+|rel|target)$/.test(k)) el.setAttribute(k, String(v));
    else throw new Error('h(): unsupported prop ' + k);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

/**
 * New files and a browser restart, but no ↻: Chrome shows the new pages and goes on running the old background it kept,
 * security holes included. Then Shiori reloads itself, as ↻ does: this page closes. Once per version, never in a circle.
 */
export function finishUpdate(state) {
  const { version } = api.runtime.getManifest(), key = 'shiori.reloaded';
  try {
    if (state.version === version) { localStorage.removeItem(key); return; }
    if (localStorage.getItem(key) === version) return;
    localStorage.setItem(key, version);
  } catch { return; } // (nowhere to note it: it could go on for ever)
  api.runtime.reload();
}

export async function send(type, payload = {}) {
  const res = await api.runtime.sendMessage({ type, ...payload }).catch((e) => {
    // the background was stopped before it answered (Chrome: "…message channel closed…", Firefox: "…went out of scope", "…Receiving end does not exist")
    throw /message channel closed|went out of scope|receiving end does not exist/i.test(String(e && e.message)) ? new Error('Interrupted: try again.') : e;
  });
  if (!res) throw new Error('no response from background');
  if (!res.ok) throw new Error(res.error || 'background error');
  return res.result;
}

/** Covers by key, 200 per message: one message holds at most 64 MiB (about 3,000 covers). */
export async function getCovers(keys) {
  const out = {};
  // a chunk that fails (an absurd cover) only loses its own covers
  for (let i = 0; i < keys.length; i += 200) Object.assign(out, await send('covers', { keys: keys.slice(i, i + 200) }).catch(() => ({})));
  return out;
}

export function fmtChap(c) {
  if (typeof c !== 'number' || !Number.isFinite(c)) return '–';
  return Number.isInteger(c) ? String(c) : String(Math.round(c * 100) / 100);
}

export function ago(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

const blobCache = new Map();
/** base64 WebP -> blob: URL (cached per key). */
export function coverUrl(key, b64) {
  // not a cover: a key like "constructor" finds Object's own, and bad base64 throws (one tile, not the page)
  if (typeof b64 !== 'string' || !b64) return null;
  if (blobCache.has(key)) return blobCache.get(key);
  let bin;
  try { bin = atob(b64.replace(/^data:[^,]*,/, '')); } catch { return null; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/webp' }));
  blobCache.set(key, url);
  return url;
}

export function labelName(labels, kind, value) {
  const l = labels && labels[kind] && labels[kind][String(value)];
  return (l && l.name) || DEFAULT_LABELS[kind]?.[value] || null;
}

export function folderName(labels, f) {
  return labelName(labels, 'folder', f) || `Folder ${f}`;
}

export function syncSummary(sync, cfg, hasToken) {
  if (!cfg.davUrl || !cfg.user || !hasToken) return { cls: 'off', text: 'Sync not set up' };
  if (sync.running) return { cls: 'busy', text: 'Syncing…' };
  if (sync.authPaused) return { cls: 'err', text: 'Sync paused: the server refused the password' };
  if (sync.lastError && (sync.lastAttempt || 0) >= (sync.lastOk || 0)) return { cls: 'err', text: 'Sync failed: ' + sync.lastError };
  if (!sync.lastOk) return { cls: 'pending', text: 'Not synced yet' }; // set up, no sync has worked so far
  const pending = sync.dirty ? ' · changes pending' : '';
  return { cls: sync.dirty ? 'pending' : 'ok', text: `Synced ${ago(sync.lastOk)}${pending}` };
}
