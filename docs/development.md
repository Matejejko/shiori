# Developing Shiori

Vanilla ES modules, no build step, no runtime dependencies. Chromium first; the manifest also
loads in Firefox 128+.

## Tests

```bash
node --test test/*.test.mjs
```

(Name the files: a bare `node --test` runs every `.js` file under `test/`, including the thousands in
`test/nextcloud/server/` once `test/nextcloud/start.sh` has downloaded Nextcloud.)

- **Your real export is not in this repo** (personal data). Put it at `test/fixtures/private/MangaPin*.json`
  (gitignored) or set `SHIORI_EXPORT=/path/to/export.json`; every fixture-driven test (import keeps every entry byte for byte, backup
  restore, MD5 of every cover key, adapter round trip of every entry, headless import) then runs on
  it too. Until then they run on `test/fixtures/synthetic-export.json` (same shape: 103 entries, 91 covers,
  8 dangling cover references; regenerate with `node tools/make-fixture.mjs`).
- **WebDAV integration** (two devices, interleaved edits, real 412s): `test/opencloud/start.sh`
  starts a throwaway OpenCloud on `127.0.0.1:9200` (linux/amd64 binary from the official image) and
  writes `test/opencloud/env`; or set `SHIORI_DAV_URL`, `SHIORI_DAV_USER`, `SHIORI_DAV_TOKEN`. Skipped otherwise.
  For Nextcloud: `test/nextcloud/start.sh` (needs PHP 8.2+ with SQLite; downloads Nextcloud once, serves it
  on `127.0.0.1:9300`), then `SHIORI_DAV_ENV=test/nextcloud/env node --test test/sync.test.mjs`.
- **Headless Chromium e2e** needs Playwright (`npm i -D playwright`, dev only). Skipped otherwise. Its
  browser reaches no real site: every name but this machine's (and the sync tests' server) resolves to
  nowhere. It can't see Chrome stop the worker after 30 s without an extension API call either (waiting on a
  fetch doesn't count): Playwright's DevTools session on the worker turns that stop off. Long network work in
  the worker runs inside `keepingAlive()` for that reason; check such changes with Chromium launched by hand.

GitHub runs the whole suite, with Playwright and OpenCloud, on every push and pull request
(`.github/workflows/test.yml`); a run where anything was skipped fails.

## Layout

```
manifest.json
src/background.js        all network I/O and all library writes (tracking, sync, release checks, pinning)
src/lib/                 pure modules: mangapin (MangaPin's format + tag table), mangapin-import (the one
                         MangaPin -> Shiori conversion), labels (tag names), merge, library, store, sync, webdav,
                         adapters + sites (site table), sitehealth (sites that stop working or move), tracker,
                         releases, cover, stats, page-indicator (the box on manga pages, injected by the
                         background), md5, base64
src/ui/                  shared UI: dom (safe DOM helper, theme), base.css (tokens), theme-boot (look before paint),
                         notices (the notices at the top right)
src/popup/  src/app/     UI (DOM built with textContent only — no innerHTML anywhere); the library page is one module per
                         tab: app (tabs, loading), grid, editor, stats-view, io-view, settings-view, sites-view, move-all,
                         duplicates-view, trash-view, shared
test/                    node:test suites, fakedav (in-process WebDAV server), fixtures (incl. saved live site
                         responses), OpenCloud / Nextcloud scripts
tools/shiori-to-mangapin.html  Shiori backup / server snapshot -> MangaPin export (one self-contained page,
                         runs offline in any browser, uploads nothing; not part of the extension)
tools/make-fixture.mjs   synthetic export generator
tools/pack.sh            zips only the extension (manifest, LICENSE, icons, src) as shiori-<version>.zip
```
