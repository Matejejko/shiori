# Working on Shiori

Personal MV3 extension (Chromium ≥123, Firefox ≥128): vanilla ES modules, no build step, no runtime
dependencies. The owner uses it full time on two PCs that sync through their own OpenCloud, so a bug
here can damage their real library. README.md explains how it works.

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
- **Versions:** bump `version` in manifest.json for a release. The next stable release is 1.0.0. Set `latest` in
  sites.json to it only after the owner says the GitHub release is published: every install reads it.

## Tests

```bash
node --test test/*.test.mjs
```

Unit tests, plus headless Chromium e2e (Playwright). The sync tests against a real OpenCloud run when
`test/opencloud/start.sh` is up, or when `SHIORI_DAV_ENV` points to its env file; otherwise they are
skipped. Run the full suite, OpenCloud included, before anything goes to `main`.
