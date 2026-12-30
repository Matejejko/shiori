// Settings → Sites: every site you have series on, whether it works (this device's view), and for a
// built-in site the domain it is used on, with Switch when it moved (see lib/sitehealth.js).
import { h, clear, send, ago, api, coverUrl } from '../ui/dom.js';
import { FAIL_TEXT } from '../lib/sitehealth.js';
import { openMoveAll } from './move-all.js';
import { $ } from './shared.js';

// tone: the card's colour; pill: its status in a word or two
function status(s) {
  const since = s.since ? ` since ${ago(s.since)}` : '';
  if (s.state === 'ok' && s.canCheck) return { tone: 'ok', pill: 'Working', text: null };
  if (s.state === 'moved') return { tone: 'warn', pill: 'Moved', text: `Not working${since}: ${s.to} shows your series there. Switch to it below.` };
  if (s.state === 'gone') return { tone: 'err', pill: 'Not working', text: `Not working${since}: it ${FAIL_TEXT[s.fail?.kind] || 'fails'}.${s.builtIn ? ' No other domain of it found yet.' : ''}` };
  if (s.state === 'blocked') return { tone: 'idle', pill: 'Bot check', text: 'A bot check stops the checks for new chapters.' };
  if (s.state === 'layout') return { tone: 'warn', pill: 'Checks fail', text: `Checks fail${since}: it ${FAIL_TEXT[s.fail?.kind] || FAIL_TEXT.layout}.` };
  if (!s.canCheck) return { tone: 'idle', pill: 'No checks', text: 'Shiori can\'t check this site for new chapters.' };
  return { tone: 'idle', pill: 'Not checked', text: 'Not checked yet on this device.' };
}

/** The site's own icon (background: fetched once, kept a month), else its first letter. */
function logo(s) {
  const el = h('span', { class: 'site-logo', dataset: { site: s.siteId }, attrs: { 'aria-hidden': 'true' } });
  let hue = 0;
  for (const c of s.name) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  el.style.setProperty('--hue', hue);
  setLogo(el, s.icon, s.name);
  return el;
}
function setLogo(el, img, name) {
  if (img) clear(el).append(h('img', { src: coverUrl(`icon:${el.dataset.site}:${img.length}:${img.slice(-16)}`, img), attrs: { alt: '' } }));
  else el.textContent = (name.replace(/^www\./, '').match(/[a-z0-9]/i) || ['?'])[0].toUpperCase();
  el.classList.toggle('letter', !img);
}
api.runtime.onMessage.addListener((m) => {
  if (m && m.type === 'siteIcon') for (const el of document.querySelectorAll('.site-logo')) if (el.dataset.site === m.siteId) setLogo(el, m.img, '');
});

const says = new Map(); // siteId -> { text, cls, busy, ok }: a check under way, or how it failed (until a later one works). The cards are drawn again on every library change
export async function renderSites() {
  const box = $('sites');
  let list;
  try { list = await send('sites'); } catch (e) { clear(box).append(h('p', { class: 'err-text', text: e.message })); return; }
  if (!list.length) { clear(box).append(h('p', { class: 'muted', text: 'No series yet.' })); return; }
  // drawn again on every library change: a domain you picked and haven't switched to yet stays picked, and focused
  const picked = new Map([...box.querySelectorAll('select[data-key]')].map((x) => [x.dataset.key, x.value]));
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  clear(box).append(...list.map((s) => {
    const st = status(s);
    if (says.has(s.siteId) && !says.get(s.siteId).busy && says.get(s.siteId).ok !== s.ok) says.delete(s.siteId);
    const said = says.get(s.siteId);
    const msg = h('p', { class: `small ${said?.cls ?? ''}`, text: said?.text ?? '', attrs: { role: 'status' } });
    const run = (fn) => async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try { await fn(); says.delete(s.siteId); } catch (e) { says.set(s.siteId, { text: e.message, cls: 'err-text', ok: s.ok }); }
      const here = document.activeElement === document.body || document.activeElement?.dataset.key === b.dataset.key;
      await renderSites();
      if (here) {
        // the cards are new: the keyboard focus goes back to this card's button (or its domain list)
        const again = (k) => [...$('sites').querySelectorAll('[data-key]')].find((x) => x.dataset.key === k && !x.hidden);
        (again(b.dataset.key) || again(`domain\n${s.siteId}`))?.focus({ preventScroll: true });
      }
    };
    const check = s.canCheck || s.builtIn ? h('button', { type: 'button', class: 'ghost', text: 'Check now', dataset: { key: `check\n${s.siteId}` }, attrs: { disabled: !!said?.busy }, on: { click: run(async () => {
      says.set(s.siteId, { text: 'Checking… (a few seconds per series and domain)', cls: 'muted', busy: true });
      msg.textContent = says.get(s.siteId).text; msg.className = 'small muted';
      await send('checkSite', { siteId: s.siteId });
    }) } }) : null;
    const all = s.series > 1 ? h('button', { type: 'button', class: 'ghost', text: 'Move all…', dataset: { key: `move\n${s.siteId}` }, attrs: { 'aria-label': `Move all series from ${s.name}` }, on: { click: () => openMoveAll(s) } }) : null;
    let pick = null;
    if (s.builtIn && s.hosts.length > 1) {
      const sel = h('select', { attrs: { 'aria-label': `Domain ${s.name} is used on` }, dataset: { key: `domain\n${s.siteId}` } }, s.hosts.map((x) => h('option', { value: x, text: x, selected: x === s.host })));
      const sw = h('button', { type: 'button', text: 'Switch', attrs: { hidden: true }, dataset: { key: `switch\n${s.siteId}` }, on: { click: run(() => send('switchSite', { siteId: s.siteId, host: sel.value })) } });
      sel.addEventListener('change', () => { sw.hidden = sel.value === s.host; });
      if (s.hosts.includes(picked.get(sel.dataset.key))) { sel.value = picked.get(sel.dataset.key); sw.hidden = sel.value === s.host; }
      pick = h('div', { class: 'row tight' }, h('label', { class: 'small' }, 'Domain ', sel), sw);
    }
    return h('div', { class: `card site tone-${st.tone}` },
      h('div', { class: 'site-head' },
        logo(s),
        h('div', { class: 'grow' },
          h('h2', { text: s.name }),
          s.link ? h('a', { class: 'small site-link', href: s.link, target: '_blank', rel: 'noopener noreferrer', text: `${s.host} ↗`, title: `Open ${s.host} in a new tab` })
            : h('span', { class: 'small muted', text: s.host })),
        h('span', { class: `site-pill tone-${st.tone}`, text: st.pill })),
      h('div', { class: 'row tight' },
        h('span', { class: 'chip', text: `${s.series} series` }),
        s.failing ? h('span', { class: 'chip err-text', text: `${s.failing} failing` }) : null),
      st.text ? h('p', { class: 'small', text: st.text }) : null,
      h('p', { class: 'small muted', text: `Last check that worked: ${ago(s.ok)}. Box last showed there: ${ago(s.visit)}.` }),
      s.fail && s.state !== 'ok' ? h('p', { class: 'small muted', text: s.fail.error }) : null,
      h('div', { class: 'row tight site-foot' }, check, all, pick),
      msg);
  }));
  if (focused) [...box.querySelectorAll('[data-key]')].find((x) => x.dataset.key === focused && !x.hidden)?.focus();
}
