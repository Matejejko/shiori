// The reading indicator on manga pages (bottom right). The background injects
// renderPageIndicator(info) into the tab with scripting.executeScript, so the function must be
// self-contained: no imports, no outside variables. It runs in the extension's isolated world,
// renders into a closed shadow root (the page can't read your progress from it or restyle its
// inside, though it can hide or cover the box, which sits in the page's DOM),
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
 *   here:number|null, nextChap?:number|null, nextUrl?:string|null, theme?:'auto'|'light'|'dark', accent?:string,
 *   held?:{chap:number, known:number}, folders?:[number, string][], folder?:number, pinFolder?:number}} info
 *   null or hide: remove the box. url: the page this is for (nothing happens on another page).
 */
export function renderPageIndicator(info) {
  const st = globalThis.__shioriIndicator || (globalThis.__shioriIndicator = {});
  const page = location.href.split('#')[0];
  // a slow render for the page before an in-page navigation must not land on this one
  if (info && typeof info.url === 'string' && info.url.split('#')[0] !== page) return;
  if (!info || info.hide || st.closedOn === page) { st.form = null; if (st.host) st.host.remove(); return; }
  if (st.form && ((st.form.key || st.form.page) !== (info.key || page) || !st.host || !st.host.isConnected)) st.form = null;
  if (st.form) { st.later = info; return; } // you are filling in the pin/edit form: a refresh must not wipe it
  st.later = null;
  if (!st.host || !st.host.isConnected) {
    st.host = document.createElement('div');
    st.root = st.host.attachShadow({ mode: 'closed' });
    document.documentElement.append(st.host);
  }
  // values can arrive as undefined instead of null (the injection serializes args): treat both as "none"
  const has = (v) => typeof v === 'number' && Number.isFinite(v);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const ch = (n) => String(n);

  // your look (Settings): theme and accent, as on Shiori's own pages
  const accent = /^#[0-9a-f]{6}$/i.test(info.accent || '') ? info.accent : null;
  const hex = (v) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : null);
  const def = info.defaultAccent || {}; // DEFAULT_ACCENT, passed in (this function can't import)
  const dark = `.box { color-scheme: dark; --bg: #22201d; --ink: #ece8e1; --ink2: #a39d93; --line: #37332e; --hover: rgba(255,255,255,.08); --shadow: rgba(0,0,0,.5);${accent ? '' : ` --ac: ${hex(def.dark)}; --acink: ${hex(def.darkInk)};`} }`;
  const style = el('style');
  style.textContent = `
    :host { all: initial; }
    .box { color-scheme: light; --bg: #fbf7f1; --ink: #2a2118; --ink2: #6e604f; --line: #e2d6c6; --hover: rgba(42,33,24,.07); --shadow: rgba(42,33,24,.2); --ac: ${accent || hex(def.light)}; --acink: #fff;
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
      padding: 8px 8px 8px 10px; border-radius: 12px; font: 500 13px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
      background: var(--bg); color: var(--ink); border: 1px solid var(--line); box-shadow: 0 6px 24px var(--shadow); max-width: calc(100vw - 32px); }
    ${info.theme === 'dark' ? dark : info.theme === 'light' ? '' : `@media (prefers-color-scheme: dark) { ${dark} }`}
    .mark { width: 10px; height: 16px; background: var(--ac); clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 75%, 0 100%); flex: none; }
    .txt { display: flex; flex-direction: column; min-width: 120px; flex: 1 1 auto; }
    .lbl { font-size: 11px; color: var(--ink2); }
    .main { font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .of { font-weight: 500; color: var(--ink2); }
    .btn { all: unset; cursor: pointer; padding: 6px 10px; border-radius: 8px; background: var(--ac); color: var(--acink); font-weight: 650; white-space: nowrap; }
    .btn.ghost { background: transparent; color: var(--ink); box-shadow: inset 0 0 0 1px var(--line); }
    .btn:focus-visible, .x:focus-visible { outline: 2px solid var(--ac); outline-offset: 2px; }
    .x { all: unset; cursor: pointer; width: 22px; height: 22px; display: grid; place-items: center; border-radius: 6px; color: var(--ink2); font-size: 15px; }
    .x:hover, .btn.ghost:hover { background: var(--hover); }
    .box.open { flex-direction: column; align-items: stretch; gap: 10px; width: 300px; padding: 12px; }
    .head { display: flex; align-items: center; gap: 10px; }
    .title { font-weight: 650; flex: 1; }
    .f { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--ink2); min-width: 0; }
    .f input, .f select { font: 500 13px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: var(--bg);
      border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; min-width: 0; width: 100%; box-sizing: border-box; }
    .f input:focus-visible, .f select:focus-visible { outline: 2px solid var(--ac); outline-offset: 0; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .acts { display: flex; justify-content: flex-end; gap: 8px; }
    .btn:disabled { opacity: .6; cursor: default; }`;

  const button = (text, cls, act, onClick) => { const b = el('button', cls, text); b.type = 'button'; b.dataset.act = act; b.addEventListener('click', onClick); return b; };
  // send to the background; the button says how it went (the box itself is redrawn by the background)
  const visible = () => {
    if (!st.host.isConnected || (st.host.checkVisibility && !st.host.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) return false;
    let o = 1;
    for (let n = st.host; n && n.nodeType === 1; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
    return o >= 0.5;
  };
  const ask = (b, msg, busy, failed) => {
    if (!visible()) { b.textContent = 'Hidden by the page'; return Promise.resolve(false); } // shortcut: overlays above the box are not detected
    b.textContent = busy; b.disabled = true;
    return chrome.runtime.sendMessage(msg).then((r) => { if (!r || !r.ok) { b.textContent = (r && r.error) || failed; b.disabled = false; } return !!(r && r.ok); }, () => { b.textContent = failed; b.disabled = false; return false; });
  };
  const rereading = has(info.here) && has(info.read) && info.here < info.read;
  const held = info.held && has(info.held.chap) ? info.held : null;
  const folders = Array.isArray(info.folders) ? info.folders.filter((f) => Array.isArray(f) && Number.isInteger(f[0])) : [];

  function summary() {
    const txt = el('div', 'txt');
    const main = el('div', 'main');
    if (info.state === 'pinned' && held) {
      // far past what Shiori knows: not saved until the site's chapter list or you confirm it
      txt.append(el('div', 'lbl', 'Shiori · not saved'));
      main.append(`Chapter ${ch(held.chap)}`, el('span', 'of', has(held.known) ? ` · newest known ${ch(held.known)}` : ''));
    } else if (info.state === 'pinned' && rereading) {
      txt.append(el('div', 'lbl', 'Shiori · re-reading'));
      main.append(`Chapter ${ch(info.here)}`, el('span', 'of', ` · read up to ${ch(info.read)}`));
    } else if (info.state === 'pinned') {
      // on a chapter page the read is saved once the page has been open a few seconds
      txt.append(el('div', 'lbl', !has(info.here) ? 'Shiori · read up to' : has(info.read) && info.read >= info.here ? 'Shiori · saved' : 'Shiori · reading'));
      const at = has(info.here) ? info.here : info.read;
      main.append(has(at) ? `Chapter ${ch(at)}` : 'Not started');
      if (has(at) && has(info.latest) && info.latest >= at) main.append(el('span', 'of', ` of ${ch(info.latest)}`));
    } else {
      txt.append(el('div', 'lbl', 'Shiori · not pinned'));
      main.append(has(info.read) ? `Read up to ch ${ch(info.read)}` : 'Not started');
    }
    txt.append(main);
    return txt;
  }
  const closeButton = (onForm) => {
    const x = onForm ? button('×', 'x', 'close', onForm) : button('×', 'x', 'close', () => { st.form = null; st.closedOn = location.href.split('#')[0]; st.host.remove(); });
    x.setAttribute('aria-label', onForm ? 'Close this form' : 'Hide the Shiori indicator on this page');
    return x;
  };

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
    for (const [n, name] of folders) { const o = el('option', '', String(name)); o.value = String(n); o.selected = n === current; folder.append(o); }
    const chap = el('input');
    chap.name = 'chap'; chap.type = 'number'; chap.min = '0'; chap.step = 'any';
    const startAt = [info.here, info.read].filter(has);
    chap.value = kind === 'pin' ? (startAt.length ? String(Math.max(...startAt)) : '') : has(info.read) ? String(info.read) : '';
    chap.placeholder = kind === 'pin' ? 'not started' : '';
    if (kind === 'edit' && chap.value !== '') chap.required = true; // a chapter can be corrected, not removed
    const name = el('input');
    name.name = 'name'; name.type = 'text'; name.maxLength = 300; name.placeholder = 'from the page';
    const row = el('div', 'two');
    row.append(field('Folder', folder), field(kind === 'pin' ? 'Start at chapter' : 'Read up to chapter', chap));
    const acts = el('div', 'acts');
    // back to the small box, with what the background sent meanwhile; focus back on Pin / Edit
    const cancel = button('Cancel', 'btn ghost', 'cancel', () => { st.form = null; st.focusNext = kind; if (st.later) renderPageIndicator(st.later); else draw(); });
    head.append(el('span', 'mark'), el('div', 'title', kind === 'pin' ? 'Pin to Shiori' : 'Change in Shiori'), closeButton(() => cancel.click()));
    // only what you changed is sent: your progress can move on (the 5-s save) while this is open
    const chap0 = chap.value, folder0 = folder.value;
    const ok = button(kind === 'pin' ? 'Pin' : 'Save', 'btn', 'submit', async () => {
      if (!chap.checkValidity()) { chap.reportValidity(); return; } // "1-2", -3, or emptied in Edit: say so, don't guess
      const c = chap.value.trim() === '' ? null : Number(chap.value);
      const changed = chap.value !== chap0;
      const msg = kind === 'pin'
        ? { type: 'pinFromPage', url: open.page, name: name.value.trim(), folder: Number(folder.value), chap: changed ? c : undefined }
        : { type: 'editFromPage', url: open.page, folder: folder.value !== folder0 ? Number(folder.value) : undefined, chap: changed ? c : undefined };
      if (await ask(ok, msg, kind === 'pin' ? 'Pinning…' : 'Saving…', kind === 'pin' ? 'Pin failed' : 'Save failed')) {
        st.form = null; st.focusNext = 'edit'; ok.textContent = kind === 'pin' ? 'Pinned ✓' : 'Saved ✓'; // the background redraws the box
      }
    });
    acts.append(cancel, ok);
    if (kind === 'pin') box.append(head, field('Name', name), row, acts); else box.append(head, row, acts);
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel.click(); } else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.isComposing) { e.preventDefault(); ok.click(); } });
    setTimeout(() => (kind === 'pin' ? name : folder).focus(), 0);
    return box;
  }

  function compact() {
    const box = el('div', 'box');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Shiori');
    const sum = summary();
    sum.setAttribute('role', 'status');
    box.append(el('span', 'mark'), sum);
    // Continue (or Start reading) wherever the chapter is known — pinned or not
    if (!held && has(info.nextChap) && typeof info.nextUrl === 'string' && /^https?:\/\//i.test(info.nextUrl) && (!has(info.here) || info.nextChap > info.here) && (!rereading || info.nextChap > info.read)) {
      const started = has(info.read) || has(info.here);
      const a = el('a', info.state === 'pinned' ? 'btn' : 'btn ghost', `${started ? 'Continue' : 'Start reading'} ch ${ch(info.nextChap)}`);
      a.href = info.nextUrl;
      a.dataset.act = 'continue';
      box.append(a);
    }
    if (info.state === 'pinned' && held) {
      const b = button(`Save ch ${ch(held.chap)}`, 'btn', 'confirm', () => ask(b, { type: 'confirmRead' }, 'Saving…', 'Save failed'));
      b.title = 'You really read this chapter: save it as your progress';
      box.append(b);
    }
    if (info.state === 'pinned' && folders.length) {
      const b = button('Edit', 'btn ghost', 'edit', () => { st.form = { page, key: info.key, kind: 'edit' }; draw(); });
      b.title = 'Change the folder or the chapter you are at';
      box.append(b);
    }
    if (info.state !== 'pinned') {
      const b = button('Pin', 'btn', 'pin', () => {
        if (folders.length) { st.form = { page, key: info.key, kind: 'pin' }; draw(); } else ask(b, { type: 'pinFromPage', url: page }, 'Pinning…', 'Pin failed');
      });
      b.title = has(info.read) ? `Add to Shiori, starting at chapter ${ch(info.read)}` : 'Add to Shiori';
      box.append(b);
    }
    box.append(closeButton());
    return box;
  }

  function draw() {
    const want = st.focusNext || (st.root.activeElement && st.root.activeElement.dataset.act);
    st.focusNext = null;
    const box = st.form ? form(st.form.kind) : compact();
    // typing in the box must not reach the site's keyboard shortcuts (n = next chapter, arrows…)
    for (const t of ['keydown', 'keyup', 'keypress']) box.addEventListener(t, (e) => e.stopPropagation());
    st.root.replaceChildren(style, box);
    if (want && !st.form) { const n = st.root.querySelector(`[data-act="${want}"]`); if (n) n.focus(); }
    // for the extension's own tests (this isolated world is invisible to the page)
    st.text = () => box.textContent;
    st.click = (act) => { const n = st.root.querySelector(`[data-act="${act}"]`); if (n) n.click(); return !!n; };
    st.set = (name, value) => { const n = st.root.querySelector(`[name="${name}"]`); if (n) { n.value = value; } return !!n; };
  }
  draw();
}
