// Copy diagnostics goes into public bug reports: it must never carry anything from the library or the
// sync settings beyond counts and states.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnostics, scrub } from '../src/lib/diagnostics.js';

const now = Date.UTC(2026, 11, 21, 12);
const cfg = { davUrl: 'https://cloud.example.net/remote.php/dav/files/alice/', user: 'alice', autoSync: true, releaseChecks: true, releaseFolder: 1, pageIndicator: true, boxMode: 'compact', boxSide: 'right' };
const entries = [
  { id: 'aaaaaaaaa1', siteId: 'asura', slug: 'secret-series-7de80a82', name: 'My Secret Series', url: 'https://asurascans.com/comics/secret-series-7de80a82' },
  { id: 'aaaaaaaaa2', siteId: 'asura', slug: 'other-title', name: 'Other Title', url: 'https://asurascans.com/comics/other-title' },
  { id: 'aaaaaaaaa3', siteId: 'private-manga.example.org', slug: '/manga/hidden', name: 'Hidden Read', url: 'https://private-manga.example.org/manga/hidden' },
];

test('diagnostics: versions, counts and states, nothing from the library or the sync settings', () => {
  const text = diagnostics({
    version: '9.8.7', browser: 'Mozilla/5.0 Chrome/140', cfg, hasToken: true,
    sync: { lastOk: now - 3 * 3600e3, lastAttempt: now - 3600e3, lastError: 'The server refused this username and app password: check both (401, PROPFIND https://cloud.example.net/remote.php/dav/files/alice/) (alice)' },
    entries, covers: 2, now, allSites: true,
    health: { asura: { ok: now - 86400e3, fail: { at: now - 7200e3, kind: 'blocked', error: 'https://asurascans.com/comics/secret-series-7de80a82 answered with a bot check' } } },
    relerr: { aaaaaaaaa1: { error: 'blocked' }, aaaaaaaaa3: { error: 'layout' } },
  });
  for (const line of ['Shiori 9.8.7', 'Site access: all sites', 'Sync: set up (WebDAV), automatic on', 'Last sync: 3 h ago, last attempt 1 h ago',
    'Last sync error: The server refused this username and app password: check both (401, PROPFIND <address>) (<user>)', 'Library: 3 series, 2 covers, 2 with a failing check',
    'asura: 2 series, blocked, 1 failing, last failure: blocked 2 h ago', 'other sites: 1, 1 series, 1 failing']) assert.ok(text.includes(line), `missing: ${line}\n${text}`);
  for (const secret of ['Secret', 'secret-series', 'Other Title', 'other-title', 'Hidden', 'hidden', 'private-manga', 'example.org', 'cloud.example.net', 'alice', 'asurascans.com', 'bot check']) {
    assert.ok(!text.includes(secret), `diagnostics leak "${secret}":\n${text}`);
  }
});

test('diagnostics: without sync, and the scrubbing of error text', () => {
  const text = diagnostics({ version: '1.0.0', browser: 'x', cfg: { ...cfg, davUrl: '', user: '' }, entries: [], now, allSites: false });
  assert.match(text, /Sync: not set up/);
  assert.match(text, /Site access: not granted/);
  assert.doesNotMatch(text, /Last sync/);
  assert.equal(scrub('GET http://localhost:8080/x failed for bob on cloud.example.net', { davUrl: 'https://cloud.example.net/dav/', user: 'bob' }), 'GET <address> failed for <user> on <server>');
});

test('error text: a short username is hidden only as a word of its own; a cover file is not named', () => {
  assert.equal(scrub('some name of me failed: 1234-0123456789abcdef0123456789abcdef.webp', { user: 'me' }), 'some name of <user> failed: <cover>');
});
