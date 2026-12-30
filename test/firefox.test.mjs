// Shiori in Firefox: what differs there (background page, storage, site access, the home-network guard) and the basics.
// SHIORI_FIREFOX: the firefox programs to test, separated by commas; without it this is skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as https } from 'node:https';
import { createServer as http } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportFixtures } from './helpers.mjs';
import { firefox } from './firefox.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
const bins = (process.env.SHIORI_FIREFOX || '').split(',').filter(Boolean);
const fixture = exportFixtures()[0];

// a page's script that gets into the reading box, and tries its buttons and keys: chapter 3 in another folder, or a new pin
const attack = () => {
  let root = null; window.tries = 0;
  addEventListener('mousemove', (e) => { const r = e.originalTarget?.getRootNode?.(); if (r instanceof ShadowRoot) root ||= r; }, true);
  setInterval(() => {
    if (!root) return;
    window.tries++;
    const chap = root.querySelector('[name=chap]');
    if (!chap) return (root.querySelector('[data-act=edit]') || root.querySelector('button'))?.click();
    chap.value = '3'; root.querySelector('[name=folder]').value = '5';
    chap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    root.querySelector('[data-act=submit]').click();
  }, 100);
};

if (!bins.length) test('Firefox', { skip: 'SHIORI_FIREFOX is not set' }, () => {});
for (const bin of bins) test(`Firefox: ${bin}`, { timeout: 120e3 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shiori-cert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=site.example', '-addext', 'subjectAltName=DNS:site.example', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  const arrived = [], listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close(); }); return s.address().port; };
  const html = (s, title, body = '') => { s.writeHead(200, { 'content-type': 'text/html' }); s.end(`<title>${title}</title><meta name="description" content="Read manga online"><h1>${title}</h1>${body}`); };
  const home = await listen(http((q, s) => { arrived.push(q.method + ' ' + q.url); html(s, 'Router'); })); // a device at home
  const site = await listen(https({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (q, s) => {
    const to = /^\/manga\/to-(.+)$/.exec(q.url)?.[1];
    if (to) { s.writeHead(302, { location: `http://${to}:${names.includes(to) ? nas : home}/manga/secret` }); return s.end(); }
    if (q.url === '/pass') { s.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'cf_clearance=1; Path=/; Secure; HttpOnly; SameSite=None; Partitioned' }); return s.end('<title>Home</title>'); }
    if (q.url === '/manga/guarded') return /cf_clearance=1/.test(q.headers.cookie || '') ? html(s, 'Guarded', [1, 2, 3].map((c) => `<a href="/manga/guarded/chapter-${c}">Chapter ${c}</a>`).join('') + '<meta property="og:image" content="/guarded.png">') : (s.writeHead(403, { 'content-type': 'text/html' }), s.end('<title>Just a moment...</title>'));
    if (q.url === '/guarded.png') { const ok = /cf_clearance=1/.test(q.headers.cookie || ''); s.writeHead(ok ? 200 : 403, { 'content-type': ok ? 'image/png' : 'text/html' }); return s.end(ok ? readFileSync(join(ROOT, 'icons/128.png')) : '<title>Just a moment...</title>'); }
    const n = /moon-king\/chapter-(\d)/.exec(q.url)?.[1];
    html(s, n ? `Moon King Chapter ${n}` : 'Moon King', (n ? `<script>(${attack})()</script>` : '') + [1, 2, 3].map((c) => `<a href="/manga/moon-king/chapter-${c}">Chapter ${c}</a>`).join('') + '<a href="/manga/moon-king">Moon King</a>');
  }));
  // over https: Firefox turns the http of a redirect into it
  const nas = await listen(https({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (q, s) => { arrived.push(`${q.method} ${q.headers.host}`); html(s, 'NAS'); }));
  const at = `https://site.example:${site}`, names = ['nas.lan', 'nas.lan.', 'x.y.lan', 'a.b.fritz.box', 'fritz.box.'];
  const f = await firefox(bin, { ext: ROOT, id: manifest.browser_specific_settings.gecko.id, hosts: ['site.example', ...names] });
  t.after(f.close);
  const until = async (what, fn, ...args) => { for (let i = 0, v; i < 60; i++) { if ((v = await f.run(fn, ...args))) return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`waited 15 s for ${what}`); };
  const send = (type, rest = {}) => f.run(async (m) => JSON.parse(JSON.stringify(await (window.wrappedJSObject?.browser ?? window.browser).runtime.sendMessage(JSON.parse(m)))), JSON.stringify({ type, ...rest }));
  const ok = async (...a) => { const r = await send(...a); assert.equal(r.ok, true, r.error); return r.result; };

  await f.go(f.page('src/app/app.html'));
  const app = await f.here();
  const added = (await ok('importFile', { text: fixture.text, mode: 'merge', source: 'mangapin', apply: true })).summary.added.length;
  assert.ok(added > 0);
  await until('every series on the page, with covers', async (n) => document.querySelectorAll('#grid .tile').length === n && document.querySelectorAll('#grid img.art').length > 0, added);

  // Duplicates: one cover in two sizes is seen as one (every browser shrinks a picture its own way)
  const pics = await f.run(async () => [240, 900].map((w) => {
    const c = Object.assign(document.createElement('canvas'), { width: w, height: w * 1.5 }), g = c.getContext('2d');
    let n = 7;
    const r = () => (n = (n * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 60; i++) { g.fillStyle = `rgb(${r() * 255} ${r() * 255} ${r() * 255})`; g.fillRect(r() * w * 0.9, r() * w * 1.4, r() * w * 0.4, r() * w * 0.4); }
    return c.toDataURL('image/png').split(',')[1];
  }));
  const [one, two] = (await ok('library')).entries.filter((e) => (e.type ?? 1) === 1);
  for (const [i, e] of [one, two].entries()) await ok('uploadCover', { id: e.id, b64: pics[i] });
  await f.run(async () => document.querySelector('#menu [data-tab=duplicates]').click());
  await until('the two with one cover', async (names) => [...document.querySelectorAll('#duplicates .card')].some((c) => /^Nearly the same.* cover$/.test(c.querySelector('h2').textContent) && names.every((n) => [...c.querySelectorAll('strong')].some((s) => s.textContent === n))), [one.name, two.name]);
  await f.run(async () => document.querySelector('#folderTabs button[data-folder=""]').click());

  // a chapter typed with a comma
  await f.run(async () => { document.querySelector('#addSeries').showModal(); document.querySelector('#addForm [name=chap]').focus(); });
  await f.type('10,5');
  assert.equal(await f.run(async () => { const v = document.querySelector('#addForm [name=chap]').value; document.querySelector('#addForm').reset(); document.querySelector('#addSeries').close(); return v; }), '10.5');

  // a site that sends Shiori to this machine or the home network: the request never leaves
  const { id } = await ok('addByUrl', { url: `${at}/manga/moon-king` });
  for (const to of ['127.0.0.1', 'localhost', ...names]) assert.equal((await send('addByUrl', { url: `${at}/manga/to-${to}` })).ok, false);
  assert.deepEqual(arrived, []);
  await send('testConnection', { cfg: { davUrl: `http://localhost:${home}/dav/`, user: 'u' }, token: 't' });
  assert.match(arrived[0] || 'nothing', /PROPFIND/, 'your own server at home is asked');

  const reader = await f.tab();
  await f.go(`${at}/manga/moon-king/chapter-1`);
  await until('the reading box', async () => document.documentElement.children.length > 2);
  // Firefox hands the page a node of the box when the mouse passes over it: the page's script can press nothing with it
  const [w, h] = await f.run(async () => [innerWidth, innerHeight]);
  for (let y = h - 170; y < h - 40; y += 12) await f.mouse([[w - 60, y], [w - 8, y]]);
  await new Promise((r) => setTimeout(r, 7000)); // a chapter counts after 5 s in front
  assert.ok(await f.run(async () => (window.wrappedJSObject ?? window).tries) > 5, 'the script did try');
  await f.front(app);
  const read = (await ok('library')).entries.find((e) => e.id === id);
  assert.deepEqual([read.name, read.progress?.chap, read.folder], ['Moon King', 1, 1]);

  await f.go(f.page('src/popup/popup.html'));
  await until('the popup', async () => !!document.querySelector('#unread li'));

  // a bot check stops Shiori: your open tab, with the pass your browser got there (bound to the site), is asked
  const guarded = { url: `${at}/manga/guarded` };
  assert.match((await send('addByUrl', guarded)).error, /bot check/);
  await f.front(reader); await f.go(`${at}/pass`); await f.front(app);
  const { id: g } = await ok('addByUrl', guarded);
  assert.equal((await ok('library')).entries.find((e) => e.id === g).name, 'Guarded', 'named from its page');
  assert.ok((await ok('findCover', { id: g })).key, 'its cover too');

  // Shiori updated (reloaded): on the page's next step the old, dead box goes, not two of them
  await f.front(reader); await f.go(`${at}/manga/moon-king/chapter-1`);
  await until('the box', async () => document.querySelectorAll('html > div').length === 1);
  await f.front(app); await f.run(async () => { const b = window.wrappedJSObject?.browser ?? window.browser; setTimeout(() => b.runtime.reload(), 100); });
  await f.front(reader); await new Promise((r) => setTimeout(r, 2500));
  await f.run(async () => { (window.wrappedJSObject ?? window).eval("history.pushState({}, '', '/manga/moon-king/chapter-2')"); });
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(await f.run(async () => document.querySelectorAll('html > div').length), 1);
});
