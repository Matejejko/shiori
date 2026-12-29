// Settings → Trash: the series you deleted, for 30 days, on every synced computer (lib/merge.js mergeTrash).
import { h, clear, send, ago } from '../ui/dom.js';
import { $, announce, confirmBox, keepFocus, labelFor } from './shared.js';

const DAY = 86400e3;
let acted = -Infinity; // when one went: the next card moves up under your finger, and a double click must not act on it too
let shown = []; // the ids in the list on screen (Empty trash)

export async function renderTrash() {
  const box = $('trash');
  let list;
  try { list = await send('trash'); } catch (e) { clear(box).append(h('p', { class: 'err-text', text: e.message })); return; }
  $('emptyTrash').hidden = !list.length;
  shown = list.map((t) => t.id);
  if (!list.length) { clear(box).append(h('p', { class: 'muted', text: 'Nothing in the trash. Series you delete wait here for 30 days.' })); return; }
  keepFocus(box, () => clear(box).append(...list.map((t) => {
    const left = Math.max(1, Math.ceil((t.at + 30 * DAY - Date.now()) / DAY));
    const msg = h('p', { class: 'small', attrs: { role: 'status' } });
    const run = (fn) => async (ev) => {
      if (performance.now() - acted < 600) return;
      const b = ev.currentTarget, at = [...box.children].indexOf(b.closest('.trash-item')); b.disabled = true;
      try {
        await fn(); await renderTrash();
        // the keyboard focus stays in the list: the same button of the series now in its place, else the list
        const items = box.querySelectorAll('.trash-item'), c = items[Math.min(at, items.length - 1)];
        (c?.querySelector(b.classList.contains('danger') ? 'button.danger' : 'button') ?? Object.assign(box, { tabIndex: -1 })).focus();
        acted = performance.now();
      } catch (e) { msg.textContent = e.message; msg.className = 'small err-text'; b.disabled = false; b.focus(); }
    };
    return h('div', { class: 'card trash-item' },
      h('div', { class: 'trash-meta' },
        h('strong', { text: t.name || '(no name)' }),
        h('span', { class: 'small muted', text: [t.siteId, labelFor('folder', t.folder), typeof t.chap === 'number' ? `chapter ${t.chap}` : 'not started'].join(' · ') }),
        h('span', { class: 'small muted', text: `Deleted ${ago(t.at)} · ${left} ${left === 1 ? 'day' : 'days'} left` }),
        msg),
      h('div', { class: 'row tight' },
        h('button', { type: 'button', text: 'Restore', attrs: { 'aria-label': `Restore ${t.name || '(no name)'}` }, on: { click: run(async () => { await send('restore', { id: t.id }); announce(`“${t.name}” is back in your library.`); }) } }),
        h('button', { type: 'button', class: 'danger quiet', text: 'Delete now', attrs: { 'aria-label': `Delete ${t.name || '(no name)'} now` }, on: { click: run(async () => {
          if (!(await confirmBox(`Delete “${t.name}” for good?`, 'It is gone from the trash on all your synced computers too.', 'Delete'))) return;
          await send('purgeTrash', { id: t.id });
        }) } })));
  })));
}

$('emptyTrash').addEventListener('click', async () => {
  const ids = shown; // what you saw when you pressed it: one a sync brings in while you confirm stays
  if (!(await confirmBox('Empty the trash?', 'Every series in it is deleted for good, on all your synced computers too.', 'Empty trash'))) return;
  let err = null;
  try { await send('purgeTrash', { ids }); } catch (e) { err = e; }
  await renderTrash();
  if (err) $('trash').prepend(h('p', { class: 'small err-text', attrs: { role: 'alert' }, text: err.message }));
  Object.assign($('trash'), { tabIndex: -1 }).focus(); // (its button is hidden now)
});
