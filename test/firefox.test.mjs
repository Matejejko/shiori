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
    if (to) { s.writeHead(302, { location: `http://${to}:${home}/manga/secret` }); return s.end(); }
    const n = /moon-king\/chapter-(\d)/.exec(q.url)?.[1];
    html(s, n ? `Moon King Chapter ${n}` : 'Moon King', [1, 2, 3].map((c) => `<a href="/manga/moon-king/chapter-${c}">Chapter ${c}</a>`).join('') + '<a href="/manga/moon-king">Moon King</a>');
  }));
  const at = `https://site.example:${site}`;
  const f = await firefox(bin, { ext: ROOT, id: manifest.browser_specific_settings.gecko.id, hosts: ['site.example'] });
  t.after(f.close);
  const until = async (what, fn, ...args) => { for (let i = 0, v; i < 60; i++) { if ((v = await f.run(fn, ...args))) return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`waited 15 s for ${what}`); };
  const send = (type, rest = {}) => f.run(async (m) => JSON.parse(JSON.stringify(await (window.wrappedJSObject?.browser ?? window.browser).runtime.sendMessage(JSON.parse(m)))), JSON.stringify({ type, ...rest }));
  const ok = async (...a) => { const r = await send(...a); assert.equal(r.ok, true, r.error); return r.result; };

  await f.go(f.page('src/app/app.html'));
  const app = await f.here();
  const added = (await ok('importFile', { text: fixture.text, mode: 'merge', source: 'mangapin', apply: true })).summary.added.length;
  assert.ok(added > 0);
  await until('every series on the page, with covers', async (n) => document.querySelectorAll('#grid .tile').length === n && document.querySelectorAll('#grid img.art').length > 0, added);

  // a site that sends Shiori to this machine or the home network: the request never leaves
  const { id } = await ok('addByUrl', { url: `${at}/manga/moon-king` });
  for (const to of ['127.0.0.1', 'localhost']) assert.equal((await send('addByUrl', { url: `${at}/manga/to-${to}` })).ok, false);
  assert.deepEqual(arrived, []);
  await send('testConnection', { cfg: { davUrl: `http://localhost:${home}/dav/`, user: 'u' }, token: 't' });
  assert.match(arrived[0] || 'nothing', /PROPFIND/, 'your own server at home is asked');

  await f.tab();
  await f.go(`${at}/manga/moon-king/chapter-1`);
  await until('the reading box', async () => document.documentElement.children.length > 2);
  await new Promise((r) => setTimeout(r, 5500)); // a chapter counts after 5 s in front
  await f.front(app);
  const read = (await ok('library')).entries.find((e) => e.id === id);
  assert.deepEqual([read.name, read.progress?.chap], ['Moon King', 1]);

  await f.go(f.page('src/popup/popup.html'));
  await until('the popup', async () => !!document.querySelector('#unread li'));
});
