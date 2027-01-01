<div align="center">

<img src="icons/128.png" width="88" alt="">

# Shiori

**栞, "bookmark": a manga tracker that lives in your browser and syncs through your own cloud.**

For anyone who reads manga, manhwa or manhua on websites and loses track of where they are.<br>
Pin a series once: Shiori saves the chapter you are on and tells you when new chapters are out.<br>
No Shiori account, no tracking. With a cloud of your own (WebDAV), every computer has the same library.

[![Latest release](https://img.shields.io/github/v/release/Matejejko/shiori?include_prereleases&label=release&color=c2410c)](https://github.com/Matejejko/shiori/releases)
![Chrome, Edge, Brave 123+](https://img.shields.io/badge/Chromium-123%2B-c2410c)
![No tracking](https://img.shields.io/badge/tracking-none-c2410c)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-c2410c)](LICENSE)

[Install](#installation) · [Set up sync](#set-up-sync) · [Using Shiori](#using-shiori) · [Privacy](#permissions-and-privacy) · [Full guide](docs/guide.md)

<br>

<img src="docs/screenshots/hero.webp" alt="Shiori's library in dark and light: rows of covers, each with its progress bar and a +N badge for new chapters">

<sub>A real library: 133 series, 117 of them in <i>Reading</i>. Left dark, right light.</sub>

</div>

## What it does

- 📖 **Follows your reading by itself.** Open a chapter, read it, and Shiori saves the chapter after 5
  seconds. A small box on the manga page shows where you are and takes you to the next chapter in one click.
- 🔔 **New chapters.** Every 6 hours Shiori checks your series for new chapters. The badge on a cover
  (**+3**) shows how many are waiting, and the popup lists what you have left to read in *Reading*. Paid early-access chapters count
  only once they are free to read. Series in *Hiatus* are checked once a week: a notice tells you when one goes on.
- 🩺 **Says so when it can't look.** When the checks of a site, or your sync, have failed for days, a notice tells
  you, so "nothing new" really means nothing new.
- ☁️ **One library on every device.** Sync uses WebDAV, which OpenCloud, Nextcloud, ownCloud and many
  other clouds support. Two devices that read offline merge cleanly, and your progress never goes backwards.
- 🧭 **Sites move, your library follows.** When a site changes its domain, Shiori finds the new one, checks
  that your series are there, and asks before it switches.
- 🌐 **Works on most manga sites.** Built-in support for 15 sites, and on other sites any page that looks
  like a manga series or chapter. [Which sites](docs/how-it-works.md#sites).
- 🔒 **Your data stays yours.** You can export everything to one file or to a spreadsheet (CSV), and your
  cloud keeps a backup from each day you change something, which you can bring back from inside Shiori. A series you
  delete waits 30 days in the trash.
  Shiori also imports MangaPin exports and CSV lists that have each series' address on a manga site (not MyAnimeList or
  AniList lists), and shows you what will change before anything does.

<table>
<tr>
<th width="62%">On a manga page</th>
<th>The toolbar popup</th>
</tr>
<tr>
<td valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/reading-box-dark.webp">
  <img src="docs/screenshots/reading-box-light.webp" alt="The reading box on a chapter page: Rebirth: Monarch of the Dead, chapter 25 of 47, saved, Next ch 26">
</picture>
<br><sub>Read for 5 seconds and the chapter is saved. <b>Next ch 26</b> takes you on.</sub>
</td>
<td valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/popup-dark.webp">
  <img src="docs/screenshots/popup-light.webp" alt="The popup: the series on this page with its progress, and the list of series with unread chapters">
</picture>
<br><sub>The series on this page, and what has chapters waiting in <i>Reading</i>.</sub>
</td>
</tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/series-dark.webp">
  <img src="docs/screenshots/series-light.webp" alt="A series window: cover, chapter 16 of 31, latest chapter found 7 days ago, Continue: ch 17, score, start date and source">
</picture>
<p align="center"><sub>Every series has its own window: progress, the latest chapter, score, dates, and a button to continue.</sub></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/stats-dark.webp">
  <img src="docs/screenshots/stats-light.webp" alt="Stats: chapters read today, this week, month and year, reading streak, a chart of chapters per day, and reading totals">
</picture>
<p align="center"><sub>Stats from your reading log, counted across all your synced devices.</sub></p>

## Installation

Shiori is not in the Chrome Web Store. You install it from this repository, in Chrome, Edge, Brave,
Vivaldi or another Chromium browser (version 123 or newer).

1. **Download** the newest release from the [Releases page](https://github.com/Matejejko/shiori/releases):
   **Source code (zip)**, under *Assets* (its files are inside a `shiori-version` folder).
   Put the files in a folder you will keep, for example `Documents/Shiori`, so that `manifest.json` is
   directly in it. (Or clone the repository with git.)
2. **Load it into your browser:** open `chrome://extensions` (in Edge `edge://extensions`), turn on
   **Developer mode**, click **Load unpacked** and choose the folder that contains `manifest.json`. Leave Developer mode on and
   the folder where it is: Shiori runs from it. A **Warnings** button on its card about `background.scripts` is normal: that line is for Firefox.
3. **Pin Shiori to the toolbar** (the puzzle-piece icon → pin) so its popup is one click away. Manga
   tabs that were already open get Shiori's box once you reload them.

> [!IMPORTANT]
> **Updating:** Shiori shows a notice when a new version is out. Download it and put its files **in the
> same folder**, replacing the old ones (`manifest.json` stays directly in that folder), then click the
> reload button (↻) on Shiori's card in `chrome://extensions`. Restarting the browser is not enough: the old Shiori
> goes on running in the background until you press ↻. The library's ☰ menu shows the version you
> have. Keep the same folder: Chrome treats an unpacked extension loaded from another folder as a different
> extension, and that extension starts with an empty library and no sync settings on this device. If you sync,
> set it up there again (with a new app password) and it brings the library back.

> [!CAUTION]
> **Never press Remove on Shiori's card, also not to update: it deletes your library on that computer.** Export a backup first
> (☰ → Import / Export → **Export backup**). Loaded another folder and the library is empty? The old one is still in the
> old install: load the old folder again, export a backup there, and import it in the new one.

> [!NOTE]
> **Firefox (128 or newer) is for testers for now.** Shiori runs there as a temporary add-on
> (`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `manifest.json`), which Firefox
> removes at every restart, and without sync your library goes with it. See [Firefox](docs/guide.md#firefox).

## Set up sync

You don't have to sync: without a cloud, Shiori works on one browser, and Export / Import moves your
library between browsers by hand. To sync, do this on every device, with the same server and the same username.

1. **Make an app password** for Shiori in your cloud. An app password works like a password, but you
   can revoke it on its own:
   - **OpenCloud:** Settings → App Tokens (or `opencloud auth-app create --user-name <you> --expiration 8760h`).
   - **Nextcloud:** Personal settings → Security → Devices & sessions → *Create new app password*.
   - **Other WebDAV:** its password or app password.
2. **Open the library** (Shiori's popup → **Library**), then ☰ → **Sync settings**. Enter the server address,
   your username and the app password, click **Test connection**, then **Save**.
   - For OpenCloud, Nextcloud and ownCloud the bare address is enough (`https://cloud.example.com`);
     Shiori finds the WebDAV folder itself.
   - For any other server, enter its full WebDAV address.
   - **Help: how to set it up** in the same window explains all of this inside Shiori too.
3. That's it. Shiori syncs 5 seconds after every change and every 15 minutes, and **Sync now** syncs at once.

<img src="docs/screenshots/settings.png" alt="Sync settings: server address, username, app password, Test connection and Save">

### Which clouds work

Sync needs a cloud that speaks **WebDAV**.

| Cloud | Works? |
|---|---|
| **OpenCloud** 9.2, **Nextcloud** 35, **ownCloud** 10.15, **ownCloud Infinite Scale** 7, Apache 2.4 `mod_dav`, WsgiDAV | ✅ **Yes.** The full sync test suite passes against each |
| nginx WebDAV, rclone `serve webdav`, SFTPGo | ✅ **Yes**, with one catch: when two devices save in the same second, one device's changes are uploaded one sync later. Nothing is lost |
| Hosted WebDAV (Koofr, pCloud, Infomaniak kDrive, Yandex Disk, Hetzner Storage Box, …), Synology / QNAP WebDAV | 🟡 **Should work** (plain WebDAV), but not tested |
| Google Drive, Dropbox, OneDrive, iCloud, Proton Drive, MEGA | ❌ **No.** They don't offer WebDAV |
| The browser's own sync | ❌ **No.** It holds about 100 KB, too little for a library with covers |
| `http://` servers (except `localhost`) | ❌ **No.** Shiori refuses them because your password would travel unencrypted |

A self-hosted server with a self-signed certificate fails with a network or TLS error: a browser
extension can't accept a certificate the browser doesn't trust. [Certificates](docs/guide.md#certificates-self-hosted-servers)
lists the fixes.

### What ends up in your cloud

In a folder called `Shiori`:

- `library.json`: your library, your folder names and reading log, and how far you read in series you didn't pin (built-in sites
  only, the newest 100, for 30 days), so that pinning one later starts at the right chapter.
- `covers/`: the cover images, each uploaded once.
- `backups/`: your library as it was before the first change of each day (the newest 14 are kept).

> [!TIP]
> **Deleted a series by mistake?** It waits in ☰ → Trash for 30 days, on every device: **Restore** brings it
> back. After that it is gone. Deleted it for good by mistake (**Delete now**, **Empty trash**)? A backup from
> before you deleted it still has it while your cloud keeps it (the newest 14): ☰ → Import / Export →
> **Backups in your cloud…**, pick one, choose **Replace my library with the file**, and look at what will change
> before you confirm. (Series you added since are deleted; what you read or edited since stays.)

**Your app password** stays only in this browser's extension storage: Shiori never syncs it, never
exports it, sends it only over https, and only to the server you saved it for.

## Using Shiori

- **Pin a series:** open its page (or any chapter), point at or click Shiori's small tab at the edge of
  the page, and click **Pin** in the box that opens, and choose the folder and the chapter you are at. Or pin it in
  Shiori's popup, with a name and folder.
- **Read:** a chapter counts as read once its tab has been in front for 5 seconds (a chapter
  you open in a background tab counts when you switch to it). Progress only moves
  forward, and only to the next chapter by itself: a skip ahead (22 → 66, or chapter 103 of a series you
  haven't started) asks first in the box, **Save ch 66** or **No**. Moved by mistake? **Undo** in the box,
  or set the chapter in the popup.
- **Next chapter:** the box's **Next ch N** button, the **›** on the small tab at the screen's edge, or a
  keyboard shortcut.
- **New chapters:** checked every 6 hours for the series in your release-check folder (*Reading* by
  default), once a week for those in *Hiatus*. **Check releases** checks the release-check folder now.
- **Wrong latest chapter?** A site sometimes lists a wrong number, and a cover then says **+1100**. Click the
  series → **Edit details** → **Latest chapter**. New chapters still count from there.
- **Add a series without opening it:** **Add series** in the library takes the address of a series or
  chapter page, on any manga site.
- **Back up:** ☰ → Import / Export → **Export backup** saves your whole library, covers included, to one file.
  Without sync, a notice reminds you every 30 days.

The [guide](docs/guide.md#using-shiori) covers the rest: the library's list view, filters and sorts, start
and finish dates, the trash, MangaPin and CSV import, sites that change their domain, themes and accent
colours, and stats.

### Manga sites

Shiori works on most manga sites. 13 have built-in support (reading, and checks for new chapters). On
any other site, a page that looks like a manga series or chapter gets the box, and Shiori reads the
chapter list from the page. It finds the chapter in the address or in the page's title. Where neither says it, type the
chapter in the popup: that works on any site.
The [site list](docs/how-it-works.md#sites) says what works where.

## Permissions and privacy

| Permission | Why |
|---|---|
| `storage`, `unlimitedStorage` | Keep your library and covers in the browser |
| `alarms` | Sync every 15 minutes, check for new chapters every 6 hours (Hiatus: once a week) |
| `tabs` | See the address of the page you are reading, to track chapters |
| `scripting` | Read the series name and cover when you pin, show the reading box, and see whether a page really loaded |
| `declarativeNetRequestWithHostAccess` | Stop Shiori's own requests to your home network, also when a site redirects one there (your sync server is let through). No warning at install |
| Access to all sites | Check manga sites for new chapters, fetch covers, talk to your cloud |

Shiori ignores private windows: it can't be switched on for them, and nothing you read there is noted.

**What Shiori looks at:** the address of each page you open. Where you stay 5 seconds, it asks the page whether it loaded or
failed. Only where the address or title looks like a manga chapter does it read the page's title and links too. What it finds stays in
your browser, and pages that aren't manga are not kept. Your library and the app password are stored in your browser
profile without encryption: whoever can use your computer account can read them.

Shiori collects nothing. It only connects to the manga sites of your series and their image servers
(for chapters, covers and site icons), a site's own page that lists its new domains when the site stops
answering (comix: mycomix.info), other addresses of the same name when a site moved (to see if up to three of your series
are there), the cloud you set up, and, at most once a day, this repository's
`sites.json`: the newest version of Shiori (for the update notice) and the domains manga sites have moved
to. These requests carry no cookies and nothing from your library beyond the address being asked for, with one
exception: when a site's bot check stops Shiori and you have that site open in a tab, the page (or cover) is asked for
through that tab, with your cookies for that site, as when you open it yourself (never a private window's);
only your cloud receives your library.

## More

- [Shiori guide](docs/guide.md): every feature in more detail, Firefox, and certificates for self-hosted servers.
- [How Shiori works](docs/how-it-works.md): data format, how syncing and merging work, reading
  tracking, the reading box, covers, sites that move, and the full site table.
- [Developing Shiori](docs/development.md): tests and code layout.
- [Contributing](CONTRIBUTING.md): reporting a problem, fixing a site, and the rules for code changes.
  [Changelog](CHANGELOG.md): what each version changed.
- `tools/shiori-to-mangapin.html` turns a Shiori backup back into a MangaPin export. It is one page that
  runs offline in any browser and uploads nothing.

## License

Copyright (C) 2026 Matejejko

Shiori is free software: you can redistribute it and/or modify it under the terms of the
[GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3
of the License, or (at your option) any later version. It is distributed in the hope that it will be
useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
A PARTICULAR PURPOSE. See the [LICENSE](LICENSE) file for details.

The license covers Shiori's own code and docs, not third-party content in this repository: the cover
art in `docs/screenshots/` and the saved site pages in `test/fixtures/sites/` belong to their owners.
