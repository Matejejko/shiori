// The library page's shared state and helpers: element lookup, folder/tag names, tag pickers, the confirmation dialog.
import { h, clear, labelName } from '../ui/dom.js';
import { DEFAULT_LABELS, KNOWN_TAGS, tagKey } from '../lib/labels.js';

export function $(id) { return document.getElementById(id); }
/** Say a result to screen readers (#announce: a status line nobody sees). */
export function announce(text) { $('announce').textContent = text; }
export const state = { lib: null, covers: {}, st: null, folder: '' };

export const distinct = (arr) => [...new Set(arr)].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))));
export function knownKeys(kind, withDefaults = false) {
  if (kind === 'tag') { // names; withDefaults adds the common genres so they can be picked
    const byKey = new Map();
    for (const t of [...state.lib.entries.flatMap((e) => (Array.isArray(e.tags) ? e.tags : [])), ...(withDefaults ? KNOWN_TAGS : [])]) {
      if (typeof t === 'string' && !byKey.has(tagKey(t))) byKey.set(tagKey(t), t);
    }
    return [...byKey.values()].sort((a, b) => a.localeCompare(b));
  }
  const fromEntries = state.lib.entries.flatMap((e) => (kind === 'tag' ? (Array.isArray(e.tags) ? e.tags : []) : e[kind] !== undefined ? [e[kind]] : []));
  const fromLabels = Object.entries(kind === 'folder' ? state.lib.labels?.folder || {} : {}).filter(([, v]) => v && v.name).map(([k]) => Number(k));
  const base = kind === 'folder' || withDefaults ? Object.keys(DEFAULT_LABELS[kind]).map(Number) : [];
  return distinct([...base, ...fromEntries, ...fromLabels].filter((x) => typeof x === 'number' && Number.isFinite(x)));
}
export const labelFor = (kind, v) => (kind === 'tag' ? String(v) : labelName(state.lib.labels, kind, v) || (kind === 'folder' ? `Folder ${v}` : `Type ${v}`));

export const pickedTags = (el) => [...el.querySelectorAll('input:checked')].map((i) => i.value);
// tag pickers behave like the selects next to them: a click elsewhere or Escape closes them
document.addEventListener('click', (ev) => {
  for (const d of document.querySelectorAll('details.tagpick[open]')) if (!d.contains(ev.target)) d.open = false;
});
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  for (const d of document.querySelectorAll('details.tagpick[open]')) {
    d.open = false; d.querySelector('summary').focus();
    ev.preventDefault(); // close the picker, not the series window around it
  }
});
/** Checkbox list of tags inside a <details> (sorted by name); fires 'input' on change. */
export function fillTagPicker(el, keys, selected, empty) {
  const opts = el.querySelector('.opts'), on = new Set([...selected].map(tagKey)); // (whatever its spelling)
  const byName = [...keys].sort((a, b) => labelFor('tag', a).localeCompare(labelFor('tag', b)));
  keepFocus(opts, () => clear(opts).append(...byName.map((v) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', value: v, checked: on.has(tagKey(v)) }), labelFor('tag', v)))));
  const summary = () => {
    const p = pickedTags(el);
    const s = el.querySelector('summary');
    s.textContent = p.length ? p.map((v) => labelFor('tag', v)).join(', ') : empty;
    s.setAttribute('aria-label', `Tags: ${s.textContent}`); // a screen reader hears what this is, not only the value
  };
  opts.onchange = () => { summary(); el.dispatchEvent(new Event('input')); };
  summary();
}

export const unreadBy = (e) => (typeof e.latest?.chap === 'number' && typeof e.progress?.chap === 'number' ? Math.max(0, e.latest.chap - e.progress.chap) : 0);

/** A click outside a window closes it; not a text selection dragged out of it, nor the second click of the double click that opened it. */
export function closeOutside(d, close = () => d.close()) {
  let from = null;
  d.addEventListener('pointerdown', (ev) => { from = ev.target; });
  d.addEventListener('click', (ev) => { if (ev.target === d && from === d && ev.detail < 2) close(); });
}
closeOutside($('confirm'));

/** Draws `box` again; the keyboard focus stays on the same control. */
export function keepFocus(box, draw) {
  const key = (x) => x.dataset.folder ?? x.getAttribute('aria-label') ?? x.value;
  const was = box.contains(document.activeElement) ? key(document.activeElement) : null;
  draw();
  if (was !== null) [...box.querySelectorAll('button, input')].find((x) => key(x) === was)?.focus({ preventScroll: true });
}
/** Styled confirmation in the middle of the screen; resolves true on the confirm button, false on the other one, null when closed without either. */
export function confirmBox(title, body, okText, cancelText = 'Cancel') {
  const d = $('confirm');
  d.querySelector('.c-title').textContent = title;
  d.querySelector('.c-body').textContent = body;
  d.querySelector('.c-ok').textContent = okText;
  d.querySelector('button[value=cancel]').textContent = cancelText;
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve({ ok: true, cancel: false }[d.returnValue] ?? null), { once: true }));
}
