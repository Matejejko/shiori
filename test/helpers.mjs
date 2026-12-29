import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = join(here, 'fixtures');

/**
 * Every MangaPin export the fixture-driven tests run against:
 *  - test/fixtures/synthetic-export.json (committed, generated)
 *  - test/fixtures/private/*.json       (gitignored: put your real export here)
 *  - $SHIORI_EXPORT                      (path to an export anywhere)
 */
export function exportFixtures() {
  const list = [];
  const add = (p) => list.push({ name: basename(p), path: p, text: readFileSync(p, 'utf8') });
  add(join(FIXTURES, 'synthetic-export.json'));
  const priv = join(FIXTURES, 'private');
  if (existsSync(priv)) for (const f of readdirSync(priv).sort()) if (f.endsWith('.json')) add(join(priv, f));
  if (process.env.SHIORI_EXPORT) add(process.env.SHIORI_EXPORT);
  return list;
}

export function realExportPresent() {
  return exportFixtures().length > 1;
}

/** Deterministic PRNG for property tests. */
export function prng(seed = 42) {
  let s = seed >>> 0;
  const next = () => ((s = (s + 0x6d2b79f5) >>> 0), (() => {
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  })());
  return {
    next,
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    bool: (p = 0.5) => next() < p,
  };
}

/** WebDAV server for integration tests: env vars, $SHIORI_DAV_ENV (e.g. test/nextcloud/env) or test/opencloud/env. */
export function davEnv() {
  const env = { url: process.env.SHIORI_DAV_URL, user: process.env.SHIORI_DAV_USER, token: process.env.SHIORI_DAV_TOKEN, name: process.env.SHIORI_DAV_NAME || 'opencloud' };
  const file = process.env.SHIORI_DAV_ENV || join(here, 'opencloud/env');
  if (!env.url && existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^(\w+)=(.*)$/.exec(line.trim());
      if (!m) continue;
      const v = m[2].replace(/^"(.*)"$/, '$1');
      if (m[1] === 'SHIORI_DAV_URL') env.url = v;
      if (m[1] === 'SHIORI_DAV_USER') env.user = v;
      if (m[1] === 'SHIORI_DAV_TOKEN') env.token = v;
      if (m[1] === 'SHIORI_DAV_NAME') env.name = v;
    }
  }
  return env.url && env.user && env.token ? env : null;
}

/** Playwright (dev-only): local node_modules first, then a global install. */
export async function loadPlaywright() {
  try { return (await import('playwright')).default ?? (await import('playwright')); } catch { /* fall through */ }
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return createRequire(join(root, 'noop.js'))('playwright');
  } catch { return null; }
}

/** Headless Chromium with this checkout's Shiori loaded, in a profile of its own. */
export function launchShiori(pw, profile, env = null) {
  return pw.chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium',
    acceptDownloads: true,
    // covers.e2e.example: the test's image server on this machine (Shiori refuses local addresses for covers);
    // github.com: a tab Shiori opens there (the update notice) goes nowhere (behind an HTTPS proxy, which
    // resolves names itself, it does load the page)
    // e2e-drop/e2e-big.example: a site on this machine that cuts its pages off or sends too much
    // e2e-redirect.example: a site on this machine that sends Shiori on to the home network
    // everything else: nowhere (no proxy either), but this machine and the WebDAV server of the sync tests. The
    // extension checks series and finds covers by itself: run with a real export, it would ask the real sites
    args: [`--disable-extensions-except=${dirname(here)}`, `--load-extension=${dirname(here)}`, '--no-proxy-server',
      '--ignore-certificate-errors', // (an https site on this machine has a certificate made for the test)
      `--host-resolver-rules=MAP covers.e2e.example 127.0.0.1, MAP github.com 127.0.0.1, MAP e2e-drop.example 127.0.0.1, MAP e2e-big.example 127.0.0.1, MAP e2e-redirect.example 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1${env ? `, EXCLUDE ${new URL(env.url).hostname}` : ''}`],
  });
}

// ---- comparing libraries with the files they came from ---------------------------------
// What a library keeps of a MangaPin file: its entries in order (byte for byte, except that tag
// numbers become names) + the covers they reference.
import { entryFromMangaPin } from '../src/lib/mangapin-import.js';
const sortKeys = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
export function mangapinContent(text) {
  const d = JSON.parse(text);
  const imgs = {};
  for (const e of d.entries) if (typeof e.img === 'string' && e.img in (d.imgs || {})) imgs[e.img] = d.imgs[e.img];
  return JSON.stringify({ entries: d.entries.map(entryFromMangaPin), imgs: sortKeys(imgs) });
}
export function backupContent(text) {
  const d = JSON.parse(text);
  return JSON.stringify({ entries: d.library.entries, imgs: sortKeys(d.covers) });
}
export async function storeContent(store) {
  const { exportBackup } = await import('../src/lib/library.js');
  const lib = await store.loadLibrary();
  const covers = await store.getCovers(await store.coverKeys());
  return backupContent(exportBackup(lib, (k) => covers.get(k)));
}
