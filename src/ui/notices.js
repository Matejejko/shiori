// Notices about what a sync or import changed that you may not expect (top right, in your accent
// colour). Each stays until you press × (keep the change) or its fix. Text only, never HTML.
import { h, send, fmtChap } from './dom.js';

function noticeText(n) {
  if (n.kind === 'moved') {
    const why = n.why === 'moved' ? 'sends you elsewhere' : 'is not answering';
    return { title: `${n.name} moved?`, body: `${n.from} ${why}. ${n.to} works: it showed ${n.checked} of ${n.of} of your series there.`, fix: `Switch to ${n.to}` };
  }
  if (n.kind === 'restored') return { title: 'A deleted series came back', body: `${n.name}: restored by a backup imported on another device.`, fix: 'Delete it again' };
  const was = n.from === null || n.from === undefined ? 'not started' : `ch ${fmtChap(n.from)}`;
  return { title: 'Older progress came back', body: `${n.name}: now chapter ${fmtChap(n.to)}, from a copy older than its pin (was ${was}).`, fix: `Set back to ch ${fmtChap(n.from ?? 0)}` };
}

export async function renderNotices() {
  let box = document.getElementById('notices');
  if (!box) { box = h('div', { id: 'notices', attrs: { 'aria-live': 'polite' } }); document.body.append(box); }
  let list = [];
  try { list = await send('notices'); } catch { /* background not reachable: nothing to show */ }
  box.replaceChildren(...list.map((n) => {
    const t = noticeText(n);
    const act = (a) => async (ev) => {
      for (const b of ev.currentTarget.closest('.notice').querySelectorAll('button')) b.disabled = true;
      await send('notice', { nid: n.nid, act: a }).catch(() => {});
      await renderNotices();
    };
    return h('div', { class: 'notice', attrs: { role: 'status' } },
      h('div', { class: 'grow' },
        h('strong', { text: t.title }),
        h('p', { class: 'small', text: t.body }),
        h('button', { type: 'button', text: t.fix, on: { click: act('fix') } })),
      h('button', { type: 'button', class: 'x', text: '×', attrs: { 'aria-label': 'Dismiss this notice' }, on: { click: act('dismiss') } }));
  }));
}
