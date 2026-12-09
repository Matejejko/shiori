// Settings → Sites: every site you have series on, whether it works (this device's view), and for a
// built-in site the domain it is used on, with Switch when it moved (see lib/sitehealth.js).
import { h, clear, send, ago } from '../ui/dom.js';
import { $ } from './shared.js';

const KIND = {
  down: 'is not answering', moved: 'sends Shiori elsewhere (a "we moved" page or another site)',
  blocked: 'answers new-chapter checks with a bot check', missing: 'says your series are not there (404)',
  error: 'answers with an error', layout: 'shows no chapter list Shiori can read (its page changed?)',
};

function status(s) {
  const since = s.since ? ` since ${ago(s.since)}` : '';
  if (s.state === 'ok') return { cls: 'ok-text', text: 'Working' };
  if (s.state === 'moved') return { cls: 'warn-text', text: `Not working${since}: ${s.to} shows your series there. Switch to it below.` };
  if (s.state === 'gone') return { cls: 'err-text', text: `Not working${since}: it ${KIND[s.fail?.kind] || 'fails'}.${s.builtIn ? ' No other domain of it found yet.' : ''}` };
  if (s.state === 'blocked') return { cls: 'muted', text: 'Checks for new chapters are blocked by a bot check. Reading there in your browser still works.' };
  if (s.state === 'layout') return { cls: 'warn-text', text: `Checks fail${since}: it ${KIND[s.fail?.kind] || KIND.layout}.` };
  if (!s.canCheck && !s.builtIn) return { cls: 'muted', text: 'Shiori can\'t check this site for new chapters.' };
  return { cls: 'muted', text: 'Not checked yet on this device.' };
}

export async function renderSites() {
  const box = $('sites');
  let list;
  try { list = await send('sites'); } catch (e) { clear(box).append(h('p', { class: 'err-text', text: e.message })); return; }
  if (!list.length) { clear(box).append(h('p', { class: 'muted', text: 'No series yet.' })); return; }
  clear(box).append(...list.map((s) => {
    const st = status(s);
    const msg = h('p', { class: 'small', attrs: { role: 'status' } });
    const run = (fn) => async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try { await fn(); await renderSites(); } catch (e) { msg.textContent = e.message; msg.className = 'small err-text'; b.disabled = false; }
    };
    const check = s.canCheck || s.builtIn ? h('button', { type: 'button', class: 'ghost', text: 'Check now', on: { click: run(async () => {
      msg.textContent = 'Checking… (a few seconds per series and domain)'; msg.className = 'small muted';
      await send('checkSite', { siteId: s.siteId });
    }) } }) : null;
    let pick = null;
    if (s.builtIn && s.hosts.length > 1) {
      const sel = h('select', { attrs: { 'aria-label': `Domain ${s.name} is used on` } }, s.hosts.map((x) => h('option', { value: x, text: x, selected: x === s.host })));
      const sw = h('button', { type: 'button', text: 'Switch', attrs: { hidden: true }, on: { click: run(() => send('switchSite', { siteId: s.siteId, host: sel.value })) } });
      sel.addEventListener('change', () => { sw.hidden = sel.value === s.host; });
      pick = h('div', { class: 'row tight' }, h('label', { class: 'small' }, 'Domain ', sel), sw);
    }
    return h('div', { class: 'card stack site' },
      h('div', { class: 'row between' },
        h('h2', { text: s.name }),
        h('span', { class: 'small muted', text: `${s.series} series${s.failing ? ` · ${s.failing} failing` : ''}` })),
      h('p', { class: `small ${st.cls}`, text: st.text }),
      h('p', { class: 'small muted', text: `${s.builtIn ? `On ${s.host}. ` : ''}Last check that worked: ${ago(s.ok)}. Box last showed there: ${ago(s.visit)}.` }),
      s.fail && s.state !== 'ok' ? h('p', { class: 'small muted', text: s.fail.error }) : null,
      h('div', { class: 'row tight' }, check, pick),
      msg);
  }));
}
