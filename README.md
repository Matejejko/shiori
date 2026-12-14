# Shiori

Personal Manifest V3 manga tracker: pin series, follow your reading automatically, check for new
chapters, and sync your library to your own cloud over WebDAV (OpenCloud, Nextcloud, …). The data format
is Shiori's own (versioned); entries keep MangaPin's field names, so a MangaPin export imports without
losing anything. Export writes a Shiori backup.

Vanilla ES modules, no build step, no runtime dependencies. Chromium first; the manifest also
loads in Firefox 128+.

## Install

- **Chrome / Chromium / Brave:** `chrome://extensions` → Developer mode → *Load unpacked* → this folder.
- **Firefox 128+:** `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on* → `manifest.json`.
  Temporary add-ons disappear on restart; a permanent install needs the add-on signed (unlisted on
  AMO) or Developer Edition/Nightly with `xpinstall.signatures.required=false`. Firefox also asks
  for site access separately: Library → Settings shows a *Grant access* button when it is missing.

Permissions: `storage`, `unlimitedStorage`, `alarms`, `tabs` (tab URLs, for tracking), `scripting`
(read the series name and cover URL when pinning), and host access (release checks, covers, your server).
All network requests come from the background worker; covers from CDNs that insist on the page as Referer
can't be fetched, and such series are pinned without a cover.

## Set up sync

Sync needs a cloud that speaks **WebDAV**; there is no Shiori server. Library → ☰ → Sync settings →
*Help: how to set it up* explains all of this inside Shiori too.

1. In your cloud, make an **app password** (app token) for Shiori:
   - **OpenCloud:** Settings → App Tokens (or `opencloud auth-app create --user-name <you> --expiration 8760h`).
   - **Nextcloud:** Personal settings → Security → Devices & sessions → *Create new app password*.
   - **Other WebDAV:** its password or app password.
2. Library → ☰ → Sync settings: the server address, username, app password → *Test connection* → *Save*.
   The bare address (`https://cloud.example.com`) is enough for OpenCloud, Nextcloud and ownCloud: Shiori
   tries `/remote.php/webdav/` and `/dav/files/<user>/`. Anything else: the full WebDAV address. Same
   server and username on every device.
3. Sync runs 5 s after every change and every 15 min; the library lives in `/Shiori/`:
   - `library.json` — entries + tombstones + labels + merge metadata (`format: shiori-library`, `version`).
     A device that meets a newer `version` stops syncing and asks to be updated instead of rewriting it.
   - `covers/<bytes>-<md5>.webp` — content-addressed covers, uploaded once, never deleted
   - `backups/library-YYYY-MM-DD.json` — the server's `library.json` as it was before the first change of
     each day, plus `library-…-before-import.json` before the push that follows a *replace* import; the
     newest 14 are kept. **This is the undo** (deletes are final and spread everywhere): download one from
     your cloud and Import → *Replace* with it. Its covers come from the server.

### What works

| Cloud | |
|---|---|
| OpenCloud 9.2, Nextcloud 35 (on Apache and on PHP's server), ownCloud 10.15, ownCloud Infinite Scale 7, Apache 2.4 `mod_dav`, WsgiDAV | **Yes**, the full sync test suite passes against each |
| nginx 1.24 WebDAV, rclone `serve webdav`, SFTPGo 2.6 | **Yes, one sync later:** they ignore `If-Match`, so when two devices write in the same second one overwrites the other on the server. Nothing is lost (each device keeps its data and merges it back on its next sync); tested |
| Hosted WebDAV (Koofr, pCloud, Infomaniak kDrive, Yandex Disk, Hetzner Storage Box, …), Synology / QNAP WebDAV | Should work (plain WebDAV); not tested: they need an account or the device. kDrive and pCloud run Apache, whose habits below Shiori handles |
| Google Drive, Dropbox, OneDrive, iCloud, Proton Drive, MEGA | **No**: no WebDAV. Each would need its own sign-in (OAuth) and sync code |
| The browser's own sync (`storage.sync`) | **No**: about 100 KB in total, far too small for a library with covers |
| `http://` servers other than `localhost` | **No**, refused: the password would travel unencrypted |

What a server must do: answer WebDAV with ETags, and honour `If-Match` (stale ETag → 412) for the safest
sync. Shiori copes with the habits below; `test/fakedav.mjs` reproduces each, and `test/sync.test.mjs` runs every
sync scenario against each.

   Each device drops covers that no series uses any more (deleted series); the server keeps them all.

The token is stored only in `chrome.storage.local` (`secret`), never in synced data, never logged, only
sent over https (plain http is refused except to `localhost`), and never sent to a different server than
the one it was saved for (*Test connection* and *Save* both refuse; enter the new server's token).

### Certificates

Browser extensions cannot bypass certificate errors (there is no "accept the risk" for `fetch`), so a
server with a self-signed certificate fails with a network/TLS error until the browser trusts it. Options
(all on the server side):

- **A proper certificate** for a name you control (e.g. Let's Encrypt with a DNS-01 challenge, which also
  works for a private IP). Trusted everywhere, no per-device setup.
- **Your own CA** (e.g. mkcert) installed on every device (macOS Keychain, `trust anchor` on Linux).
  Firefox needs `security.enterprise_roots.enabled=true` or its own import.
- **Tailscale HTTPS** (`*.ts.net` certificate), with the server configured to use that name.

Reverse proxies such as Traefik serve a self-signed *default* certificate that changes on every restart:
trusting it once is not enough. Wildcard-DNS names like `*.sslip.io` need public DNS; resolvers with
DNS-rebinding protection drop their private answers, even on your LAN.

## How data is kept

- Entries are stored as raw JSON strings (`e:<id>`). `chrome.storage.local` returns objects with
  **alphabetically sorted keys**; strings keep each entry exactly as imported.
- Unknown entry fields survive import → edit → sync → backup.
- Covers referenced by a MangaPin entry but missing from its `imgs` (MangaPin loses some) are kept as
  references and reported in the import dry run. Covers no entry references are not imported.
- `folder` and `type` are numbers (MangaPin's); Settings → Labels names the folders (synced), types are
  fixed (Comic, Novel, Anime).
- `tags` are names — every genre the site lists when you pin, cleaned up: one spelling per tag (case,
  accents and other languages' names of MangaPin's genres count as the same tag), all-caps/all-lowercase
  names capitalised. Inside Shiori tags are only ever names.
- **MangaPin has exactly one way in:** `src/lib/mangapin-import.js` turns a MangaPin export (Import →
  MangaPin export) into Shiori's form — tag numbers become names, MangaPin's `ts` becomes the edit time.
  Nothing else in Shiori reads MangaPin's numbers; tools/shiori-to-mangapin.html is the way back.
- `library.json` is format 4 since 0.5.0: it adds `sites`, the domain each built-in site is used on
  (Settings → Sites). Format 3 files still read; a Shiori before 0.5.0 refuses format 4 and stops syncing
  until it is updated.
- Data from Shiori before 0.3 (`library.json`, snapshots or backups below format 3, browser storage
  without `v: 2`) is refused with a message, never misread. To move a device from 0.2: remove and
  reinstall Shiori there, then let it sync (or import a 0.3 backup).
- Export: `Shiori-DDMMYYYY.json` (local date), a Shiori backup: `{format: "shiori-backup", version,
  library: <same as library.json>, covers: {key: base64}}`. Importing it merges like another device that
  synced (edit times and deletes included), or replaces as below. MangaPin can't read it.

## How merging works (and where it deviates from the original plan)

Per entry id, every field group is a max over a total order, so the merge is commutative,
associative and idempotent (property-tested), and every device converges.

| group | rule |
|---|---|
| `progress` | furthest chapter read **since the last manual correction** |
| `latest` | max by (chap, ts) |
| `next` | max by ts |
| everything else | field by field: the side that edited *that field* last wins |
| `ts` | max |
| tombstone | a delete is final on every device: later reads or edits elsewhere don't undo it; only a *replace* import that has the series restores it |

**One series, one entry.** A series is identified by site + series slug (ignoring the rotating parts some
sites put in their URLs), not by MangaPin's random id. If the same series ends up under two ids — pinned on
two devices before they synced, or imported from a file that has it under another id — both are merged with
the rules above into the one with the smaller id, and the other is deleted. Every device does the same, so
they converge on the same single entry. Importing `xyz` at chapter 22 into a library that has `xyz` at
chapter 12 therefore gives one `xyz` at chapter 22 (and a correction made after the file's reading still wins).
One race has no single right answer: you delete a series on one PC while the other PC, not synced yet,
pinned it again under its own id. If the two pins had already met (synced), the delete covers both; if
not, the other pin stays, like a pin made after the delete. Which happens depends on who synced first, so
this part is not order-independent; every PC still ends with the same library, since all go through the server.

**Clocks.** Every decision above compares device timestamps. A device whose clock is more than 10 min off
the server's (`Date` header) refuses to sync and says so, instead of silently winning or losing every conflict.

Offline edits of *different* fields on two devices (folder on one, tags on the other) both survive; the
same field edited on both: the later edit wins. Tombstones (deleted ids) are
kept forever, ~30 bytes each: without one, a device that still has the series would upload it again.

Two deliberate deviations from "progress by newer progress.ts, rest by newer ts":

1. **Progress = furthest read since your last correction.** Plain "newer progress.ts wins" regresses
   progress in exactly your setup: the desktop that was offline for days reads chapter 35 of a series
   you already read to 50 on the laptop → its *newer* chapter 35 wins. Shiori treats every progress value
   as a read event and takes the highest chapter among events at or after the latest manual correction
   (popup/editor "Set"). So stale reads can't pull you back, a correction wins even when it goes backwards,
   and reads made after a correction on a device that hadn't seen it yet still count. To stay associative it
   keeps the few non-dominated (chapter, time) events in the sidecar (`pf`); with forward-only tracking that
   list is almost always empty.
2. **Rest time ≠ entry.ts.** Release checks and tracking must bump `entry.ts` (MangaPin's invariant
   `ts ≥ nested ts`). With "rest by newer ts", a release check on the desktop would silently overwrite a
   folder/tag edit made on the offline laptop. Shiori keeps the time of the last *user edit* of the rest
   fields in a sidecar (`meta`), next to the entries in its own storage and `library.json`.

Import: choose what the file is — **Shiori backup** (default; also a server snapshot) or **MangaPin
export**; a file of the other kind is refused with a hint. Modes (both show a dry-run summary first; applying re-checks it and asks again if a sync changed
the library meanwhile):

- **merge**: file entries merge in exactly like a sync. Series you deleted (on any device) are *not* re-added
  from a Shiori backup. A **MangaPin** export gives every series new ids each time it is made, so a series
  you deleted in Shiori is listed under *Added* in the dry run and would come back: check that list
  before applying.
  For series in both, MangaPin's `ts` counts as the edit time of name/folder/tags (MangaPin also bumps
  `ts` on its own release checks, so a later MangaPin export can win over an older Shiori edit).
- **replace**: the file decides *which series exist*: everything not in the file is deleted on all devices,
  deleted series in the file come back, and the file's order becomes the library's. Shiori syncs first, so
  series that so far only exist on another device are included. Per entry it still merges like sync: it never
  rolls back reading or newer edits.

Covers whose bytes don't match their `local:<bytes>:<md5>.webp` key are kept locally but not synced
(the dry run counts them). If your real export shows many of those, MangaPin derives the key differently
than assumed here — tell me.

### Server quirks Shiori handles

- **Compressed ETags (Apache `mod_deflate`: ownCloud 10, Nextcloud on Apache, likely kDrive / pCloud).** A
  compressed answer's ETag gets `-gzip` (`-br` with `mod_brotli`), browsers always ask for compression, and
  `If-Match` with that ETag never matches: every update would fail. Shiori strips the suffix.
- **Weak ETags right after a write (Apache `mod_dav`).** For one second after a write the ETag is `W/"…"`,
  and `If-Match` never matches a weak one. After a 412 on a weak ETag Shiori waits 1.1 s before reading again.
- **409 for a stale `If-Match` (ownCloud Infinite Scale 7)** instead of 412: treated as a conflict when the
  upload carried `If-Match` (without it, 409 still means the folder is missing).
- **Lockout after failed logins (Nextcloud).** After a refused password (401/403) automatic sync pauses until
  you *Save* or press *Sync now*; otherwise every chapter you read would be one more failed login.


OpenCloud 9.2 **ignores `If-None-Match: *`** on PUT (it overwrites with 204 instead of 412). Shiori
therefore reads `library.json` back after creating it and re-merges if another device won the race;
anything still lost in that window is re-uploaded by the next sync because no device ever discards its
local data. `If-Match` works correctly (stale ETag → 412, atomic under parallel writers) and is what
every later write uses.

Nextcloud (35, local storage) can give a file written in the same second as the one before it **the same
ETag** (it hashes mtime in seconds, inode and size, and the inode gets reused). A device that compared
ETags only would then think nothing changed and miss the other device's sync. Shiori's no-op check
also compares the file size and reads `library.json` in full at least once an hour.
Its brute-force protection also answers 429 to every login from an address after repeated wrong passwords.

rclone's `serve webdav` ignores `If-Match` too (writes over a newer file with 201). Two devices that write in
the same second: the later one replaces the other's write on the server, and the other device's changes come
back with its next sync (it never discards its local data, and merges are repeatable).

## Stats

Library → ☰ → Stats. **Reading log**: chapters read today, in the last 7 days, this month and this year,
your reading streak, and a 12-week chart — counted on every device (pinned series, and unpinned ones on
known sites) and synced, so it is your total. Stored as one number per device per day you read
(`library.json` → `days`, ~20 bytes each); there is no per-chapter history. Counting starts with this
version. Below it: totals from your library (chapters read, waiting, folders, sites, tags, scores).
Time is an estimate (2.5 min per chapter), not measured.

Everything on the Stats page is the same on every synced device: the library, the reading log and the
read-before-pin memory (series you read without pinning on a known manga site — never other sites, so a
"chapter-4" page of anything else is not remembered or synced: furthest chapter per series, the newest
100, 30 days) all live in `library.json`. So a series you started unpinned on one PC and pin on the other
starts at the right chapter there.

## How reading is tracked

A chapter page of a pinned series counts as read once it has stayed open **5 seconds** (a site's script
flicking the address through chapters counts nothing). Progress only moves forward. A chapter more than
one past everything Shiori knows (your progress, the newest chapter) is **not saved** right away: a page
script could have set that address. Shiori asks the site's chapter list at once and saves it if the
chapter is there; otherwise the box on the page says *not saved* with a **Save ch N** button.

## Notices

When a sync or import changes something you may not expect, a notice appears at the top right of the
library page and the popup, in your accent colour, and stays until you press × (keep the change) or its fix:

- **A deleted series came back** (a backup was imported on another device): **Delete it again**.
- **Older progress came back**: a series you deleted and pinned again got its old chapter from a leftover
  copy (an old export, a device that was offline): **Set back to ch N**.

- **A site moved?** a built-in site stopped working and another domain of it shows your series:
  **Switch to …** (see Sites that move). × means not now: no notice for that domain for a week.

Reading on your other device is not a notice. Notices are kept on this device only (the newest 20).

## Reading indicator on manga pages

On a series or chapter page of a site Shiori knows (or any page of a series you pinned), a box near the
bottom-right corner (or left: Settings) shows where you are. On "Follow the system" it takes the page's
light or dark look.

**Other manga sites** get the box too, with Pin, the next chapter and tracking once pinned. Shiori has no
adapter for them, so it asks the page itself. The box shows only when all of these hold:
- the address looks like a series (`/manga/title`, `/series/title`, …) or a chapter of one (`…/title/chapter-12`,
  `…/chapter/12`, `…/title-chapter-12`),
- the page links to that series' chapters (a chapter page: to its series page or another chapter),
- and the site calls itself a manga site somewhere: title, description, site name or host name (manga,
  manhwa, manhua, webtoon, comic, scans, toon). A book or documentation site with chapter-N pages gets no box.

Checked on manganato.gg, kunmanga.online and nyxscans.com (2026-12). Sites whose chapter addresses don't
name the series or the chapter (mangadot's `/chapter/3355938`) can't be followed from the address and get
no box. Start points at chapter 1 only when the page links it: these sites often list only the newest
chapters first (manganato: 99 down to 50), so their lowest link is no first chapter.

Release checks work there too: Shiori fetches the series page and reads this series' chapter links from
it. That gives the newest chapter; the next one only when the page links it (a page drawn by script, or
one listing only some chapters, may not). A page that shows no chapter list at all says *check failed*.
MangaPin's own reader (`my.mangapin.com`) is never checked: its pages have no chapter links. Nor is an address
on this machine or your home network (a series' address comes from a file or a sync, like covers below).

The box is small and grows upwards: the series and chapter on top, the buttons underneath. Its text is
12 px on phones (below 900 px wide) and grows with bigger screens: ~12.6 px on a laptop (1366 wide),
~17 px at 1920, ~18 px at 2048 (a 27" monitor at 125% scaling), at most 21 px; the small tab and the
distance from the corner grow with it. (Widths are the browser's: display scaling makes them smaller.)

- **While you read** (chapter pages, and series you never read): a **small tab** on the screen's edge with
  the ribbon, the chapter number and **›**, the next chapter one click away. It opens when the mouse comes
  near it and closes when the mouse is well away (Settings: off = on click or tap only); a click or tap
  always opens it, and × keeps it closed until the mouse has been away. It opens by itself when it needs
  you (a chapter not saved, see above). A dot on it means there is something
  in the box for you. After **Pin** or **Save** the box shows the result, then gets small again after
  4 seconds (later while the mouse is on it or you use it with the keyboard). Settings → *Style: Always full* shows the full box instead; these settings are kept
  per device, so your phone and PC can differ.
- **The main button:** on a chapter page always **Next ch N**, the chapter after this one, also when you
  re-read (on ch 8 with 14 read: Next ch 9). Sites with several groups' uploads of one series (comix) know
  only the same group's next chapter on a chapter page: where that group stops, Next comes from the chapter
  addresses the box saw on that series' list pages (every group, every list page you opened, pinned or not)
  in this browser session. Comix's full list is behind its own scrambled API, so a chapter Shiori never saw
  listed can't be linked. On comix the box then goes through the reader's own chapter list (which the
  site fills with every group's chapters around this one): **Next chapter (other group)** opens that list
  and picks the first chapter after yours. Elsewhere, if newer chapters exist, the button says **More on
  the series page** and opens it. The page's own next chapter (its `rel=next` link, comix's `next_chapter_url`) counts also across a
  skipped chapter number (ch 63 → 65 where there is no 64); plain links only when they are one chapter on. On a series page **Start reading ch 1** (not started),
  **Continue ch 23** (the chapter after the one you reached), **Continue from ch 22** (no next chapter
  known: some sites' series pages list only the first and newest) or **Newest read ✓** (you read the
  newest chapter Shiori knows). The tab's › and the keyboard shortcut go to the same place.
- **pinned:** the series name, folder and *Chapter 22 of 40* (*+18* new). On a chapter page: *reading*,
  then *saved* after 5 s; *re-reading* for an earlier one; *not saved* with **Save ch N** for a jump far
  ahead. Reading a new chapter of a series outside the release-check folder offers **Move to
  Reading** (release checks only look there).
- **caught up** (the newest chapter, read, and a release check has confirmed it is the newest): at the end
  of the page the box offers **Next: <series> ch N →**, the first of the popup's Unread list. Settings can
  turn this off.
- **Undo:** after the 5-s save the open box offers **Undo** while you are on that page (a peek is not a
  read): progress goes back, and the chapter waits with **Save ch N** in case you change your mind.
- The full box names the series Shiori matched; **Esc** closes it and gives the keys back to the page.
- **Next-chapter shortcut** (optional): Settings → Reading indicator → *Choose keys…* opens Chrome's
  shortcut page (Firefox: about:addons → ⚙ → Manage Extension Shortcuts); it goes where Continue would.
- **not pinned:** *Read up to ch 7* (from the read-before-pin memory) or *Not started*, with **Continue** /
  **Start reading** and **Pin**. Pin opens a bigger box: name (empty = from the page; typed names are kept as
  typed), folder (every folder you have; starts in the release-check folder) and the chapter to start at.
- **Edit** (pinned) opens the same bigger box to change the folder (e.g. to Completed when you finish) or
  correct the chapter; only what you change is sent. While it is open, Shiori does not redraw it, and typing
  in it does not reach the site's keyboard shortcuts (shortcut: a site listening in the capture phase still
  sees keys).

The chapter to continue with comes from what Shiori knows, else from the series page's own chapter links
(and the chapter data some sites embed), at most one chapter on; a gap gives no Continue rather than a
wrong one. × makes the box small; ☰ → **Settings** turns it off.

It lives in a closed shadow root in the extension's isolated world: the page can't read your progress from
it or restyle its inside (it can still hide or cover the box, which sits in the page; Shiori refuses to act
while the box is made invisible), and its actions (Pin, Edit, Save ch N, Move) only ever act on the series
of the tab it is on, checked again in the background.

## Appearance

☰ → **Settings** → *Appearance* sets the look of all of Shiori — library page, popup, reading indicator,
the toolbar badge: theme (follow the system / dark / light) and accent colour (Shiori's orange, Burgundy,
Pink, Purple, Blue, Teal or Green; all readable with white text, none the red Shiori uses for errors and
Delete). A pick applies and saves at once, also to the reading box on open manga pages. It is stored in
the settings and cached so each page applies it before it is drawn (no white flash in dark mode). Folder
names are set on the same page.

## Covers

Pinning takes the cover from the page you pin. A series without one — MangaPin lost some, and a few image
servers refuse requests that don't come from their own pages — gets it looked up where the site shows it:
comix's embedded page data, the asura, ezmanga and vortex APIs, valir's page data (the cover next to the
series' own address), and for every other site the page's link-preview image (`og:image`), else the image
the page marks as the series' (MangaThemesia's `itemprop="image"`). A series whose address is on this
machine or your home network is never looked up, and a cover is never fetched from there (also not
after a redirect). That happens automatically after release checks (a few series
per run, a failed site asked again after a week; off when release checks are off), or at once with
*Find cover* in the series window. *Upload image…* there takes any image file. A new cover syncs like any edit.

## Moving a series to another site

Sites go down or change domain. In a series' window: *Edit details* → the **Site** bar at the top →
**Move to another site…** → paste the series' address on the new site (series or chapter page). This is
the only way to change a series' site or address (there is no address field to type into). The series gets a new id on the new site with
your progress (as a chapter number — sites sometimes number differently, correct it with *Set* if needed),
folder, tags, score, dates, name and cover; the old id is deleted, so the dead site's chapter list can't
sync back. Reading done on the old site on a device that hadn't synced the move yet is not carried over.

## Sites that move

Scanlation sites change domains often (comix.to closed in 2026-12 for comix.ws, comix.st and comix.li).
Your series store the site and series, not the domain, so a move needs no change to them:

- **Noticing it.** A new-chapter check that fails says why: not answering, sent elsewhere (another site
  or a "we moved" page), a bot check, not found, a site error, or no chapter list (the page changed).
  When every check of a built-in site fails as *not answering* or *sent elsewhere*, Shiori looks for its
  other domains (at most twice a day per site).
- **Where it looks.** The site's other known domains, its own page that lists its working domains
  (comix: mycomix.info), its "we moved" page, a redirect to another domain of its name, and `sites.json`
  in this repository (read at most daily: add a site's new domain there and every Shiori finds it,
  no new version needed).
- **Checking.** Shiori opens up to 3 of your series of that site on each domain. A domain counts only
  when the pages show your series (by name, no bot check): a clone or parked domain doesn't.
- **Switching.** Then a notice asks: **Switch to comix.st**. The choice syncs (`library.json` → `sites`),
  every address is built on the new domain, old links still count, and series addresses stored on
  the old domain are rewritten. Nothing switches without you.

**Settings → Sites** lists every site you have series on, as this device sees it: working, checks
blocked by a bot check (reading in your browser still works), not working since when (and why), or
moved to a domain that showed your series; the last check that worked; the last time the box showed
there. **Check now** checks that site's series and looks for its other domains; for a built-in site
you can pick the domain it is used on (its own domains, or ones that showed your series).
Each card links to the site's home page (on the domain in use) and shows the site's own icon: the
background fetches it once from the site (no cookies), keeps it in this browser for a month, and
doesn't ask while new-chapter checks are off. A site that gives none (bot check) shows its first letter.

## Sites

Chapters still in paid / coin early access are not counted as out (asura, vortex, thunder, ezmanga,
valir): a series shows them as new when they are free to read, and *next* never points at a paywall.

| siteId | chapter list (no JavaScript) | notes |
|---|---|---|
| comix | **first and latest chapter only** (embedded page data); on comix.ws / .st / .li (comix.to closed) | full list API needs a token minted by obfuscated JS; chapter URLs need a per-chapter id → "next" is only set when it is the directly following chapter |
| vortex | JSON API (2 requests) | `vortexmanga.com` → `vortexscans.org` |
| thunder | chapter links in page | rotating numeric slug prefix is ignored when matching; links use the unprefixed series URL (redirects) |
| asura | JSON API `api.asurascans.com` | HTML is behind Cloudflare; rotating `-xxxxxxxx` hash ignored when matching; `asuracomic.net` URLs are rebuilt on `asurascans.com` |
| arena, kingofshojo | chapter links in page | MangaThemesia |
| rolia | JSON API (needs manga id: `rawId`, else read from the page) | |
| ezmanga | JSON API `vapi.ezmanga.org` (MangaPin's own endpoint) | site HTML is behind Cloudflare; chapter URL shape unverified |
| valir | page data (Next.js), newest first | series over 100 chapters: the newest 100 (treated as partial) |
| mangareadorg | chapter links in page, else Madara `POST …/ajax/chapters/` | |
| kagane | — | Cloudflare everywhere; reader URLs carry opaque ids, so chapters can't be tracked from the URL |
| manganato | its JSON API `/api/manga/{slug}/chapters` | one site on manganato.gg, natomanga.com, mangakakalot.gg, nelomanga.net, saiyanmanga.com (any domain of that name pattern counts) |
| weebcentral | `/series/{id}/full-chapter-list` | chapter addresses are ids only: which series and chapter is learnt from the chapter page (title, series link) and the list; bot check from datacenters, fine in your browser |
| mangadex | public API `api.mangadex.org`, English | chapter addresses are ids (learnt like Weeb Central); not testable from here (bot check): built to its documented API |
| mangafire | — | chapter numbers from the page title (addresses carry an id); its list comes from a signed, scrambled API, so no new-chapter checks |
| hostnames (generic) | chapter links in the series page | tracked by stored path/url; the reading box when the page is recognised (see Reading indicator); never complete (no guessed next); not `my.mangapin.com` |

Release checks run for the folder chosen in Settings (default 1), each series at most every 6 h,
1.5 s apart per host. Sites that answer with a bot challenge are reported per series in the library
("check failed") instead of being retried in a loop.

## Tests

```bash
node --test
```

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
- **Headless Chromium e2e** needs Playwright (`npm i -D playwright`, dev only). Skipped otherwise.

## Layout

```
manifest.json
src/background.js        all network I/O and all library writes (tracking, sync, release checks, pinning)
src/lib/                 pure modules: mangapin (MangaPin's format + tag table), mangapin-import (the one
                         MangaPin -> Shiori conversion), labels (tag names), merge, library, store, sync, webdav,
                         adapters + sites (site table), tracker, releases, cover, stats, page-indicator
                         (the box on manga pages, injected by the background), md5, base64
src/ui/                  shared UI: dom (safe DOM helper, theme), base.css (tokens), theme-boot (look before paint)
src/popup/  src/app/     UI (DOM built with textContent only — no innerHTML anywhere); the library page is one module per
                         tab: app (tabs, loading), grid, editor, stats-view, io-view, settings-view, shared
test/                    node:test suites, fixtures (incl. saved live site responses), OpenCloud / Nextcloud scripts
tools/shiori-to-mangapin.html  Shiori backup / server snapshot -> MangaPin export (one self-contained page,
                         runs offline in any browser, uploads nothing; not part of the extension)
tools/make-fixture.mjs   synthetic export generator
tools/pack.sh            zips only the extension (manifest, icons, src) as shiori-<version>.zip
```
