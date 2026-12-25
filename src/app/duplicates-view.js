// ☰ → Duplicates: series with the same title, to keep one of (lib/library.js sameTitles, keepOne).
import { h, clear, send, ago, fmtChap } from '../ui/dom.js';
import { sameTitles } from '../lib/library.js';
import { load } from './app.js';
import { openEditor } from './editor.js';
import { $, announce, confirmBox, labelFor, state } from './shared.js';

const read = (e) => (Number.isFinite(e.progress?.chap) ? e.progress.chap : -1);

export function renderDuplicates() {
  const box = $('duplicates');
  if (!state.lib) return; // drawn once it is loaded
  // drawn again on every library change: the keyboard focus stays on its button
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  const groups = sameTitles(state.lib.entries).sort((a, b) => String(a[0].name).localeCompare(String(b[0].name)));
  if (!groups.length) { clear(box).append(h('p', { class: 'muted', text: 'No two series have the same title.' })); return; }
  clear(box).append(...groups.map((g) => {
    const msg = h('p', { class: 'small', attrs: { role: 'status' } });
    const where = (e) => (g.some((x) => x !== e && x.siteId === e.siteId) ? `${e.siteId} / ${e.slug}` : e.siteId); // twice on one site: which one
    const keep = (e) => async (ev) => {
      const others = g.filter((x) => x !== e), best = Math.max(...others.map(read)), at = [...box.children].indexOf(ev.currentTarget.closest('.card'));
      const gone = others.length === 1 ? `The one on ${where(others[0])} goes` : `The other ${others.length} go`;
      const chap = best > read(e) ? `goes on to chapter ${fmtChap(best)}, the furthest you read, and ` : '';
      if (!(await confirmBox(`Keep “${e.name}” on ${where(e)}?`, `${gone} to the trash for 30 days. This one ${chap}keeps its own folder, tags, score and dates.`, 'Keep this one'))) return;
      try {
        await send('keepOne', { id: e.id, others: others.map((x) => x.id) });
        await load();
        announce(`“${e.name}” stays on ${where(e)}.`);
        ([...box.children][Math.min(at, box.children.length - 1)]?.querySelector('button') ?? Object.assign(box, { tabIndex: -1 })).focus();
      } catch (err) { msg.textContent = err.message; msg.className = 'small err-text'; }
    };
    return h('div', { class: 'card stack' },
      h('h2', { text: g[0].name }),
      ...g.map((e) => h('div', { class: 'dup-row' },
        h('div', { class: 'grow' },
          h('strong', { text: where(e) }),
          h('span', { class: 'small muted', text: [labelFor('folder', e.folder), read(e) < 0 ? 'Not started' : `Read ${fmtChap(e.progress.chap)} / ${fmtChap(e.latest?.chap)}`, e.progress?.ts ? `last read ${ago(e.progress.ts)}` : null].filter(Boolean).join(' · ') })),
        h('button', { type: 'button', class: 'ghost', text: 'Details', dataset: { key: `open ${e.id}` }, attrs: { 'aria-label': `Details of ${e.name} on ${where(e)}` }, on: { click: () => openEditor(e.id) } }),
        h('button', { type: 'button', text: 'Keep this one', dataset: { key: `keep ${e.id}` }, attrs: { 'aria-label': `Keep ${e.name} on ${where(e)}` }, on: { click: keep(e) } }))),
      msg);
  }));
  if (focused) [...box.querySelectorAll('[data-key]')].find((x) => x.dataset.key === focused)?.focus();
}
