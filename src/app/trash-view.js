// Settings → Trash: the series you deleted, for 30 days, on every synced computer (lib/merge.js mergeTrash).
import { h, clear, send, ago } from '../ui/dom.js';
import { $, announce, confirmBox, labelFor } from './shared.js';

const DAY = 86400e3;

export async function renderTrash() {
  const box = $('trash');
  let list;
  try { list = await send('trash'); } catch (e) { clear(box).append(h('p', { class: 'err-text', text: e.message })); return; }
  $('emptyTrash').hidden = !list.length;
  if (!list.length) { clear(box).append(h('p', { class: 'muted', text: 'Nothing in the trash. Series you delete wait here for 30 days.' })); return; }
  clear(box).append(...list.map((t) => {
    const left = Math.max(1, Math.ceil((t.at + 30 * DAY - Date.now()) / DAY));
    const msg = h('p', { class: 'small', attrs: { role: 'status' } });
    const run = (fn) => async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try { await fn(); await renderTrash(); } catch (e) { msg.textContent = e.message; msg.className = 'small err-text'; b.disabled = false; }
    };
    return h('div', { class: 'card trash-item' },
      h('div', { class: 'trash-meta' },
        h('strong', { text: t.name || '(no name)' }),
        h('span', { class: 'small muted', text: [t.siteId, labelFor('folder', t.folder), typeof t.chap === 'number' ? `chapter ${t.chap}` : 'not started'].join(' · ') }),
        h('span', { class: 'small muted', text: `Deleted ${ago(t.at)} · ${left} ${left === 1 ? 'day' : 'days'} left` }),
        msg),
      h('div', { class: 'row tight' },
        h('button', { type: 'button', text: 'Restore', on: { click: run(async () => { await send('restore', { id: t.id }); announce(`“${t.name}” is back in your library.`); }) } }),
        h('button', { type: 'button', class: 'danger quiet', text: 'Delete now', on: { click: run(async () => {
          if (!(await confirmBox(`Delete “${t.name}” for good?`, 'It is gone from the trash on all your synced computers too.', 'Delete'))) return;
          await send('purgeTrash', { id: t.id });
        }) } })));
  }));
}

$('emptyTrash').addEventListener('click', async () => {
  if (!(await confirmBox('Empty the trash?', 'Every series in it is deleted for good, on all your synced computers too.', 'Empty trash'))) return;
  try { await send('purgeTrash'); } catch (e) { announce(e.message); }
  await renderTrash();
});
