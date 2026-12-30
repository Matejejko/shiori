// Notices about what a sync or import changed that you may not expect (top right, in your accent
// colour). Each stays until you press × (keep the change) or its fix. Text only, never HTML.
import { api, h, send, fmtChap } from './dom.js';
import { FAIL_TEXT } from '../lib/sitehealth.js';

const days = (since) => { const n = Math.floor((Date.now() - since) / 86400e3); return n === 1 ? 'a day' : `${n} days`; };

function noticeText(n) {
  if (n.kind === 'update') return { title: `Shiori ${n.version} is out`, body: `You have ${api.runtime.getManifest().version}. Put its files in the same folder, replacing the old ones, then press ↻ on Shiori in your browser's extensions page. Another folder would start an empty library.`, fix: 'Open the download page' };
  if (n.kind === 'backup') return { title: 'Back up your library', body: 'Without sync, your series are only in this browser, and removing Shiori deletes them. Export a backup file now and then, or set up sync.', fix: 'Open Import / Export', page: 'io' };
  if (n.kind === 'quiet') return { title: `${n.name}: checks for new chapters fail`, body: `None has worked for ${days(n.since)}: the site ${FAIL_TEXT[n.why] || 'fails'}. Until one does, new chapters of your ${n.series} series there don't show.${n.why === 'blocked' && n.tab ? ' Open the site in a tab: Shiori then checks through it.' : ''} × hides this: you are told again only if it works and then fails again.`, fix: 'Open Sites', page: 'sites' };
  if (n.kind === 'sync') return { title: 'Sync does not work', body: `It has failed for ${days(n.since)}, so what you read here may not reach your other computers, nor theirs this one. ${n.error}`, fix: 'Open Sync settings', page: 'settings' };
  if (n.kind === 'hiatus') {
    const list = n.series.slice(0, 5).map((s) => `${s.name}: ch ${fmtChap(s.chap)}, you are on ${fmtChap(s.from)}`), more = n.series.length - list.length;
    return { title: n.series.length === 1 ? `New chapters of a series in ${n.folder}` : `New chapters of ${n.series.length} series in ${n.folder}`, body: `${list.join(' · ')}${more ? ` · and ${more} more` : ''}. × leaves ${n.series.length === 1 ? 'it' : 'them'} in ${n.folder}.`, fix: `Move ${n.series.length === 1 ? '' : 'all '}to ${n.to}` };
  }
  if (n.kind === 'moved') {
    const why = n.why === 'moved' ? 'sends you elsewhere' : 'is not answering';
    return { title: `${n.name} moved?`, body: `${n.from} ${why}. ${n.to} works: it showed ${n.checked} of ${n.of} of your series there.`, fix: `Switch to ${n.to}` };
  }
  if (n.kind === 'skipped') { // a skip the box could not ask about (it asks on the page), or one from before a Move or Restore
    const was = typeof n.from === 'number' ? `you are on ch ${fmtChap(n.from)}` : 'you have not started it';
    const how = n.why === 'move' ? `You opened it on this site before you moved the series here (${was}): maybe only a look.`
      : n.why === 'restore' ? `You opened it while the series was in the trash (${was}): maybe only a look.`
      : `You read it ahead of where you are (${was}), and Shiori could not ask you on the page: the reading box is off, or this site doesn't let Shiori show it.`;
    return { title: `${n.name}: ch ${fmtChap(n.chap)} not saved`, body: `${how} Save it if you read it; × leaves it unsaved.`, fix: `Save ch ${fmtChap(n.chap)}` };
  }
  if (n.kind === 'restored') return { title: 'A deleted series came back', body: `${n.name}: restored by a backup imported on another device.`, fix: 'Delete it again' };
  const was = n.from === null || n.from === undefined ? 'not started' : `ch ${fmtChap(n.from)}`;
  return { title: 'Older progress came back', body: `${n.name}: now chapter ${fmtChap(n.to)}, from a copy older than its pin (was ${was}).`, fix: `Set back to ch ${fmtChap(n.from ?? 0)}` };
}

/** A fix that is a page of the library: on the library page, switch to it; from the popup, open the library on it. */
function openPage(tab) {
  if (document.getElementById(`tab-${tab}`)) return import('../app/app.js').then((m) => m.showTab(tab));
  try { localStorage.setItem('shiori.tab', tab); } catch { /* ignore */ } // the library opens on the tab it showed last
  api.tabs.create({ url: api.runtime.getURL('src/app/app.html') }).then(() => window.close()); // closing first can drop the new tab
}

let shown = null; // the list on screen: every library change redraws the page, and the same notices must not be read out again
const refused = new Map(); // nid -> why its fix was refused (the background keeps the notice): said until it goes
export async function renderNotices() {
  let box = document.getElementById('notices');
  if (!box) { box = h('div', { id: 'notices', attrs: { 'aria-live': 'polite' } }); document.body.append(box); shown = null; }
  let list = [];
  try { list = await send('notices'); } catch { /* background not reachable: nothing to show */ }
  const key = JSON.stringify(list);
  if (key === shown) return;
  shown = key;
  const at = document.activeElement, had = box.contains(at) ? [at.closest('.notice')?.dataset.nid, at.classList.contains('x')] : null;
  box.replaceChildren(...list.map((n) => {
    const t = noticeText(n);
    const act = (a) => async (ev) => {
      if (ev.detail > 1) return; // the second press of a double click: the next notice has slid under it
      for (const b of ev.currentTarget.closest('.notice').querySelectorAll('button')) b.disabled = true;
      await send('notice', { nid: n.nid, act: a }).catch((e) => refused.set(n.nid, e.message));
      if (a === 'fix' && t.page) openPage(t.page);
      shown = null; // its buttons are disabled: draw it again even if it is still there
      await renderNotices();
      // by keyboard: on to the next notice, not to its button (Enter held down would press it)
      if (ev.detail === 0 && document.activeElement === document.body) box.firstElementChild?.focus({ preventScroll: true });
    };
    return h('div', { class: 'notice', dataset: { nid: n.nid }, attrs: { role: 'status', tabindex: '-1' } },
      h('div', { class: 'grow' },
        h('strong', { text: t.title }),
        h('p', { class: 'small', text: t.body }),
        refused.has(n.nid) ? h('p', { class: 'small err-text', text: refused.get(n.nid) }) : null,
        h('button', { type: 'button', text: t.fix, on: { click: act('fix') } })),
      h('button', { type: 'button', class: 'x', text: '×', attrs: { 'aria-label': 'Dismiss this notice' }, on: { click: act('dismiss') } }));
  }));
  // the keyboard focus stays on its button when another notice comes or goes
  if (had) [...box.children].find((n) => n.dataset.nid === had[0])?.querySelector(had[1] ? '.x' : 'button')?.focus({ preventScroll: true });
}
