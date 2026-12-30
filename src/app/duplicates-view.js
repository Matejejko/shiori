// ☰ → Duplicates: series with the same title, and pairs that may be the same, to keep one of (lib/library.js sameTitles, maybeSame, keepOne).
import { h, clear, send, ago, fmtChap } from '../ui/dom.js';
import { sameTitles, maybeSame } from '../lib/library.js';
import { coverLook } from '../lib/cover.js';
import { b64ToBytes } from '../lib/base64.js';
import { load } from './app.js';
import { openEditor } from './editor.js';
import { $, confirmBox, labelFor, state } from './shared.js';

const read = (e) => (Number.isFinite(e.progress?.chap) ? e.progress.chap : -1);

const looks = new Map(); // cover key -> what it looks like; null: no picture
let looking = false;
/** Looks at the covers not looked at yet, then draws the list again with what they show. */
async function lookAtCovers() {
  if (looking) return;
  looking = true;
  const next = () => state.lib.entries.find((e) => typeof state.covers[e.img] === 'string' && !looks.has(e.img)); // (asked each time: more covers may arrive)
  let any = false;
  for (let e; (e = next()); any = true) {
    let look = null;
    try { look = await coverLook(new Blob([b64ToBytes(state.covers[e.img])])); } catch { /* not a picture */ }
    looks.set(e.img, look);
  }
  looking = false;
  if (any) renderDuplicates();
}

export function renderDuplicates() {
  const box = $('duplicates'), cards = () => [...box.querySelectorAll('.card')];
  if (!state.lib) return; // drawn once it is loaded
  // drawn again on every library change: the keyboard focus stays on its button, or here if that is gone
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  const byName = (a, b) => String(a[0].name).localeCompare(String(b[0].name));
  const groups = sameTitles(state.lib.entries).sort(byName), maybe = maybeSame(state.lib.entries, looks).sort((a, b) => byName(a.pair, b.pair));
  lookAtCovers();
  if (!groups.length && !maybe.length) { clear(box).append(h('p', { class: 'muted', text: 'No two series have the same title, nor nearly the same title or cover.' })); if (focused) box.focus(); return; }
  // why: two that may be the same (under two titles), and what says so
  const card = (g, why = '') => {
    const where = (e) => (g.some((x) => x !== e && x.siteId === e.siteId) ? `${e.siteId} / ${e.slug}` : e.siteId); // twice on one site: which one
    const key = (what, e) => (why ? `${what} ${e.id} of ${g.map((x) => x.id).join(' ')}` : `${what} ${e.id}`); // (one series can be in more than one pair)
    const keep = (e) => async (ev) => {
      const others = g.filter((x) => x !== e), best = Math.max(...others.map(read)), at = cards().indexOf(ev.currentTarget.closest('.card'));
      const gone = others.length > 1 ? `The other ${others.length} go` : `${why ? `“${others[0].name}”` : 'The one'} on ${where(others[0])} goes`;
      const chap = best > read(e) ? `goes on to chapter ${fmtChap(best)}, the furthest you read, and ` : '';
      // the list may have been drawn again behind the question: said above it, and the focus goes to the button that is there now
      const say = (text, cls = '') => { $('dupMsg').textContent = text; $('dupMsg').className = `small ${cls}`; };
      if (await confirmBox(`Keep “${e.name}” on ${where(e)}?`, `${gone} to the trash for 30 days. This one ${chap}keeps its own folder, tags, score and dates.`, 'Keep this one')) {
        say('One moment…');
        try {
          await send('keepOne', { id: e.id, shown: Object.fromEntries(g.map((x) => [x.id, x.name])) });
          await load();
          say(`“${e.name}” stays on ${where(e)}.`, 'ok-text');
        } catch (err) { say(err.message, 'err-text'); }
      }
      ([...box.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key('keep', e)) ?? cards()[Math.min(at, cards().length - 1)]?.querySelector('button') ?? box).focus();
    };
    return h('div', { class: 'card stack' },
      h('h2', { text: why || g[0].name }),
      ...g.map((e) => h('div', { class: 'dup-row' },
        h('div', { class: 'grow' },
          h('strong', { text: why ? e.name : where(e) }),
          h('span', { class: 'small muted', text: [why ? where(e) : null, labelFor('folder', e.folder), read(e) < 0 ? 'Not started' : `Read ${fmtChap(e.progress.chap)} / ${fmtChap(e.latest?.chap)}`, e.progress?.ts ? `last read ${ago(e.progress.ts)}` : null].filter(Boolean).join(' · ') })),
        h('button', { type: 'button', class: 'ghost', text: 'Details', dataset: { key: key('open', e) }, attrs: { 'aria-label': `Details of ${e.name} on ${where(e)}` }, on: { click: () => openEditor(e.id) } }),
        h('button', { type: 'button', text: 'Keep this one', dataset: { key: key('keep', e) }, attrs: { 'aria-label': `Keep ${e.name} on ${where(e)}` }, on: { click: keep(e) } }))));
  };
  clear(box).append(...groups.map((g) => card(g)), ...(maybe.length ? [h('p', { class: 'muted small', text: 'Maybe the same: look at both (Details) before you keep one.' })] : []),
    ...maybe.map(({ pair, title, cover }) => card(pair, `Nearly the same ${title && cover ? 'title and cover' : title ? 'title' : 'cover'}`)));
  if (focused) ([...box.querySelectorAll('[data-key]')].find((x) => x.dataset.key === focused) ?? box).focus();
}
