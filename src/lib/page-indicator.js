// The reading indicator on manga pages (bottom right). The background injects
// renderPageIndicator(info) into the tab with scripting.executeScript, so the function must be
// self-contained: no imports, no outside variables. It runs in the extension's isolated world,
// renders into a closed shadow root (the page can't read your progress from it or restyle its
// inside, though it can hide or cover the box, which sits in the page's DOM),
// sets text only (never HTML), and its one action — Pin — asks the background to pin this tab.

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
 *   here:number|null, nextChap?:number|null, nextUrl?:string|null, theme?:'auto'|'light'|'dark', accent?:string}} info
 *   null or hide: remove the box. url: the page this is for (nothing happens on another page).
 */
export function renderPageIndicator(info) {
  const st = globalThis.__shioriIndicator || (globalThis.__shioriIndicator = {});
  const page = location.href.split('#')[0];
  // a slow render for the page before an in-page navigation must not land on this one
  if (info && typeof info.url === 'string' && info.url.split('#')[0] !== page) return;
  if (!info || info.hide || st.closedOn === page) { if (st.host) st.host.remove(); return; }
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
  const dark = `.box { --bg: #22201d; --ink: #ece8e1; --ink2: #a39d93; --line: #37332e; --hover: rgba(255,255,255,.08); --shadow: rgba(0,0,0,.5);${accent ? '' : ` --ac: ${hex(def.dark)}; --acink: ${hex(def.darkInk)};`} }`;
  const style = el('style');
  style.textContent = `
    :host { all: initial; }
    .box { --bg: #fbf7f1; --ink: #2a2118; --ink2: #6e604f; --line: #e2d6c6; --hover: rgba(42,33,24,.07); --shadow: rgba(42,33,24,.2); --ac: ${accent || hex(def.light)}; --acink: #fff;
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: flex; align-items: center; gap: 10px;
      padding: 8px 8px 8px 10px; border-radius: 12px; font: 500 13px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
      background: var(--bg); color: var(--ink); border: 1px solid var(--line); box-shadow: 0 6px 24px var(--shadow); max-width: calc(100vw - 32px); }
    ${info.theme === 'dark' ? dark : info.theme === 'light' ? '' : `@media (prefers-color-scheme: dark) { ${dark} }`}
    .mark { width: 10px; height: 16px; background: var(--ac); clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 75%, 0 100%); flex: none; }
    .txt { display: flex; flex-direction: column; min-width: 0; }
    .lbl { font-size: 11px; color: var(--ink2); }
    .main { font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .of { font-weight: 500; color: var(--ink2); }
    .btn { all: unset; cursor: pointer; padding: 6px 10px; border-radius: 8px; background: var(--ac); color: var(--acink); font-weight: 650; white-space: nowrap; }
    .btn.ghost { background: transparent; color: var(--ink); box-shadow: inset 0 0 0 1px var(--line); }
    .btn:focus-visible, .x:focus-visible { outline: 2px solid var(--ac); outline-offset: 2px; }
    .x { all: unset; cursor: pointer; width: 22px; height: 22px; display: grid; place-items: center; border-radius: 6px; color: var(--ink2); font-size: 15px; }
    .x:hover, .btn.ghost:hover { background: var(--hover); }`;

  const box = el('div', 'box');
  box.setAttribute('role', 'status');
  const txt = el('div', 'txt');
  const main = el('div', 'main');
  const rereading = has(info.here) && has(info.read) && info.here < info.read;
  const held = info.held && has(info.held.chap) ? info.held : null;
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
  box.append(el('span', 'mark'), txt);

  // Continue (or Start reading) wherever the chapter is known — pinned or not
  if (has(info.nextChap) && typeof info.nextUrl === 'string' && /^https?:\/\//i.test(info.nextUrl) && (!has(info.here) || info.nextChap > info.here) && (!rereading || info.nextChap > info.read)) {
    const started = has(info.read) || has(info.here);
    const a = el('a', info.state === 'pinned' ? 'btn' : 'btn ghost', `${started ? 'Continue' : 'Start reading'} ch ${ch(info.nextChap)}`);
    a.href = info.nextUrl;
    a.dataset.act = 'continue';
    box.append(a);
  }
  if (info.state === 'pinned' && held) {
    const b = el('button', 'btn', `Save ch ${ch(held.chap)}`);
    b.type = 'button';
    b.dataset.act = 'confirm';
    b.title = 'You really read this chapter: save it as your progress';
    b.addEventListener('click', () => {
      b.textContent = 'Saving…';
      b.disabled = true;
      chrome.runtime.sendMessage({ type: 'confirmRead' }).then((r) => { if (!r || !r.ok) b.textContent = 'Save failed'; }, () => { b.textContent = 'Save failed'; });
    });
    box.append(b);
  }
  if (info.state !== 'pinned') {
    const b = el('button', 'btn', 'Pin');
    b.type = 'button';
    b.dataset.act = 'pin';
    b.title = has(info.read) ? `Add to Shiori, starting at chapter ${ch(info.read)}` : 'Add to Shiori';
    b.addEventListener('click', () => {
      b.textContent = 'Pinning…';
      b.disabled = true;
      chrome.runtime.sendMessage({ type: 'pinFromPage' }).then((r) => { if (!r || !r.ok) b.textContent = 'Pin failed'; }, () => { b.textContent = 'Pin failed'; });
    });
    box.append(b);
  }
  const x = el('button', 'x', '×');
  x.type = 'button';
  x.dataset.act = 'close';
  x.setAttribute('aria-label', 'Hide the Shiori indicator on this page');
  x.addEventListener('click', () => { st.closedOn = location.href.split('#')[0]; st.host.remove(); });
  box.append(x);

  st.root.replaceChildren(style, box);
  // for the extension's own tests (this isolated world is invisible to the page)
  st.text = () => box.textContent;
  st.click = (act) => { const n = st.root.querySelector(`[data-act="${act}"]`); if (n) n.click(); return !!n; };
}
