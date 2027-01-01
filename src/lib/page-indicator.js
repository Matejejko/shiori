// The reading indicator on manga pages (bottom right or left). The background injects
// renderPageIndicator(info) into the tab with scripting.executeScript, so the function must be
// self-contained: no imports, no outside variables. It runs in the extension's isolated world,
// renders into a closed shadow root (the page can't restyle its inside, though it can hide or cover the box, which
// sits in the page's DOM). In Firefox a page can still get at that inside, and read it: event.originalTarget (in 128 also
// caretPositionFromPoint()) hands it out. So nothing here acts on an event a script made (isTrusted). It
// sets text only (never HTML). Its actions — Pin (with name, folder, starting chapter), Edit (folder,
// chapter) and Save ch N — only ask the background, which acts on this tab's own page.

/**
 * Accent colours for all of Shiori (Settings). '' = Shiori's orange (#c2410c, brighter #f97316 in
 * dark mode); the others are dark enough for white text on them (contrast ≥ 4.5:1) in both themes.
 */
export const ACCENTS = [['Orange', ''], ['Burgundy', '#7a1f33'], ['Pink', '#be185d'], ['Purple', '#7c3aed'], ['Blue', '#2563eb'], ['Teal', '#0f766e'], ['Green', '#15803d']];
/** The saved accent if it is still one of ACCENTS (the old Red, or anything else, means Shiori's orange ''). */
export const accentOf = (cfg) => (ACCENTS.some(([, hex]) => hex && hex === cfg?.accent) ? cfg.accent : '');
/** Shiori's orange, the accent '' (base.css has the same values as CSS tokens; a test keeps them equal). */
export const DEFAULT_ACCENT = { light: '#c2410c', dark: '#f97316', darkInk: '#1b1209' };

/**
 * @param {null | {url?:string, hide?:boolean, state:'pinned'|'seen'|'new', read:number|null, latest?:number|null,
 *   here:number|null, go?:{kind:'next'|'start'|'continue'|'resume'|'done', chap:number, url?:string}, theme?:'auto'|'light'|'dark',
 *   accent?:string, defaultAccent?:object, held?:{chap:number, known:number|null, declined?:boolean, undone?:boolean}, folders?:[number, string][], folder?:number,
 *   pinFolder?:number, folderName?:string, moveTo?:{folder:number, name:string}, caughtUp?:boolean,
 *   nextUp?:{name:string, chap:number|null, url:string}, boxMode?:'compact'|'full', boxSide?:'right'|'left', key?:string,
 *   finish?:{folder:number, ts:number}} info
 *   finish: the series was finished before (ts) and is not in that folder now: moving it there asks keep / today.
 *   null or hide: remove the box. url: the page this is for (nothing happens on another page).
 */
export function renderPageIndicator(info) {
  // its own property only: an element of the page with that id or name is a global too, and its children `host` and
  // `root` would be the box, open for the page to read and press
  const st = Object.hasOwn(globalThis, '__shioriIndicator') ? globalThis.__shioriIndicator : (globalThis.__shioriIndicator = {});
  const SHRINK_MS = 4000;
  // ("/#/manga/x/5": there the # says which page it is, as in lib/shapes.js dropHash)
  const bare = (a) => (/^https?:\/\/[^/?#]+\/(?:index\.\w{2,5})?#!?\//i.test(a) ? a : a.split('#')[0]);
  const page = bare(location.href);
  // a slow render for the page before an in-page navigation must not land on this one
  if (info && typeof info.url === 'string' && bare(info.url) !== page) return;
  if (!info || info.hide) { st.form = null; st.sig = null; if (st.host) st.host.remove(); return; }
  if (st.form && ((st.form.key || st.form.page) !== (info.key || page) || !st.host || !st.host.isConnected)) st.form = null;
  if (st.form) { st.later = info; return; } // you are filling in the pin/edit form: a refresh must not wipe it
  st.later = null;
  if (st.page !== page) { st.page = page; st.open = false; st.openBy = null; st.small = false; st.nudged = false; st.armed = true; clearTimeout(st.shrinkT); } // a new page starts closed
  // a site's in-page navigation (to its main page, say) must not leave the box behind, even when
  // the background missed it (it sleeps after ~30 s idle): the box removes itself once the address
  // changes; the background shows a new one where it belongs
  // after Shiori is reloaded or updated, this box's buttons are dead (the new Shiori draws its own): it goes
  const orphan = () => { let id; try { id = chrome.runtime && chrome.runtime.id; } catch { /* context gone */ } return !id; };
  if (!st.watch) st.watch = setInterval(() => {
    if (orphan()) { clearInterval(st.watch); if (st.host) st.host.remove(); return; }
    if (st.host && st.host.isConnected && !st.form && bare(location.href) !== st.page) { st.sig = null; st.host.remove(); }
  }, 700);
  // nothing changed since the last draw: leave the box alone (no flicker, an open tab stays open)
  const sig = JSON.stringify(info);
  if (st.sig === sig && st.host && st.host.isConnected) return;
  st.sig = sig;
  if (!st.host || !st.host.isConnected) {
    // Firefox, after Shiori was updated: the old one's box is still here, dead, its timer gone with it (only an extension
    // can look into a closed root there; in Chrome the old box removes itself, see orphan)
    for (const n of [...document.documentElement.children]) if (n.openOrClosedShadowRoot?.querySelector('style')?.textContent.includes('@keyframes shiori-in')) n.remove();
    st.host = document.createElement('div');
    st.root = st.host.attachShadow({ mode: 'closed' });
    document.documentElement.append(st.host);
  }
  // values can arrive as undefined instead of null (the injection serializes args): treat both as "none"
  const has = (v) => typeof v === 'number' && Number.isFinite(v);
  // text is drawn from an attribute by CSS (::before), not as text nodes: window.find() searches closed
  // shadow roots, so a page could read your series, folders and next series letter by letter
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.dataset.t = text; return n; };
  const say = (n, text) => { n.dataset.t = text; };
  const textOf = (n, sep = '') => [...n.querySelectorAll('[data-t]')].map((x) => x.dataset.t).join(sep);
  const ch = (n) => String(n);
  const http = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

  // your look (Settings). "Follow the system" follows the page you read on: most readers are dark
  const hex = (v) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : null);
  const accent = hex(info.accent);
  const def = info.defaultAccent || {}; // DEFAULT_ACCENT, passed in (this function can't import)
  const pageDark = () => {
    for (const n of [document.body, document.documentElement]) {
      if (!n) continue;
      const c = (/rgba?\(([^)]*)\)/.exec(getComputedStyle(n).backgroundColor) || [])[1];
      if (!c) continue;
      const [r, g, b, a = 1] = c.split(/[\s,/]+/).filter(Boolean).map(Number);
      if (a === 0) continue; // transparent: look further out
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
    }
    return matchMedia('(prefers-color-scheme: dark)').matches;
  };
  const dark = info.theme === 'dark' || (info.theme !== 'light' && pageDark());
  const side = info.boxSide === 'left' ? 'left' : 'right', other = side === 'left' ? 'right' : 'left';
  const ac = accent || hex(dark ? def.dark : def.light);
  const style = el('style');
  style.textContent = `
    /* !important here wins over the page's own styles for the box: with letter-spacing and the like it could
       tell from the box's size which series "Next: …" names */
    :host { all: initial !important; direction: ltr !important; } /* (all leaves out the direction) */
    [data-t]::before { content: attr(data-t); }
    .box, .tab { color-scheme: ${dark ? 'dark' : 'light'};
      ${dark ? '--bg: #22201d; --ink: #ece8e1; --ink2: #a39d93; --line: #37332e; --hover: rgba(255,255,255,.08); --shadow: rgba(0,0,0,.5);'
    : '--bg: #fbf7f1; --ink: #2a2118; --ink2: #6e604f; --line: #e2d6c6; --hover: rgba(42,33,24,.07); --shadow: rgba(42,33,24,.2);'}
      --ac: ${ac}; --acink: ${accent || !dark ? '#fff' : hex(def.darkInk)};
      /* the ribbon and focus ring: a chosen dark accent is lifted to show on the dark box */
      --acmark: ${dark && accent ? `color-mix(in srgb, ${accent} 55%, #ece8e1)` : 'var(--ac)'};
      /* 12px on phones (and below 900px wide); bigger screens below. Generic families only: the page's own
         fonts apply in here too, and one named "Segoe UI" per character would learn the names the box draws */
      font: 500 12px/1.3 system-ui, sans-serif;
      position: fixed; bottom: 6em; z-index: 2147483647; background: var(--bg); color: var(--ink);
      border: 1px solid var(--line); box-shadow: 0 .4em 1.6em var(--shadow); }
    .anim { animation: shiori-in .15s ease-out; }
    /* bigger screens, bigger box and tab (and, in em, further from the corner): ~12.6px on a laptop
       (1366 wide), ~17px at 1920, ~18px at 2048 (a 27" at 125% scaling), at most 21px. Monitors are read
       from further away than laptops, so this grows faster than the screen */
    @media (min-width: 900px) { .box, .tab { font-size: clamp(12px, calc(0.79vw + 1.8px), 21px); } }
    @keyframes shiori-in { from { opacity: 0; transform: translateY(.3em); } }
    @media (prefers-reduced-motion: reduce) { .anim { animation: none; } }
    .box { ${side}: 1.2em; position: fixed; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: .5em .6em; padding: .6em .55em .65em .7em; width: max-content; max-width: min(17em, calc(100vw - 2.4em));
      border-radius: .9em; box-sizing: border-box; }
    .tab { ${side}: 0; border-${side}: 0; border-radius: ${side === 'right' ? '.8em 0 0 .8em' : '0 .8em .8em 0'};
      display: flex; flex-direction: column; align-items: center; gap: .35em; padding: .55em .45em; }
    .box.next { width: 17em; } /* the same size whatever the name (see :host) */
    .next [data-act=nextup] { width: 100%; box-sizing: border-box; text-align: center; }
    .open-tab { all: unset; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: .3em; position: relative; padding: .1em .2em; border-radius: .4em; }
    .open-tab .num { font-weight: 700; font-size: .9em; font-variant-numeric: tabular-nums; }
    .go { all: unset; cursor: pointer; display: grid; place-items: center; width: 1.9em; height: 1.9em; border-radius: .5em; background: var(--ac); color: var(--acink); font-weight: 700; }
    .dot { position: absolute; top: -.15em; ${other}: -.15em; width: .55em; height: .55em; border-radius: 50%; background: #f59e0b; box-shadow: 0 0 0 2px var(--bg); }
    .mark { width: .75em; height: 1.2em; margin-top: .1em; background: var(--acmark); clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 75%, 0 100%); flex: none; }
    .acts-row { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: .4em; }
    .mark.dim { opacity: .45; }
    .txt { display: flex; flex-direction: column; min-width: 0; }
    .lbl { font-size: .82em; color: var(--ink2); }
    .nm { font-size: .82em; font-weight: 650; max-width: 20em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .main { font-weight: 650; overflow-wrap: anywhere; }
    .of { font-weight: 500; color: var(--ink2); }
    .new { display: inline-block; margin-${'left'}: .4em; padding: 0 .45em; border-radius: 1em; background: var(--ac); color: var(--acink); font-size: .8em; font-weight: 700; vertical-align: .1em; }
    .btn { all: unset; cursor: pointer; padding: .4em .65em; border-radius: .55em; background: var(--ac); color: var(--acink); font-weight: 650; white-space: nowrap; max-width: 18em; overflow: hidden; text-overflow: ellipsis; }
    .done { padding: .45em .75em; border-radius: .6em; color: var(--ink2); box-shadow: inset 0 0 0 1px var(--line); font-weight: 650; white-space: nowrap; }
    .btn.ghost { background: transparent; color: var(--ink); box-shadow: inset 0 0 0 1px var(--line); }
    .btn:focus-visible, .x:focus-visible, .go:focus-visible, .open-tab:focus-visible { outline: 2px solid var(--acmark); outline-offset: 2px; }
    .x { all: unset; cursor: pointer; width: 1.7em; height: 1.7em; display: grid; place-items: center; border-radius: .45em; color: var(--ink2); font-size: 1.15em; }
    .x:hover, .btn.ghost:hover, .open-tab:hover { background: var(--hover); }
    .box.open { display: flex; flex-direction: column; align-items: stretch; gap: .7em; width: 19em; max-width: calc(100vw - 2.4em); padding: .8em; }
    .head { display: flex; align-items: center; gap: .75em; }
    .title { font-weight: 650; flex: 1; }
    .f { display: flex; flex-direction: column; gap: .25em; font-size: .85em; color: var(--ink2); min-width: 0; }
    .f input, .f select { font: inherit; font-size: 1.15em; color: var(--ink); background: var(--bg);
      border: 1px solid var(--line); border-radius: .6em; padding: .45em .6em; min-width: 0; width: 100%; box-sizing: border-box; }
    .f input:focus-visible, .f select:focus-visible { outline: 2px solid var(--acmark); outline-offset: 0; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: .6em; }
    .acts { display: flex; justify-content: flex-end; gap: .6em; }
    .btn:disabled { opacity: .6; cursor: default; }
    /* narrow screens: the box wraps; × stays in its top corner instead of on a line of its own */
`;

  // b.press (seen by this script only, not by the page): the button's work, for this box's own use
  const button = (text, cls, act, onClick) => { const b = el('button', cls, text); b.type = 'button'; b.dataset.act = act; b.press = (e) => { st.mouse = e?.detail > 0; if (!b.disabled) onClick(e); }; b.addEventListener('click', (e) => { if (e.isTrusted && e.detail < 2) b.press(e); }); /* (a double click: the box may be redrawn by the second, another button under it) */ return b; };
  const link = (text, cls, act, url) => {
    const a = el('a', cls, text); a.href = url; a.dataset.act = act;
    a.addEventListener('click', (e) => { if (e.detail > 1) e.preventDefault(); }); // (as above)
    if (act === 'continue' || act === 'next') a.addEventListener('click', (e) => { if (e.detail > 1) return; if (panel) { e.preventDefault(); viaReader(); } });
    return a;
  };
  // the site's own chapter list (its reader asks the site for the chapters around this one, every group):
  // open it and pick the first chapter after this one; the site goes there. Else the series page.
  async function viaReader() {
    if (!visible()) return;
    const items = () => [...document.querySelectorAll(panel.item)];
    const opener = document.querySelector(panel.open);
    if (opener && !items().length) opener.click();
    for (let i = 0; i < 40 && !items().length; i++) await new Promise((r) => setTimeout(r, 100));
    let best = null;
    for (const it of items()) {
      const m = /(\d+(?:\.\d+)?)/.exec(it.querySelector(panel.num)?.textContent || '');
      const n = m ? Number(m[1]) : NaN;
      if (n > info.here && (!best || n < best.n)) best = { n, it };
    }
    if (best) best.it.click(); else location.href = go.url;
  }
  // act only while the box can be seen (a page could make it invisible over bait)
  const visible = () => {
    if (!st.host.isConnected || (st.host.checkVisibility && !st.host.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) return false;
    // the page has no business cutting, filtering or blending Shiori's own element (a filter on <html>, Dark
    // Reader's, is not on it)
    const hs = getComputedStyle(st.host);
    if (hs.clipPath !== 'none' || (hs.maskImage || hs.webkitMaskImage || 'none') !== 'none' || hs.filter !== 'none' || hs.mixBlendMode !== 'normal') return false;
    let o = 1;
    for (let n = st.host; n && n.nodeType === 1; n = n.parentElement) {
      const s = getComputedStyle(n);
      o *= Number(s.opacity);
      for (const m of String(s.filter).matchAll(/opacity\(([\d.]+)(%?)\)/g)) o *= Number(m[1]) / (m[2] ? 100 : 1); // filter: opacity() fades it too
    }
    return o >= 0.5;
  };
  // send to the background; the button says how it went (the box itself is redrawn by the background)
  const ask = (b, msg, busy, failed) => {
    if (orphan()) { clearInterval(st.watch); st.host.remove(); return Promise.resolve(false); } // Shiori was reloaded: reload the page
    if (!visible()) { say(b, 'Hidden by the page'); return Promise.resolve(false); } // shortcut: overlays above the box are not detected
    say(b, busy); b.disabled = true;
    return chrome.runtime.sendMessage(msg).then((r) => { if (!r || !r.ok) { say(b, (r && r.error) || failed); b.disabled = false; } return !!(r && r.ok); }, () => { say(b, failed); b.disabled = false; return false; });
  };
  const rereading = has(info.here) && has(info.read) && info.here < info.read;
  const held = info.held && has(info.held.chap) ? info.held : null;
  const asking = held && !held.declined; // a skip waiting for your Save / No (after No: only Save, in the small tab)
  const folders = Array.isArray(info.folders) ? info.folders.filter((f) => Array.isArray(f) && Number.isInteger(f[0])) : [];
  const pinned = info.state === 'pinned';
  const saved = pinned && (!has(info.here) || (has(info.read) && info.read >= info.here));
  const nextUp = info.caughtUp && info.nextUp && http(info.nextUp.url) ? info.nextUp : null;
  const moveTo = pinned && info.moveTo && Number.isInteger(info.moveTo.folder) ? info.moveTo : null;
  // the main button (background: tracker pageAction): chapter page → the next chapter (also when
  // re-reading); series page → Start / Continue / Continue from your last chapter / "Newest read"
  const go = !held && info.go && has(info.go.chap) && (info.go.kind === 'done' || http(info.go.url)) ? info.go : null;
  const canContinue = !!(go && go.url);
  // a reader that lists every group's chapters (comix): "next" through it, where the page has no address for it
  const panel = go && go.kind === 'list' && info.readerList && typeof info.readerList.open === 'string' && document.querySelector(info.readerList.open) ? info.readerList : null;
  const continueText = go ? { next: `Next ch ${ch(go.chap)}`, list: panel ? 'Next chapter (other group)' : 'More on the series page', start: `Start reading ch ${ch(go.chap)}`, continue: `Continue ch ${ch(go.chap)}`, resume: `Continue from ch ${ch(go.chap)}`, done: 'Newest read ✓' }[go.kind] || '' : '';

  function summary() {
    const txt = el('div', 'txt');
    txt.setAttribute('role', 'status');
    const main = el('div', 'main');
    const f = typeof info.folderName === 'string' && info.folderName ? info.folderName : 'Shiori'; // where the series is
    // which series Shiori matched this page to (mirrors and renamed addresses: worth seeing)
    if (pinned && typeof info.name === 'string' && info.name) { const n = el('div', 'nm', info.name); n.title = info.name; txt.append(n); }
    if (pinned && held) {
      // a skip (more than one chapter past your progress), or a read you took back: saved only if you say so
      txt.append(el('div', 'lbl', `${f} · not saved`));
      main.append(el('span', '', `Chapter ${ch(held.chap)}`), el('span', 'of', has(held.known) ? ` · you were on ${ch(held.known)}` : ' · not started yet'));
    } else if (pinned && rereading) {
      txt.append(el('div', 'lbl', `${f} · re-reading`));
      main.append(el('span', '', `Chapter ${ch(info.here)}`), el('span', 'of', ` · read up to ${ch(info.read)}`));
    } else if (pinned) {
      // on a chapter page the read is saved once the page has been open a few seconds
      txt.append(el('div', 'lbl', !has(info.here) && !has(info.read) ? f : `${f} · ${!has(info.here) ? 'read up to' : info.caughtUp ? 'caught up ✓' : saved ? 'saved' : 'reading'}`));
      const at = has(info.here) ? info.here : info.read;
      main.append(el('span', '', has(at) ? `Chapter ${ch(at)}` : 'Not started'));
      if (has(at) && has(info.latest) && info.latest > at) main.append(el('span', 'of', ` of ${ch(info.latest)}`));
      // on the series page: how many new chapters are out
      const fresh = has(info.read) && has(info.latest) ? Math.floor(info.latest - info.read) : 0; // whole chapters (no "+0.5")
      if (!has(info.here) && fresh >= 1) main.append(el('span', 'new', `+${fresh}`));
    } else {
      txt.append(el('div', 'lbl', 'Shiori · not pinned'));
      main.append(el('span', '', has(info.read) ? `Read up to ch ${ch(info.read)}` : has(info.here) ? `Chapter ${ch(info.here)}` : 'Not started'));
    }
    txt.append(main);
    return txt;
  }
  const mark = () => el('span', saved || !pinned ? 'mark' : 'mark dim'); // dim = this chapter is not saved yet

  // the bigger box: pin with a name, folder and starting chapter, or change a pinned series' folder
  // and chapter. A refresh from the background while it is open does not wipe what you typed.
  function form(kind) {
    const box = el('div', 'box open');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', kind === 'pin' ? 'Pin this series to Shiori' : 'Change this series in Shiori');
    const head = el('div', 'head');
    const open = st.form; // the page and series this form is for (sent along: the background checks it)
    const field = (label, input) => { const l = el('label', 'f'); l.append(el('span', '', label), input); return l; };
    const folder = el('select');
    folder.name = 'folder';
    const current = kind === 'pin' ? info.pinFolder : info.folder;
    for (const [n, name] of folders) { const o = el('option'); o.textContent = String(name); /* (option text is not searchable) */ o.value = String(n); o.selected = n === current; folder.append(o); }
    // a field's value or placeholder can be searched by the page (window.find), a label can't: the field holds only
    // the page's own chapter, yours is named in the label, and the field left empty keeps it (Pin: starts there)
    const chap = el('input');
    chap.name = 'chap'; chap.type = 'number'; chap.min = '0'; chap.step = 'any';
    chap.addEventListener('beforeinput', (ev) => { // "10,5" is 10.5, not 105 (as in ui/dom.js)
      const t = ev.data?.replace(/,(?!\d{3})/, '.');
      if (t && t !== ev.data && document.execCommand('insertText', false, t)) ev.preventDefault();
    });
    const yours = kind === 'pin' ? Math.max(...[info.here, info.read].filter(has)) : has(info.read) ? info.read : -Infinity;
    const own = kind === 'pin' && has(info.here) && info.here === yours;
    chap.value = own ? String(yours) : '';
    const named = !own && Number.isFinite(yours);
    const name = el('input');
    name.name = 'name'; name.type = 'text'; name.maxLength = 300;
    const row = el('div', 'two');
    const chapLabel = kind === 'pin' ? `Start at chapter (${named ? ch(yours) : 'not started'} if empty)` : `Read up to chapter (${named ? `now ${ch(yours)}` : 'not started'})`;
    row.append(field('Folder', folder), field(chapLabel, chap));
    const acts = el('div', 'acts');
    // back to the small box, with what the background sent meanwhile; focus back on Pin / Edit
    const cancel = button('Cancel', 'btn ghost', 'cancel', () => { st.form = null; st.sig = null; st.focusNext = kind; if (st.later) renderPageIndicator(st.later); else draw(); });
    const x = button('×', 'x', 'close', () => cancel.press());
    x.setAttribute('aria-label', 'Close this form');
    head.append(el('span', 'mark'), el('div', 'title', kind === 'pin' ? 'Pin to Shiori' : 'Change in Shiori'), x);
    // only what you changed is sent: your progress can move on (the 5-s save) while this is open
    const chap0 = chap.value, folder0 = folder.value;
    // b: the button that says how it went; finish: your answer to "finished before" ('keep' | 'today')
    const submit = async (b, finish) => {
      const c = chap.value.trim() === '' ? null : Number(chap.value);
      const changed = chap.value !== chap0;
      const msg = kind === 'pin'
        ? { type: 'pinFromPage', url: open.page, name: name.value.trim(), folder: Number(folder.value), chap: changed ? c : undefined }
        : { type: 'editFromPage', url: open.page, folder: folder.value !== folder0 ? Number(folder.value) : undefined, chap: changed ? c : undefined, finish };
      if (await ask(b, msg, kind === 'pin' ? 'Pinning…' : 'Saving…', kind === 'pin' ? 'Pin failed' : 'Save failed')) {
        st.form = null; st.sig = null; st.focusNext = 'edit'; say(b, kind === 'pin' ? 'Pinned ✓' : 'Saved ✓'); // the background redraws the box
        clearTimeout(st.shrinkT); st.shrinkT = setTimeout(() => st.shrink && st.shrink(), SHRINK_MS); // then back to the small tab
      }
    };
    const finished = kind === 'edit' && info.finish && has(info.finish.ts) && Number.isInteger(info.finish.folder) ? info.finish : null;
    let asking = false;
    const ok = button(kind === 'pin' ? 'Pin' : 'Save', 'btn', 'submit', () => {
      if (asking) return; // the question below is open (Enter in the chapter field)
      if (!chap.checkValidity()) { chap.reportValidity(); return; } // "1-2" or -3: say so, don't guess
      if (finished && folder.value !== folder0 && Number(folder.value) === finished.folder) {
        // finished before: keep that date or use today (the library's series window asks the same)
        asking = true;
        const keep = button('Keep date', 'btn ghost', 'keepend', () => submit(keep, 'keep'));
        const today = button('Use today', 'btn', 'newend', () => submit(today, 'today'));
        acts.before(el('div', 'lbl', `Finished before, on ${new Date(finished.ts).toLocaleDateString()}. Keep that date?`));
        acts.replaceChildren(cancel, keep, today);
        keep.focus();
        return;
      }
      submit(ok);
    });
    acts.append(cancel, ok);
    if (kind === 'pin') box.append(head, field('Name (from the page if empty)', name), row, acts); else box.append(head, row, acts);
    box.addEventListener('keydown', (e) => { if (!e.isTrusted) return; if (e.key === 'Escape') { e.preventDefault(); cancel.press(); } else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.isComposing) { e.preventDefault(); ok.press(); } });
    setTimeout(() => (kind === 'pin' ? name : folder).focus(), 0);
    return box;
  }

  // the full box: where you are and what you can do
  function full() {
    const box = el('div', 'box');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Shiori');
    box.append(mark(), summary());
    const acts = el('div', 'acts-row'); // the buttons, on a row under the text (the box grows up, not sideways)
    if (canContinue) acts.append(link(continueText, pinned ? 'btn' : 'btn ghost', 'continue', go.url));
    else if (go && go.kind === 'done') { const d = el('span', 'done', continueText); d.title = `Chapter ${ch(go.chap)} is the newest Shiori knows`; acts.append(d); }
    // the 5-s save of this chapter can be taken back while you are on the page (a peek is not a read)
    if (pinned && !held && saved && has(info.here) && info.undo && has(info.undo.chap)) {
      const b = button('Undo', 'btn ghost', 'undo', () => ask(b, { type: 'undoRead', url: page }, 'Undoing…', 'Undo failed'));
      b.title = `Not read: back to chapter ${ch(info.undo.chap)}`;
      acts.append(b);
    }
    if (pinned && held) {
      const b = button(`Save ch ${ch(held.chap)}`, 'btn', 'confirm', () => ask(b, { type: 'confirmRead', url: page }, 'Saving…', 'Save failed'));
      b.title = 'You really read this chapter: save it as your progress';
      acts.append(b);
    }
    if (pinned && asking && !held.undone) {
      const b = button('No', 'btn ghost', 'decline', () => ask(b, { type: 'declineRead', url: page }, 'Leaving it…', 'Failed'));
      b.title = has(held.known) ? `Only a look: you stay on chapter ${ch(held.known)}` : 'Only a look: the series stays not started';
      acts.append(b);
    }
    if (nextUp) { // opened by the background: a link's address would tell the page where you go next
      const b = button(`Next: ${nextUp.name}${has(nextUp.chap) ? ` ch ${ch(nextUp.chap)}` : ''} →`, 'btn', 'nextup', () => ask(b, { type: 'openNextUp', url: page }, 'Opening…', 'Open failed'));
      b.title = `Next series with new chapters: ${nextUp.name}`;
      acts.append(b);
      box.classList.add('next');
    }
    if (moveTo && !held) {
      // release checks only look at one folder: reading this series means you want its new chapters
      const b = button(`Move to ${moveTo.name}`, 'btn ghost', 'move', () => ask(b, { type: 'editFromPage', url: page, folder: moveTo.folder }, 'Moving…', 'Move failed'));
      b.title = `Release checks only look at ${moveTo.name}: move this series there to see its new chapters`;
      acts.append(b);
    }
    if (pinned && folders.length) {
      const b = button('Edit', 'btn ghost', 'edit', () => { st.form = { page, key: info.key, kind: 'edit' }; draw(); });
      b.title = 'Change the folder or the chapter you are at';
      acts.append(b);
    }
    if (!pinned) {
      const b = button('Pin', 'btn', 'pin', () => {
        if (folders.length) { st.form = { page, key: info.key, kind: 'pin' }; draw(); } else ask(b, { type: 'pinFromPage', url: page }, 'Pinning…', 'Pin failed');
      });
      b.title = has(info.read) ? `Add to Shiori, starting at chapter ${ch(info.read)}` : 'Add to Shiori';
      acts.append(b);
    }
    // × makes it small (Settings turns it off for good)
    const x = button('×', 'x', 'close', () => { st.small = true; st.focusNext = 'expand'; close(); });
    x.setAttribute('aria-label', 'Make the Shiori box small');
    box.append(x);
    if (acts.childNodes.length) box.append(acts);
    return box;
  }

  // the small tab on the screen's edge while you read: ribbon, chapter, and the next chapter one click away
  function tab() {
    const t = el('div', 'tab');
    t.setAttribute('role', 'group');
    t.setAttribute('aria-label', 'Shiori');
    const o = button('', 'open-tab', 'expand', () => { st.focusNext = canContinue ? 'continue' : 'close'; openBox('click'); });
    const at = has(info.here) ? info.here : info.read;
    o.append(mark(), el('span', 'num', has(at) ? ch(at) : '–'));
    if (asking || moveTo || nextUp) o.append(el('span', 'dot')); // something for you in the box
    o.setAttribute('aria-label', `Shiori: ${textOf(summary(), ' ')}. Open`);
    t.append(o);
    if (canContinue) { const g = link('›', 'go', 'next', go.url); g.setAttribute('aria-label', continueText); g.title = continueText; t.append(g); }
    return t;
  }

  // small: on chapter pages and series you never read (Settings: "Small tab while reading"), or after ×
  const tabbed = () => st.small || (info.boxMode !== 'full' && (has(info.here) || info.state === 'new'));
  // caught up: at the end of the chapter the box opens with the next series (once per page)
  if (!st.scrollBound) { st.scrollBound = true; addEventListener('scroll', () => st.onScroll && st.onScroll(), { passive: true }); }
  st.onScroll = nextUp ? () => {
    if (st.nudged || st.form || st.open || !tabbed()) return;
    if (document.documentElement.scrollHeight - innerHeight - scrollY < innerHeight * 0.8) { st.nudged = true; openBox('nudge'); }
  } : null;

  // Open and close the small tab. By the pointer's distance, not hover events: the open box is wider
  // than the tab and is redrawn now and then, so enter/leave events misfire. Opens when the mouse comes
  // within NEAR px of the tab (Settings can turn this off), closes when it is FAR px away from the open
  // box for a moment. A click or tap toggles; a click outside closes a box opened that way.
  const NEAR = 48, FAR = 90;

  function openBox(by) { clearTimeout(st.moveT); st.moveT = 0; st.open = true; st.openBy = by; draw(); }
  function close() { clearTimeout(st.moveT); st.moveT = 0; st.open = false; st.openBy = null; st.armed = false; draw(); } // no re-open until the pointer has been away
  const away = (r) => Math.hypot(Math.max(r.left - st.px, 0, st.px - r.right), Math.max(r.top - st.py, 0, st.py - r.bottom));
  const hover = info.boxHover !== false;
  // after Pin / Save the box shows the result, then gets small again (not in "always full"); while the
  // mouse is on it or the keyboard is in it, it waits
  st.shrink = () => {
    const shown = st.root.querySelector('.box');
    if (st.form || info.boxMode === 'full' || !shown) return;
    if ((typeof st.px === 'number' && away(shown.getBoundingClientRect()) <= NEAR) || (st.root.activeElement && !st.mouse)) { st.shrinkT = setTimeout(() => st.shrink && st.shrink(), 1000); return; }
    st.small = true; st.mouse = true; close();
  };
  st.onMove = () => {
    if (st.form || !tabbed() || (asking && !st.small) || typeof st.px !== 'number') return;
    const shown = st.root.querySelector('.tab, .box');
    if (!shown) return;
    const d = away(shown.getBoundingClientRect());
    const later = (fn, ms) => { if (!st.moveT) st.moveT = setTimeout(() => { st.moveT = 0; fn(); }, ms); };
    const cancel = () => { clearTimeout(st.moveT); st.moveT = 0; };
    if (!st.open) {
      if (d > FAR) st.armed = true;
      const g = st.root.querySelector('.go'); // the › under the number is a link: aiming at it must not open the box over it
      if (hover && st.armed && d <= NEAR && !(g && st.py >= g.getBoundingClientRect().top - 8)) later(() => openBox('hover'), 120); else cancel();
    } else if (st.openBy === 'hover' || st.openBy === 'nudge') {
      if (st.openBy === 'nudge' && d <= NEAR) st.openBy = 'hover'; // reached: from now on it closes like a hover
      if (st.openBy === 'hover' && d > FAR) later(close, 350); else cancel(); // (this runs on mouse moves only: keyboard use never closes it)
    }
  };
  st.onDown = (e) => {
    if (!st.open || st.form || !tabbed() || st.openBy === 'hover') return;
    if (!e.composedPath().includes(st.host)) close(); // a click or tap elsewhere on the page
  };
  if (!st.moveBound) {
    st.moveBound = true;
    let frame = 0;
    addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return; // touch: tap only
      st.px = e.clientX; st.py = e.clientY;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (st.onMove) st.onMove(); });
    }, { passive: true, capture: true });
    addEventListener('pointerdown', (e) => st.onDown && st.onDown(e), { passive: true, capture: true });
  }

  function draw() {
    const want = st.mouse ? null : st.focusNext || (st.root.activeElement && st.root.activeElement.dataset.act);
    st.focusNext = null;
    const box = st.form ? form(st.form.kind) : tabbed() && !st.open && (!asking || st.small) ? tab() : full();
    // typing in the box must not reach the site's keyboard shortcuts (n = next chapter, arrows…)
    for (const t of ['keydown', 'keyup', 'keypress']) box.addEventListener(t, (e) => e.stopPropagation());
    // Esc: the box gets small (like ×) and the keys go back to the page
    if (!st.form) box.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; e.preventDefault(); if (st.root.activeElement) st.root.activeElement.blur(); st.small = true; st.mouse = true; close(); });
    // fade in only when what is shown changes (tab / box / form), not on every redraw (the 5-s save)
    const view = st.form ? 'form' : box.className;
    if (view !== st.view) box.classList.add('anim');
    st.view = view;
    st.root.replaceChildren(style, box);
    if (want && !st.form) { const n = st.root.querySelector(`[data-act="${want}"]`); if (n) n.focus(); }
    // for the extension's own tests (this isolated world is invisible to the page)
    st.text = () => textOf(box);
    st.click = (act) => { const n = st.root.querySelector(`[data-act="${act}"]`); if (n) (n.press || n.click).call(n); return !!n; };
    st.set = (name, value) => { const n = st.root.querySelector(`[name="${name}"]`); if (n) { n.value = value; } return !!n; };
  }
  draw();
  if (st.onScroll && scrollY > 0) st.onScroll(); // already at the end when the save lands (not on a page that doesn't scroll: paged readers, images still loading)
}
