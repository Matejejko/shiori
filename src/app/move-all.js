// Sites → Move all…: every series of a site to a new one, from one example address there. This page asks for them one
// by one (background moveAllStart, moveAllFind), so closing the window ends the search; nothing moves before Move.
import { h, clear, send } from '../ui/dom.js';
import { load } from './app.js';
import { $ } from './shared.js';

const dlg = $('moveAll'), form = $('moveAllForm'), list = $('moveAllList'), ok = form.querySelector('[type=submit]'), no = form.querySelector('.ghost');
const MISSES = 8; // that many not there, and no other found: the rest won't be either
const BAD = 3;    // that many in a row not answered as it should (down, HTTP 403 or 503, sent elsewhere): as release checks, no more now
let site = null;
let turn = 0;      // the search that counts: a new one, Stop or closing the window ends the one before
let busy = false;  // searching or moving
let ended = 0;     // when the search ended: Stop turns into Cancel, and a list appears, under your finger
const justEnded = () => performance.now() - ended < 600;
let found = null;  // the search's answers [{id, name, to | why}], null before one
const series = (n) => (n === 1 ? '1 series' : `${n} series`);
const say = (text, cls = '') => { $('moveAllMsg').textContent = text; $('moveAllMsg').className = `small ${cls}`; };
const now = (text) => { $('moveAllNow').textContent = text; $('moveAllNow').hidden = !text; }; // not read out: it changes every second
const ticked = () => new Set([...list.querySelectorAll('input:checked')].map((x) => x.value));

function buttons() {
  const n = found ? ticked().size : 0;
  ok.textContent = busy ? 'Looking…' : found?.some((x) => x.to) ? `Move ${series(n)}` : 'Find the others';
  if (busy || (found?.some((x) => x.to) && !n)) ok.setAttribute('aria-disabled', 'true'); else ok.removeAttribute('aria-disabled');
  no.textContent = busy ? 'Stop' : 'Cancel';
  form.url.readOnly = busy; // the list is of this address
}

export function openMoveAll(s) {
  site = s; turn++; busy = false; found = null;
  form.reset(); clear(list); say(''); now('');
  $('moveAllTitle').textContent = `Move all series from ${s.name}`;
  buttons();
  dlg.showModal();
  form.url.focus();
}

/** What the search found, up to where it got (after a move: what to look at). */
function show(text, cls, others = `Stay on ${site.name}`) {
  busy = false; ended = performance.now(); now('');
  const there = found.filter((x) => x.to), stay = found.filter((x) => !x.to);
  const seen = new Set(), twice = new Set(); // two series with one title, a novel and its comic: one page there
  for (const { to: { url } } of there) (seen.has(url) ? twice : seen).add(url);
  clear(list).append(...[
    there.length ? h('div', {}, h('h3', { text: `Found there: ${there.length}` }), h('ul', {}, there.map((x) => h('li', {}, h('label', { class: 'check' },
      h('input', { type: 'checkbox', value: x.id, checked: !twice.has(x.to.url) }), h('span', { class: 'grow' }, x.name, h('span', { class: 'small muted', text: twice.has(x.to.url) ? `${x.to.url} · found for two series of this title: tick the right one` : x.to.url }))))))) : null,
    stay.length ? h('div', {}, h('h3', { text: `${others}: ${stay.length}` }), h('ul', {}, stay.map((x) => h('li', {}, x.name, h('span', { class: 'small muted', text: x.why }))))) : null].filter(Boolean));
  say(text, cls);
  buttons();
}

async function search() {
  const mine = ++turn;
  busy = true; found = null; clear(list); say(''); now('Opening that page…'); buttons();
  try {
    const r = await send('moveAllStart', { siteId: site.siteId, url: form.url.value });
    if (mine !== turn) return;
    found = [];
    let misses = 0, there = 0, bad = 0;
    for (const [i, x] of r.series.entries()) {
      now(`Looking on ${r.name}: ${i + 1} of ${r.series.length}. ${there} found.`);
      const a = await send('moveAllFind', { id: x.id, siteId: r.siteId, like: r.like });
      if (mine !== turn) return; // stopped or closed meanwhile
      found.push({ ...x, ...a });
      if (a.to) there++; else if (a.miss) misses++;
      bad = a.bad ? bad + 1 : 0;
      const rest = r.series.length - found.length;
      if (a.stop || (bad >= BAD && rest)) return show(`${a.why}. ${rest ? `${series(rest)} not looked for. ` : ''}Try again later.`, 'err-text');
      if (misses >= MISSES && there <= 1 && rest) return show(`${r.name} has none of the first ${misses} others under such an address, so Shiori stopped looking. If the title in your example is one word, try one of several words.`, 'err-text');
    }
    show(there ? `Untick the ones that should stay.` : `None of them is on ${r.name} under such an address.`);
  } catch (e) {
    if (mine !== turn) return;
    if (found) show(e.message, 'err-text'); else { busy = false; now(''); say(e.message, 'err-text'); buttons(); form.url.focus(); }
  }
}

async function move() {
  const ids = ticked(), items = found.filter((x) => ids.has(x.id)).map(({ id, to }) => ({ id, to }));
  if (!items.length) return;
  busy = true; form.url.readOnly = true; no.disabled = true; ok.setAttribute('aria-disabled', 'true'); say('Moving…'); // (a moment: nothing to stop)
  try {
    const { moved, notes } = await send('moveMany', { items });
    found = notes.map(([id, why]) => ({ id, why, name: found.find((x) => x.id === id).name }));
    form.url.value = '';
    show(`${series(moved)} moved.`, notes.length ? '' : 'ok-text', 'Look at these');
    ended = 0; no.textContent = 'Close'; no.disabled = false; no.focus();
    await load();
  } catch (e) { busy = false; say(e.message, 'err-text'); buttons(); } finally { no.disabled = false; }
}

form.addEventListener('submit', (ev) => { ev.preventDefault(); if (busy || ok.getAttribute('aria-disabled')) return; if (found?.some((x) => x.to)) move(); else search(); });
form.url.addEventListener('input', () => { if (busy || !found) return; found = null; clear(list); say(''); buttons(); }); // another address: another search
list.addEventListener('change', buttons);
list.addEventListener('click', (ev) => { if (justEnded()) ev.preventDefault(); });
function stop() { // what was found so far can still move
  turn++;
  if (found) show(`Stopped. ${found.length} looked for.`); else { busy = false; now(''); buttons(); }
}
no.addEventListener('click', () => { if (busy) stop(); else if (!justEnded()) dlg.close(); });
dlg.addEventListener('cancel', (ev) => { // Escape: as the button, and nothing while they move
  if (!busy && !justEnded()) return;
  ev.preventDefault();
  if (busy && !no.disabled) stop();
});
dlg.addEventListener('close', () => {
  turn++; busy = false;
  // the cards were drawn again behind the window: back to this site's button, if it still has one
  ([...$('sites').querySelectorAll('[data-key]')].find((x) => x.dataset.key === `move\n${site.siteId}`) ?? $('sites')).focus();
});
