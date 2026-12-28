# Contributing to Shiori

Shiori is a small, personal project. Bug reports, broken-site reports and fixes are welcome. Before you
build a bigger feature, open an issue first, so we can agree on it before you spend time on it.

## Report a problem

- **A site stopped working:** use the **A site stopped working** issue form. Give a series page of that
  site (no personal data).
- **Anything else:** use the **Something else is wrong** form.
- In both, paste the text from **Copy diagnostics** (☰ → Sync settings → Status). It has your Shiori and browser
  version and how each site and the last sync did. It has no series names, addresses, server, username
  or password, and the page shows all of it: read it before you paste it.
- **Security problems:** don't post the details in a public issue. Report them privately through
  GitHub's **Report a vulnerability** (the repository's Security tab) if it is offered there; otherwise
  open an issue without the details and ask for a private way to send them.

## Before you change code

- **Ground rules:** vanilla ES modules, no build step, no runtime dependencies. Chromium 123+ first,
  Firefox 128+ from the same files.
- **Run it:** `chrome://extensions` → **Developer mode** → **Load unpacked** → this folder. After a
  change, press ↻ on Shiori's card and reload the pages you test on.
- **Tests and code layout:** [docs/development.md](docs/development.md). Run the whole suite before you
  open a pull request:

  ```bash
  node --test test/*.test.mjs
  ```

  The browser tests need Playwright (`npm i -D playwright`), and the sync tests a throwaway OpenCloud
  (`test/opencloud/start.sh`), and the Firefox test a Firefox (`SHIORI_FIREFOX=/path/to/firefox`). Each is skipped
  when missing; say so in your pull request. GitHub runs everything, with all three, on every push and pull request (`.github/workflows/test.yml`).
- **Ask first** (open an issue before you code) for:
  - a new permission in `manifest.json`;
  - a runtime dependency;
  - a change to the entry format (entries keep MangaPin's shape);
  - a change to the sync format (`library.json` and the local store).

## Fix or add a site

- The site table is `src/lib/sites.js`: domains, address patterns, where chapters and covers come from.
  The page parsers are in `src/lib/adapters.js`.
- **A site moved to a new domain of its name** (comix.to → comix.ws): add the domain to `sites.json`.
  Every Shiori reads it once a day, so no new version is needed. A domain under another name needs a
  change in `sites.js` and a new version.
- **A site changed its pages:** save the page that broke (a series page, or the API answer) in
  `test/fixtures/sites/`. Remove anything personal first: account names, tokens or cookies in scripts.
  Then change the parser, and add a test that reads the saved page and fails without your fix (see
  `test/adapters.test.mjs` and `test/sites-live.test.mjs`).
- **Parsers must stay fast on hostile pages.** No regular expression that can backtrack over the whole
  page: scan tag by tag, as the existing helpers in `adapters.js` do. A 300 KB page of unclosed tags must
  stay under a few hundred milliseconds.
- Shiori asks sites politely: one request at a time per site, 1.5 s apart. Keep it that way.
- Shiori tracks and checks series. It doesn't show, proxy or download chapters.

## Code rules (they protect people's data)

- **Never put entry data or page text into `innerHTML`** (names, tags, addresses). Build the DOM with
  `h()` from `src/ui/dom.js`, which sets `textContent`.
- **The reading box** on manga pages draws its text from `data-t` attributes through CSS, because pages
  can search the text of closed shadow roots. Keep new text in the box that way.
- **The WebDAV app password** lives only in `chrome.storage.local`. Never log it, sync it, export it or
  put it in diagnostics.
- **All network requests and library writes happen in `src/background.js`.** The pages and the popup
  ask it by message.
- **The merge's promise:** newer reading and edits are never rolled back, and a deleted series stays
  deleted. A change to syncing or importing needs tests in `test/merge.test.mjs` or
  `test/sync.test.mjs` that show it still holds.
- **Never commit personal data.** Your real exports go in `test/fixtures/private/`, which git ignores.

## Commits and pull requests

- One fix or feature per commit, with its test. The test should fail on the code before your change.
- **Commit title:** `Area: what changed for the user`, for example "Sync: a folder rename isn't undone
  by a clock running ahead". The body says what went wrong, for whom, and what changed.
- Keep pull requests small, and say how you tested: the suite, and any sites you tried by hand.

## License

By contributing, you agree that your contribution is licensed under the project's license,
GPL-3.0-or-later.
