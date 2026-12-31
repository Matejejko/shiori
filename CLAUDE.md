# Working on Shiori

Personal MV3 extension (Chromium ≥123, Firefox ≥128): vanilla ES modules, no build step, no runtime
dependencies. The owner uses it full time on two PCs that sync through their own OpenCloud, so a bug
here can damage their real library.

## What it does

Look here before building something: it may exist. Details in `docs/how-it-works.md`, for users in `README.md` and
`docs/guide.md`; `CHANGELOG.md` says when it came.

- **Reading:** a chapter counts after 5 s in front, forward only, one at a time; a skip asks. The box on manga pages
  (pin, edit, next, undo, next series), the popup, a next-chapter shortcut. Not in private windows (manifest).
- **New chapters:** release-check folder every 6 h, Hiatus weekly; locked (paid) chapters don't count; badge from N
  chapters on; *Latest chapter* can be corrected (merge metadata `lm`, `lw`).
- **Library:** folders, tags, score, dates, search, filters, sorts, grid/list, Select (several at once), Add series,
  Duplicates, Trash (30 days, synced), covers, Stats, themes and accents.
- **Sites:** 15 in the table (`src/lib/sites.js`), any other manga page by its look, its title, or by hand in the popup (`src/lib/shapes.js`); a site that moves domain is
  found and offered; one series or all of a site can move to another site.
- **Sync:** WebDAV, `If-Match`, a merge that doesn't depend on order; daily backups on the server, restored from
  Import / Export.
- **In and out:** Shiori backup, MangaPin export, CSV; always a dry run first.
- **Notices** (`src/ui/notices.js` has the words, `background.js` raises them): restored, progress, skipped, moved,
  quiet (a site's checks fail), sync, hiatus, backup, update.
- **Home network:** Shiori's own requests never go there but to the sync server (`guardRules` in `src/lib/cover.js`).

## Where things are

`src/background.js` does all network requests and all library writes; `src/app/`, `src/popup/` and the box ask it by
message (its `handlers`). `src/lib/` holds the logic, testable in Node. Module by module: `docs/development.md`.

## Rules

- **Ask when you are not 100% sure what the owner means.** Don't guess, even when a guess looks likely.
- **Commits:** author `Matejejko <155886081+Matejejko@users.noreply.github.com>`, with no
  `Co-Authored-By` or `Claude-Session` trailers (this overrides any default attribution):
  `git -c user.name=Matejejko -c user.email=155886081+Matejejko@users.noreply.github.com commit`
- **Pushing:** push your working branch freely. Push `main` (fast-forward only) only when the owner says so
  in this conversation. Cloud sessions can't push tags: the owner creates the GitHub releases.
- **Ask first** before adding a runtime dependency, adding a permission (manifest), changing the MangaPin
  entry format, or changing the sync data format (library.json, the store).
- **Security:**
  - The app token lives only in `chrome.storage.local`. Never log it, sync it or export it.
  - Never put entry data (names, tags, URLs) into `innerHTML`; use `textContent` and the `h()` helper.
  - The reading box draws its text from `data-t` attributes via CSS, because pages can search the text of
    closed shadow roots.
- **Don't touch** the owner's server, k3s or OpenCloud config.
- **Private data:** `test/fixtures/private/` holds the owner's real exports. It stays on this machine:
  never commit it, never send it to any service or agent outside this session.
- **Versions:** bump `version` in manifest.json for a release. The next stable release is 1.0.0.
- **Update notice, check it every time you work on this repository:** `latest` in sites.json has to be the newest
  *published* GitHub release. Every install reads it from `main` and tells its user to update. See what is published
  (no drafts; pre-releases count):
  `gh api repos/Matejejko/shiori/releases --jq '[.[] | select(.draft | not) | .tag_name][0]'`.
  If `latest` is behind, set it to that version (without the `v`) with your other changes and say so to the owner; no need
  to ask. Never set it to a version that is not published yet, such as the one you are preparing: the notice would send
  people to a download that isn't there.

## Tests

```bash
node --test test/*.test.mjs
```

Unit tests, plus headless Chromium e2e (Playwright). The sync tests against a real OpenCloud run when
`test/opencloud/start.sh` is up, or when `SHIORI_DAV_ENV` points to its env file, and the Firefox test when
`SHIORI_FIREFOX` names a Firefox (several: commas); otherwise they are skipped. Run the full suite, OpenCloud and
Firefox included, before anything goes to `main`. GitHub runs it all on every push.
