# How Shiori works

The details behind the [README](../README.md): how data is stored, synced and merged, how reading
is tracked, and how each site is read. Building or testing Shiori: [development.md](development.md).

## Sync

All network requests come from the background worker. A sync reads `Shiori/library.json`, merges it with
the library in this browser, and writes it back with `If-Match` (the server refuses the write if another
device wrote in between; Shiori then reads again and merges again). It runs 5 s after a change and every
15 min; while a release check is running, at most once a minute. What is on the server, in `/Shiori/`:

- `library.json` — entries + tombstones + the trash + labels + merge metadata (`format: shiori-library`,
  `version`). A device that meets a newer `version` stops syncing and asks to be updated instead of
  rewriting it.
- `covers/<bytes>-<md5>.webp` — content-addressed covers, uploaded once, never deleted.
- `backups/library-YYYY-MM-DD.json` — the server's `library.json` as it was before the first change of
  each day (UTC), plus `library-…-before-import.json` before the push that follows an import; the
  newest 14 of each kind are kept. **This is the undo** for a series deleted for good by mistake (*Delete now*, *Empty
  trash*): Import / Export → **Backups in your cloud…**, pick one from **before you deleted it**, and *Replace* with
  it (that also deletes what you added since: the dry run lists it). It is no undo for an edit or a chapter: also
  *Replace* never rolls those back. Its covers come from the server. A backup from while the
  series sat in the trash can't bring it back: its trash item loses to the later *Delete now*, and the 30
  days still count from the delete.

Each device drops covers that no series uses any more (deleted series, once they leave the trash); the
server keeps them all.

An upload of `library.json` that breaks off can leave half a file on some servers (rclone, WsgiDAV). The device that wrote it knows it had
begun (`docPut` in its sync state) and writes it again; the others say that the file is not valid JSON, and leave it alone until then.

When nothing changed here or on the server, a sync is one `HEAD` of `library.json`. The full file is read
at least hourly anyway, and the `covers/` folder is listed only then, after a change, or after covers that
did not all go through.

A bare server address (`https://cloud.example.com`) is looked up as `/remote.php/webdav/`, then
`/dav/files/<user>/` (OpenCloud, Nextcloud, ownCloud); any other address is used as given.

The token is stored only in `chrome.storage.local` (`secret`), never in synced data, never logged, only
sent over https (plain http is refused except to `localhost`), and never sent to a different server than
the one it was saved for (*Test connection* and *Save* both refuse; enter the new server's token).

### What a sync server must do

Answer WebDAV (PROPFIND, MKCOL, GET, HEAD, PUT) with ETags, and honour `If-Match` (stale ETag → 412) for
the safest sync. Shiori copes with the habits listed under
[Server quirks Shiori handles](#server-quirks-shiori-handles); `test/fakedav.mjs` reproduces each, and
`test/sync.test.mjs` runs every sync scenario against each. Google Drive, Dropbox, OneDrive and the like
offer no WebDAV: each would need its own sign-in (OAuth) and sync code.

## How data is kept

- Entries are stored as raw JSON strings (`e:<id>`). `chrome.storage.local` returns objects with
  **alphabetically sorted keys**; strings keep each entry exactly as imported.
- Unknown entry fields survive import → edit → sync → backup.
- Covers referenced by a MangaPin entry but missing from its `imgs` (MangaPin loses some) are kept as
  references and reported in the import dry run; a series you have keeps its cover then. Covers no entry references are
  not imported.
- `folder` and `type` are numbers (MangaPin's); ☰ → Settings → *Folder names* names the folders (synced), types are
  fixed (Comic, Novel, Anime).
- `startTs` / `endTs` (MangaPin's Started / Finished dates) are set by Shiori itself, never overwritten
  without asking: Started when you pin (not into Planned, folder 3) or move a series out of Planned,
  Finished when you pin it into or move it to Completed (folder 4, by number: renaming the folder keeps
  this); leaving Completed keeps the date. They are user edits like any other (synced field by field).
  Imports and syncs never add them.
- `tags` are names — every genre the site lists when you pin, cleaned up: one spelling per tag (case,
  accents and other languages' names of MangaPin's genres count as the same tag), all-caps/all-lowercase
  names capitalised. Inside Shiori tags are only ever names.
- **MangaPin has exactly one way in:** `src/lib/mangapin-import.js` turns a MangaPin export (Import →
  MangaPin export) into Shiori's form — tag numbers become names, MangaPin's `ts` becomes the edit time.
  Nothing else in Shiori reads MangaPin's numbers; tools/shiori-to-mangapin.html is the way back.
- `library.json` is format 5 since 0.7.0: it adds `trash`, `{ id: {at, e, m?} }`: the series you
  deleted, as they were (`e`), for 30 days after `at`. `m`, since 1.0.0: their edit times, so that after Restore everything counts as if
  the series had not been deleted; a Shiori up to 0.8.4 leaves it out, and Restore then takes the last chapter read as your last word. One restored or deleted for good becomes
  `{at, gone}`, so a device that hasn't heard yet can't bring it back. Per id the latest event wins: a
  delete at `at`, a restore or delete for good at `gone` (a tie: `gone`; they write `at` = `gone` = their
  time, never before the delete, so the winner also expires last); every device drops what is 30 days old;
  an id that is live again (a *replace* import) leaves the trash, and goes back in if deleted again. Restore makes a new id, keeps the old
  one's tombstone and folds the old id into the new one (below): what you read on a device that still holds the old copy is
  not lost. If that device syncs before the Restore, its further chapter goes to the trash with the series (of two copies of
  one delete, the furthest chapter wins; a Shiori up to 0.8.2 may pick the other, so while one of your computers still has
  one, both can upload that chapter in turn: nothing in your library changes). Restore is refused when the series is in
  the library again. A chapter you read since the delete
  (noted as read before pinning) is taken if it is the next one; one further on may have been a look, so it waits
  in a notice with **Save ch N**, as for Move. Sync and backups carry the covers of series in the trash. Only a
  delete of yours feeds it (the series window, **Select** → Delete, Duplicates → **Keep this one**, a notice's
  **Delete it again**), not sync, imports or Move. **Empty trash** deletes the series the page listed: one a sync brings in while you confirm stays.
  Since 0.8.1 a series whose latest chapter you corrected also has `lm` (when) and `lw` (the wrong chapter) in its
  merge metadata. The format stays 5: an older Shiori drops them and shows the wrong chapter until it is
  updated (and the two upload the library at every sync until then); nothing is lost, and updated devices keep yours. Format 3 and 4 files still read; a Shiori before 0.7.0 refuses format 5 and stops syncing until it is
  updated (format 4, since 0.5.0, added `sites`: the domain each built-in site is used on).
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
| `latest` | max by (chap, ts) **since the last correction of it** (the copy that knows the latest correction wins) |
| `next` | max by ts |
| everything else | field by field: the side that edited *that field* last wins |
| `ts` | max |
| tombstone | a delete is final on every device: later reads or edits elsewhere don't undo it (a chapter read there waits with the series in the trash); only a *replace* import that has the series, or Restore, brings it back |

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

Import: choose what the file is — **Shiori backup** (default; also a server snapshot), **MangaPin
export** or **CSV**; a file of the other kind is refused with a hint. Modes (both show a dry-run summary first; applying re-checks it and asks again if a sync changed
the library meanwhile):

- **merge**: file entries merge in exactly like a sync. Series you deleted (on any device) are *not* re-added
  from a Shiori backup. A **MangaPin** export gives every series new ids each time it is made, so a series
  you deleted in Shiori is listed under *New* in the dry run and would come back: check that list
  before applying.
  For series in both, MangaPin's `ts` counts as the edit time of name/folder/tags (MangaPin also bumps
  `ts` on its own release checks, so a later MangaPin export can win over an older Shiori edit).
- **CSV** (merge only, `src/lib/csv.js`): comma, semicolon or tab, found from the header line or Excel's `sep=` line; RFC 4180
  quoting (a quote never closed refuses the file); at most 20,000 rows. A file that isn't UTF-8 (Excel's
  plain *CSV* on Windows) gets a warning: its accents came through as �, so save it as *CSV UTF-8*. Columns by name, case and `_`/`-`
  ignored; of two columns for one thing, the one first here wins: *Name / Series name / Title / Series*,
  *Address / Series URL / URL / Link* (required), *Folder / Reading status / List / Status* (your folder
  names, or words like *plan to read* or *on hold*; unknown → Reading, with a warning), *Last chapter read
  / Chapters read / Current chapter / Progress / Chapter*, *Tags / Genres* (split on `,` `;` `|`; at most 80), *Score /
  Rating*, *Started*, *Finished*, *Added*, *Last read* (a chapter or score of 0 is none yet, and scores are divided by 10
  where the file has one above 10; not in Shiori's own export; columns not used are named in Warnings; dates as `YYYY-MM-DD`, or that with a time; a date
  that is no real day is left empty, with a warning; no *Last read*: read at no known time, not now). Each
  address goes through the same rules as Pin (built-in sites, or the page's host and path; `www.` or not is
  one series). *Umineko Episode 1* at `/manga/umineko-episode-1-…` is a series, not chapter 1 of `/manga/umineko`: the name in
  the row says so. Where it doesn't, a second row that would become a chapter of the first is left out, with a warning. An address that ends in the
  chapter (`/solo-leveling-chapter-5`) is a page of that series, also when the row is named *Solo Leveling Chapter 5* (the page's title,
  from a bookmark): the name goes in without the chapter, and a row with no chapter of its own is on the one in its address, as with Add
  series; only in Shiori's own export, where every address is a series', it is the series. A series you have gets only a further chapter; everything else of it stays. A row without a
  usable address, or with a tracker's page (MyAnimeList, AniList, MangaUpdates, Kitsu, Anime-Planet,
  Kenmei, MangaBaka), is left out and named in Warnings. New series get ids from their address, so the dry
  run and the import agree, and their fields are dated 0: the same series pinned on your other computer
  meanwhile keeps its own name, folder and tags at the next sync. Export CSV writes Name, Address, Site,
  Folder, Chapter, Latest, Tags, Score, Started, Finished, Added, Last read; with a BOM (Excel shows
  accents), and a cell starting with `=` `+` `-` `@` gets a leading `'`, so a spreadsheet doesn't run a
  site's series name as a formula; so does such a character after a `;` or a tab inside a cell, where some
  spreadsheets start a new one (the import takes both off again).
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
  you *Save* or press *Sync now*; otherwise every chapter you read would be one more failed login. A 401 while
  covers go up or down stops the covers there and pauses sync too. "Too many requests" (429), maintenance
  (503) or no answer stop the covers until the next sync; a single cover refused (403) is skipped.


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
your reading streak, and a chart by day (last 30 days), Monday-week or month (last 12 each; the choice
is kept on this device), counted on every device (pinned series, and unpinned ones on
known sites) and synced, so it is your total. Stored as one number per device per day you read
(`library.json` → `days`, ~20 bytes each); there is no per-chapter history. Counting
starts with the version that added it. Below it: totals from your library (chapters read, waiting, folders, sites, tags, scores).
Time is an estimate (2.5 min per chapter), not measured.

Everything on the Stats page is the same on every synced device: the library, the reading log and the
read-before-pin memory (series you read without pinning on a known manga site — never other sites, so a
"chapter-4" page of anything else is not remembered or synced: furthest chapter per series, the newest
100, 30 days) all live in `library.json`. So a series you started unpinned on one PC and pin on the other
starts at the right chapter there.

## How reading is tracked

A chapter page of a pinned series counts as read once its tab has been in front for **5 seconds** (chapters
opened in background tabs count when you switch to them; turning pages in a reader that puts the page
in the address, as MangaDex does, is still that chapter; a site's script
flicking the address through chapters counts nothing, but one that moves it on a chapter every 5 s or
more while you stay on the page counts each, as a reader that loads the next chapter as you scroll does).
A page that did not load counts nothing: on the browser's own error page Shiori does nothing (Chrome; Firefox
can't tell it apart), and where the site answered with an error (404, 503) the box asks, as for a skip
(an old Firefox, 128 for one, doesn't tell Shiori about the error: such a page counts there).
Where only the page's title names the chapter (Weeb Central, MangaDex, MangaFire) and it isn't there yet, Shiori
looks again every 5 seconds, for a minute. A title that still names the chapter before (*next* inside the site's
reader) is not believed for the first 20 seconds.
Progress only moves forward, one chapter at a time by itself: the next chapter counts (any part of it,
22 → 23 or 23.5; for a series you haven't started, chapter 0, 1 or 1.5), and so does the next chapter
across a missing number (63 → 65: the box's **Next ch 65**, the page's own next link across one or two
numbers, or the next chapter the last release check found). A **skip** (22 → 66, or chapter 103
of a series you haven't started) is **not saved** until you say so: it may be a peek, and a page script
could have set that address. The site's chapter list can't tell a peek from a read, so it isn't asked.

- **Sync first.** Your other computer may have read up to there: Shiori syncs once (with automatic sync
  on), and if it then is the next chapter, it counts.
- **The box asks** (it opens by itself, also when it is set to the small tab): *not saved*, *Chapter 66 ·
  you were on 22* (or *not started yet*), with **Save ch 66** and **No**. **No** leaves your progress where
  it was and makes the box small; reloading that page doesn't ask again, and **Save** stays in the box
  in case you change your mind. Not answering is a No too.
- **Then** reading on from where you were counts as before: 23 after a No to 66, or chapter 1 after a No
  to 103. A skip in another visit asks again. A tab you opened ahead counts once you come back to it
  having read the chapters before it (22, a look at 24 in its tab, 23 in another tab, back to 24: 24
  counts after 5 s), also after a No.
- **With the reading box off,** or on a site where Shiori can't draw it (Chrome's site access set to "on
  click", Firefox without the permission), a skip that is still a skip after the sync waits in a notice in
  the popup and the library: *Skip B: ch 66 not saved*, with **Save ch 66**; × leaves it unsaved. One per
  series (the furthest); it goes for good once you read up to there. Of the 20 notices kept, skips go first.

## Notices

When a sync or import changes something you may not expect, or something needs you, a notice appears
at the top of the library page and the popup (in the page, not over it), in your accent colour, and stays until you press × (keep
the change) or its fix:

- **A deleted series came back** (a backup was imported on another device): **Delete it again** (into the
  trash, as any delete).
- **Older progress came back**: **Replace my library with the file** gave a series you pinned again its
  old chapter from the file (an old export or backup): **Set back to ch N**.
- **A skip that is not saved**, where the box can't ask (see [How reading is tracked](#how-reading-is-tracked)):
  **Save ch N**.
- **A site moved?** a built-in site stopped working and another domain of it shows your series:
  **Switch to …** (see Sites that move). × means not now: no notice for that domain for a week.
- **A site's checks fail**: none has worked for 3 days, in at least 3 runs (so not when the computer was just off for
  a weekend). It says why, a bot check included, since either way new chapters there don't show: **Open Sites**. One
  per site, not again until a check has worked; none when no site answers at all (that is your own connection), nor
  while a *moved?* notice for that site stands.
- **Sync does not work**: automatic sync has failed for a day, 4 times at least, or your cloud refused the password a
  day ago: **Open Sync settings**. Gone once a sync works.
- **New chapters in Hiatus**: series there that you had read to the end go on, found here or by another of your
  computers. One notice for all: **Move to Reading** (your release-check folder). One you read or move goes from it.
- **Back up your library**: without sync your series are only in this browser, and removing Shiori deletes
  them. A week after your first series, then 30 days after each export or reminder: **Open Import / Export**.
- **Shiori X is out**: `latest` in this repository's `sites.json` (read at most daily) names a newer version
  than yours. It is kept at the newest published release. Once per version: **Open the download page** (the Releases page). Update by putting its files in the
  same folder, replacing the old ones, then ↻ on Shiori's card in the extensions page. After a browser restart instead of
  ↻, Chrome runs the old background on under the new pages; from 0.8.1 the popup and the library page notice, and reload
  Shiori themselves (they close once: open them again).

Reading on your other device is not a notice. Notices are kept on this device only (the newest 20).

## Reading indicator on manga pages

On a series or chapter page of a site Shiori knows (or any page of a series you pinned), a box near the
bottom-right corner (or left: Settings) shows where you are. On "Follow the system" it takes the page's
light or dark look.

**Other manga sites** get the box too, with Pin, the next chapter and tracking once pinned. Shiori has no
adapter for them, so it asks the page itself. The box shows only when all of these hold:
- the address looks like a series (`/manga/title`, `/series/title`, …) or a chapter of one (`…/title/chapter-12`,
  `…/chapter/12`, `…/title-chapter-12`, `…/title_ch12`, `…/title/c012`, `/chapters/<id>/title-chapter-12`, `?titleId=1&no=12`, also *capitulo*, *chapitre*, *kapitel*, *capitolo*,
  *bab*, *bolum*, *chuong*, *rozdzial*, *glava*), or the page's title says its chapter (below),
- the page links to that series' chapters (a chapter page: to its series page or another chapter; links without a text count where
  they are numbers under the series, or ids while the series' own address has a number: `/manga/26226` and `/chapter/363822`),
- and the site calls itself a manga site somewhere: title, description, site name or host name (manga,
  manhwa, manhua, webtoon, comic, scans, toon), or its domain ends in `.moe`. A book or documentation site with chapter-N pages gets no box.

Checked on manganato.gg, kunmanga.online, nyxscans.com, webtoons.com, mangapill.com, dynasty-scans.com, mangatown.com and
mangahere.cc (2026-12). Where chapters are not under the series' own address (mangapill, Dynasty Scans, the MangaThemesia theme),
the series page has no box until you pin the series, from the popup or one of its chapters. mangadot.net, atsu.moe and
chikari.moe block automatic requests: built from what the owner's browser showed of the first two (2027-01), from search results for the last.

**Chapter addresses that don't say so** (`src/lib/shapes.js`, `learnPage` in `tracker.js`). Where the title of a page names a
chapter, Shiori reads the page's title and links (nothing is sent anywhere):
- `/manga/title/5` titled "Title Chapter 5": the number is there, so `/manga/title/6` is chapter 6. No title is needed after
  that: the address of the chapter you are at is in the library (`progress.slug`, as on every site) and shows it on your other
  computer too. A number inside a name, or there twice (`/title/1/1`), shows nothing.
- `/series/title/98121`, `/chapter/98121`: an id. The title says the chapter; the series is the path above it, or the link on
  the page whose text is exactly the name in the title, the only series linked where that link says the same chapter ("Ch. 1", mangadot.net),
  or the one whose id is in the address too (`/read/4UIh/HSrXAc` and `/manga/4UIh`, atsu.moe; without a title, the one button that
  begins with a chapter says which). It holds for that address only, so where the ids stand under no series the box has
  no Next. Chapters a series' page links under its own path are learnt from their text ("Chapter 6"), in release checks too.
- `/#/manga/title/5`: what follows the `#` is the page. It can't be checked for new chapters: a site is never sent it.

What pages said is kept in session storage, until the browser closes. An address that names its chapter is always believed
over the title, which some sites change late.

**By hand:** the popup takes a chapter number on any page. On a page Shiori can't tell the series of, choose *A new series* or
one you have on that site. If the address has that number, the chapters after it count by themselves. A site's start page or
list of series is refused: every series there would count as that one.

Start points at chapter 1 only when the page links it: these sites often list only the newest
chapters first (manganato: 99 down to 50), so their lowest link is no first chapter.

**Pin and Add series** there take the series from the address: its path up to the chapter part
(`/manga/title/chapter-12` → `/manga/title`). A site's list of series (`/manga/`, `/series`, `/en/manga/`, …) is no
series: as one it would take over every series under it. Add series on a series page reads the page too:
when it links its chapters only elsewhere under the same name (`/title-chapter-12/`, as the MangaThemesia
theme does), the series is that path, as pinning one of those chapters makes it, and the page stays its
address (release checks ask it). A page that answers 404 is not added. An address the site sends on to
another series address of its own (a renamed series, an old link) adds that series; an old chapter's address,
at that chapter.

Release checks work there too: Shiori fetches the series page and reads this series' chapter links from
it. That gives the newest chapter; the next one only when the page links it (a page drawn by script, or
one listing only some chapters, may not). A page that shows no chapter list at all says *check failed*.
MangaPin's own reader (`my.mangapin.com`) is never checked: its pages have no chapter links. Nor is an address
on this machine or your home network (a series' address comes from a file or a sync; see
[Your home network](#your-home-network)).

The box is small and grows upwards: the series and chapter on top, the buttons underneath. Its text is
12 px on phones (below 900 px wide) and grows with bigger screens: ~12.6 px on a laptop (1366 wide),
~17 px at 1920, ~18 px at 2048 (a 27" monitor at 125% scaling), at most 21 px; the small tab and the
distance from the corner grow with it. (Widths are the browser's: display scaling makes them smaller.)

- **While you read** (chapter pages, and series you never read): a **small tab** on the screen's edge with
  the ribbon, the chapter number and **›**, the next chapter one click away. It opens when the mouse comes
  near it and closes when the mouse is well away (Settings: off = on click or tap only); a click or tap
  always opens it, and × keeps it closed until the mouse has been away. It opens by itself when it needs
  you (a skip not saved, see above; after **No** it stays small). A dot on it means there is something
  in the box for you. After **Pin** or **Save** the box shows the result, then gets small again after
  4 seconds (later while the mouse is on it or you use it with the keyboard). Settings → *Style: Always full* shows the full box instead; these settings are kept
  per device, so each computer can have its own.
- **The main button:** on a chapter page always **Next ch N**, the chapter after this one, also when you
  re-read (on ch 8 with 14 read: Next ch 9). Sites with several groups' uploads of one series (comix) know
  only the same group's next chapter on a chapter page: where that group stops, Next comes from the chapter
  addresses the box saw on that series' list pages (every group, every list page you opened, pinned or not)
  in this browser session. Comix's full list is behind its own scrambled API, so a chapter Shiori never saw
  listed can't be linked. On comix the box then goes through the reader's own chapter list (which the
  site fills with every group's chapters around this one): **Next chapter (other group)** opens that list
  and picks the first chapter after yours. Elsewhere, if newer chapters exist, the button says **More on
  the series page** and opens it. The page's own next chapter (its `rel=next` link, comix's `next_chapter_url`) counts also across one or two
  skipped chapter numbers (ch 63 → 65 where there is no 64); one further on asks, as a skip does (a broken link,
  or a page's script); plain links only when they are one chapter on. On a series page **Start reading ch 1** (not started),
  **Continue ch 23** (the chapter after the one you reached), **Continue from ch 22** (no next chapter
  known: some sites' series pages list only the first and newest) or **Newest read ✓** (you read the
  newest chapter Shiori knows). The tab's › and the keyboard shortcut go to the same place
  (the shortcut can't work comix's own chapter list: when only another group has the next chapter, it opens the series page).
- **pinned:** the series name, folder and *Chapter 22 of 40* (*+18* new). On a chapter page: *reading*,
  then *saved* after 5 s; *re-reading* for an earlier one; *not saved* with **Save ch N** and **No** for a
  skip ahead (see How reading is tracked). Reading a new chapter of a series outside the release-check folder offers **Move to
  Reading** (release checks only look there).
- **caught up** (the newest chapter, read, and a release check has confirmed it is the newest): at the end
  of the page the box offers **Next: <series> ch N →**, the first of the popup's Unread list. Settings can
  turn this off.
- **Undo:** after the 5-s save the open box offers **Undo** while you are on that chapter, on any of its pages
  (a peek is not a read): progress goes back, and the chapter waits with **Save ch N** in case you change your
  mind. Undo is a correction, like *Set*: a read on your other computer from before it that hadn't synced yet
  doesn't count.
- The full box names the series Shiori matched; **Esc** closes it and gives the keys back to the page.
- **Next-chapter shortcut** (optional): Settings → Reading indicator → *Choose keys…* opens Chrome's
  shortcut page (Firefox: about:addons → ⚙ → Manage Extension Shortcuts); it goes where Continue would.
- **not pinned:** *Read up to ch 7* (from the read-before-pin memory) or *Not started*, with **Continue** /
  **Start reading** and **Pin**. Pin opens a bigger box: name (empty = from the page; typed names are kept as
  typed), folder (every folder you have; starts in the release-check folder) and the chapter to start at.
- **Edit** (pinned) opens the same bigger box to change the folder (e.g. to Completed when you finish) or
  correct the chapter; only what you change is sent. Moving it to Completed sets its *Finished* date (a
  series finished before asks: **Keep date** or **Use today**), moving it out of Planned its *Started* date.
  While it is open, Shiori does not redraw it, and typing in it does not reach the site's keyboard shortcuts
  (shortcut: a site listening in the capture phase still sees keys).

The chapter to continue with comes from what Shiori knows, else from the series page's own chapter links
(and the chapter data some sites embed), at most one chapter on; a gap gives no Continue rather than a
wrong one. × makes the box small; ☰ → **Settings** turns it off.

It lives in a closed shadow root in the extension's isolated world: the page can't restyle its inside (it can still
hide or cover the box, which sits in the page; Shiori refuses to act while the box is made see-through or hidden, but doesn't notice something laid over it or a colour filter
on the whole page), and a script
can't press its buttons. In Chrome the page can't read it either. **In Firefox it can**, once your mouse passes over it
(in Firefox 128 also without): your progress there, the name after *Next:*, and your folder names while Pin or Edit is
open; turning the box off shows it nothing. The box's actions (Pin, Edit, Save ch N, Move) only ever act on the series of
the tab it is on, checked again in the background. **Next: …** is opened by the background too, so the page doesn't
learn its address.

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
machine or your home network is never looked up, and a cover is never fetched from there (see
[Your home network](#your-home-network)). The lookup happens automatically after release checks (a few series
per run, a failed site asked again after a week; off when release checks are off), or at once with
*Find cover* in the series window. *Upload image…* there takes any image file. A new cover syncs like any edit.

## Your home network

Shiori never asks an address on this machine or your home network. A series, cover or site address there
(from a file, a sync or a page) is refused before anything is sent. That covers this machine, private IP
addresses, one-word names (`router`, `nas`) and endings no public site has (`.local`, `.lan`, `.internal`,
`.home.arpa`, `fritz.box`…).

A site can still redirect Shiori's request there. Browser rules stop Shiori's own requests to
these addresses at every redirect, so the device at home never gets the request. Your sync server is the one
address let through, also when it is on your home network; if it sends Shiori on to another address there
(another port or name), sync says so: enter that address in Sync settings. The rules need the
`declarativeNetRequestWithHostAccess` permission, which the browser installs without a warning. They hold in
Chromium and, since 0.8.1, in Firefox. Besides, Shiori doesn't read what answers there, so it never becomes a series
name or a cover.

What still gets through: a public name that your own DNS points into your home network. Extensions can't
see where a name leads.

## Moving a series to another site

Sites go down or change domain. In a series' window: *Edit details* → the **Site** bar at the top →
**Move to another site…** → paste the series' address on the new site (series or chapter page). This is
the only way to change a series' site or address (there is no address field to type into). The series gets a new id on the new site with
your progress (as a chapter number — sites sometimes number differently, correct it with *Set* if needed),
folder, tags, score, dates, name and cover; the old id is deleted, so the dead site's chapter list can't
sync back. With automatic sync on, Shiori syncs first, so what your other computer read and synced comes along. Reading
done on the old site on a device that hadn't synced before the move is not carried over.
A chapter you read on the new site before (noted as read before pinning) is taken if it is the next one; one
further on may have been a look, so it waits in a notice with **Save ch N**. As Add series, Move refuses a
tracker's page, a page that doesn't exist and addresses on your home network. The day you last read it stays.

### Moving all series of a site

☰ → Sites → **Move all…** on the site's card. You paste the address of one of its series on the new site. Shiori
reads that page to see which series it is, and where its title stands in the address. It then builds the
address of each other series the same way (from its name, and from how its address on the old site writes it)
and opens it, one page every 1.5 seconds. A series counts as found only when the page's own title is its
name; capitals, accents and punctuation don't matter.

- **Nothing moves before you press Move.** The list shows what was found (ticked), and why the others stay: no
  page there, a page with another title, or already in your library on that site.
- **It stops** when the first 8 others are not there, when the site sends a bot check or asks to slow down, when
  3 series in a row get no proper answer (the site is down, HTTP 403 or 503, sent to another site), and when you press *Stop* or Escape. What was found until then can still be moved, or press *Cancel*.
- **Not possible** where addresses hold an id: another series' id can't be guessed. That is so on Comix, Kagane,
  MangaDex, MangaFire and Weeb Central, and on any site with a number of the series in the address. Also not on a
  site whose pages Shiori can't read (a bot check), or that shows a page for any title, also for one that doesn't
  exist (Shiori asks for a made-up one first). Move those one by one.
- **A novel and its comic** can have one title, and so one page there: neither is ticked, you choose.

Each one moves as described above.

## Sites with a bot check

Some sites (comix since 2026-12) let no browser in before it passed a check (Cloudflare's *Just a moment…*). Shiori's own
requests carry no cookies, so they are stopped, and Shiori doesn't try to pass the check. Your browser passes it when you
open the site. So when a site answers with a bot check, Shiori looks for a tab you have open there (any page of the site,
also on another of its domains that Shiori knows, not any domain of its name; `https` as the site's own address; no
private windows) and asks for the series page through it: the same as opening it
yourself, one page every 1.5 seconds. A cover such a site refuses is asked for the same way, if it is on
the series' own site: a page can't have another site you are signed in to asked for an address of its choice. As soon as such a site lets you in, its waiting series are checked, the one
not asked for the longest first; closed half way, the site goes on with the rest the next time you open it. Without a tab
there its series wait, and the message says to open the site. When the check wants an answer from you again, reload that
tab. A tab can't help where the chapter list comes from another address than the site's own (Asura, Vortex, EZ Manga,
MangaDex: `api.…`): there the message doesn't say so.

## Sites that move

Scanlation sites change domains often (comix.to closed in 2026-12 for comix.ws, comix.st and comix.li).
Your series store the site and series, not the domain, so a move needs no change to them:

- **Noticing it.** A new-chapter check that fails says why: not answering, sent elsewhere (another site
  or a "we moved" page), a bot check, not found, a site error, or no chapter list (the page changed).
  When a built-in site fails as *not answering* or *sent elsewhere* twice running (every check of it in a
  run of your series, a pin's or the series window's check, then the next one too), or three of its checks in
  a row in one run do, Shiori looks for its other domains (at most twice a day per site). One failure is not
  enough: a site down for a moment hasn't moved. A "moved?" notice goes once a check on that site works again.
- **Where it looks.** The site's other known domains, its own page that lists its working domains
  (comix: mycomix.info), its "we moved" page, a redirect to another domain of its name, and `sites.json`
  in this repository (read at most daily: add a site's new domain of its name there, like comix.ws, and
  every Shiori finds it, no new version needed; a domain under another name needs a new version).
- **Checking.** Shiori opens up to 3 of your series of that site on each domain (the ones you read last:
  the first ones you pinned may be gone from the site). A domain counts only
  when the pages show your series (by name, no bot check): a clone or parked domain doesn't.
- **Switching.** Then a notice asks: **Switch to comix.st**. The choice syncs (`library.json` → `sites`),
  every address is built on the new domain, old links still count, and series addresses stored on
  the old domain are rewritten. Nothing switches without you.

**☰ → Sites** lists every site you have series on (except `my.mangapin.com`, MangaPin's own reader), as this device sees it: working, checks
stopped by a bot check, not working since when (and why), no checks at all (a site whose chapters Shiori can't list), or
moved to a domain that showed your series; the last check that worked; the last time the box showed
there. **Check now** checks that site's series and looks for its other domains; for a built-in site
you can pick the domain it is used on (its own domains, or ones that showed your series).
Each card links to the site's home page (on the domain in use) and shows the site's own icon: the
background fetches it once from the site (no cookies), keeps it in this browser for a month, and
doesn't ask while new-chapter checks are off. A site that gives none (bot check) shows its first letter.

## Sites

Built-in support (reading and new-chapter checks): **Comix**, **Asura Scans**, **Vortex Scans**,
**Thunderscans**, **Arena Scans**, **King of Shojo**, **Rolia Scans**, **EZ Manga**, **Valir Scans**,
**MangaRead**, **MangaNato** (and Natomanga, Mangakakalot, Nelomanga), **Weeb Central** and **MangaDex**.
On **MangaFire**, Shiori tracks your reading but can't check for new chapters. **Kagane** is recognised,
but its chapters can't be tracked (its addresses carry no chapter number).

**Most other manga sites work too.** On a page that looks like a manga series or chapter, Shiori shows its box
and reads the chapter list from the page. Where an address contains no chapter number, the page's title says it, or you do in the popup.

Chapters still in paid / coin early access are not counted as out (asura, vortex, thunder, ezmanga,
valir): a series shows them as new when they are free to read, and *next* never points at a paywall. Open
one anyway and the box asks before it counts, as for a skip.

| siteId | chapter list (no JavaScript) | notes |
|---|---|---|
| comix | **first and latest chapter only** (embedded page data); bot check: only while you have it open in a tab; on comix.ws / .st / .li (comix.to closed) | full list API needs a token minted by obfuscated JS; chapter URLs need a per-chapter id → "next" is only set when it is the directly following chapter |
| vortex | JSON API (2 requests) | `vortexmanga.com` → `vortexscans.org` |
| thunder | chapter links in page | rotating numeric slug prefix is ignored when matching; links use the unprefixed series URL (redirects) |
| asura | JSON API `api.asurascans.com` | HTML is behind Cloudflare; rotating `-xxxxxxxx` hash ignored when matching; `asuracomic.net` URLs are rebuilt on `asurascans.com` |
| arena, kingofshojo | chapter links in page | MangaThemesia |
| rolia | JSON API (needs manga id: `rawId`, else read from the page) | |
| ezmanga | JSON API `vapi.ezmanga.org` (MangaPin's own endpoint) | site HTML is behind Cloudflare; chapter URL shape unverified |
| valir | page data (Next.js), newest first | series over 100 chapters: the newest 100 (treated as partial) |
| mangareadorg | chapter links in page, else Madara `POST …/ajax/chapters/` | |
| kagane | — | Cloudflare everywhere; reader URLs carry opaque ids, so chapters can't be tracked from the URL |
| manganato | its JSON API `/api/manga/{slug}/chapters` | one site on manganato.gg, natomanga.com, mangakakalot.gg, nelomanga.net, saiyanmanga.com; another domain of its name counts once you switch to it |
| weebcentral | `/series/{id}/full-chapter-list` | chapter addresses are ids only: which series and chapter is learnt from the chapter page (title, series link), its series page and the list, never from a page that lists many series; bot check from datacenters, fine in your browser |
| mangadex | public API `api.mangadex.org`, English | chapter addresses are ids (learnt like Weeb Central); not testable from here (bot check): built to its documented API |
| mangafire | — | chapter numbers from the page title (addresses carry an id); its list comes from a signed, scrambled API, so no new-chapter checks |
| hostnames (generic) | chapter links in the series page | tracked by stored path/url; the reading box when the page is recognised (see Reading indicator); never complete (no guessed next); not `my.mangapin.com` |

Release checks run for the folder chosen in ☰ → Sync settings (default: Reading), each series at most
every 6 h, 1.5 s apart per host; and for the series in *Hiatus* (folder 2, also when renamed), each once a week.
**Check releases** asks the release-check folder only. A site that answers with a bot challenge or "too many requests" (429),
or 3 times in a row doesn't answer, cuts its page off or fails with its own error (5xx), is not asked again
in that run: its other series wait for the next run, and say why too ("check failed"; not after a 429: the site works).
In each run the series not asked for the longest comes first. Shiori reads at most 10 MB of a page (a series page is far smaller).

A check also keeps the stored next chapter right: on a site whose full chapter list Shiori reads, an address
that is no longer in it is replaced (Thunderscans changes the number in its addresses). Where several groups
uploaded that chapter, the upload already linked stays.

**A latest chapter you corrected** (*Edit details* → **Latest chapter**): a site often goes on listing its wrong
number. Until it lists a chapter beyond that number, checks skip it and any chapter nearer to it than to the latest
one you have; then the number is real and counts. For example, corrected from 1223 to 123: 124 counts, 1223 doesn't,
and once 1224 is listed both do.
