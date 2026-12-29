// Firefox for the tests, from plain Node: Marionette (what geckodriver speaks) is a JSON protocol on a local port.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const UUID = '11111111-2222-4333-8444-555555555555'; // the address of Shiori's pages (else a random one per profile)
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start `bin` on a new profile with the extension in folder `ext`; `hosts`: names that lead to this machine. */
export async function firefox(bin, { ext, id, hosts = [] }) {
  const profile = mkdtempSync(join(tmpdir(), 'shiori-ff-')), port = 20000 + Math.floor(Math.random() * 10000);
  const prefs = {
    'marionette.port': port, 'extensions.webextensions.uuids': JSON.stringify({ [id]: UUID }), 'network.dns.localDomains': hosts.join(','),
    'network.proxy.type': 0, 'app.update.enabled': false, 'browser.shell.checkDefaultBrowser': false, 'datareporting.policy.dataSubmissionEnabled': false,
  };
  writeFileSync(join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  const p = spawn(bin, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access'], { stdio: 'ignore', env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  let socket = null, exited = null, buf = Buffer.alloc(0), n = 0;
  const gone = new Promise((r) => { p.on('exit', (code) => r(exited = `Firefox ended (${code})`)); p.on('error', (e) => r(exited = e.message)); });
  const waiting = new Map();
  const close = async () => {
    if (!exited) { p.kill('SIGTERM'); await Promise.race([gone, wait(5000)]); }
    if (!exited) { p.kill('SIGKILL'); await gone; }
    socket?.destroy();
    rmSync(profile, { recursive: true, force: true });
  };
  const cmd = (name, params = {}) => new Promise((ok, no) => { const i = ++n, t = JSON.stringify([0, i, name, params]); waiting.set(i, { ok, no }); socket.write(`${Buffer.byteLength(t)}:${t}`); });
  try {
    for (let i = 0; i < 300 && !socket && !exited; i++) {
      await wait(150);
      socket = await new Promise((r) => { const c = connect(port, '127.0.0.1', () => r(c)); c.on('error', () => r(null)); });
    }
    if (!socket) throw new Error(exited || 'Firefox did not start');
    socket.on('error', () => {});
    socket.on('close', () => { for (const w of waiting.values()) w.no(new Error('Firefox closed the connection')); });
    socket.on('data', (d) => { // "<length>:[1, id, error, result]"
      buf = Buffer.concat([buf, d]);
      for (let i; (i = buf.indexOf(':')) > 0;) {
        const end = i + 1 + Number(buf.subarray(0, i));
        if (buf.length < end) return;
        const m = JSON.parse(buf.subarray(i + 1, end)); buf = buf.subarray(end);
        const w = Array.isArray(m) && waiting.get(m[1]);
        if (!w) continue; // (its greeting)
        waiting.delete(m[1]);
        if (m[2]) w.no(new Error(`${m[2].error}: ${m[2].message}`)); else w.ok(m[3]);
      }
    });
    await cmd('WebDriver:NewSession', { acceptInsecureCerts: true });
    await cmd('WebDriver:SetTimeouts', { script: 60000 });
    await cmd('Addon:Install', { path: ext, temporary: true });
  } catch (e) { await close(); throw e; }
  /** Run an async function in the page in front; it must not use anything from outside, its arguments apart. */
  const run = async (fn, ...args) => {
    const { value } = await cmd('WebDriver:ExecuteAsyncScript', { script: `const done = arguments[arguments.length - 1]; (${fn})(...arguments).then((v) => done({ v }), (e) => done({ e: String(e) }));`, args, sandbox: null, newSandbox: false });
    if (value?.e) throw new Error(value.e);
    return value?.v;
  };
  const go = (url) => cmd('WebDriver:Navigate', { url });
  const tab = async () => { const { handle } = await cmd('WebDriver:NewWindow', { type: 'tab', focus: true }); await cmd('WebDriver:SwitchToWindow', { handle, focus: true }); return handle; };
  const front = (handle) => cmd('WebDriver:SwitchToWindow', { handle, focus: true });
  const here = async () => (await cmd('WebDriver:GetWindowHandle')).value;
  /** The mouse, over these points one after the other. */
  const mouse = (points) => cmd('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: points.map(([x, y]) => ({ type: 'pointerMove', x, y, duration: 20 })) }] });
  /** The keyboard, into what has the focus. */
  const type = (text) => cmd('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'k', actions: [...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] });
  return { run, go, tab, front, here, mouse, type, close, page: (path) => `moz-extension://${UUID}/${path}` };
}
