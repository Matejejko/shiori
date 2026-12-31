# Shiori guide

Everything the [README](../README.md) leaves out: every feature, the Firefox details, and certificates
for self-hosted servers.

- [Using Shiori](#using-shiori)
- [Firefox](#firefox)
- [Certificates (self-hosted servers)](#certificates-self-hosted-servers)

## Using Shiori

- **Pin a series:** open its page (or any chapter), point at or click Shiori's small tab at the
  bottom-right edge of the page (or bottom-left: ☰ → Settings → Reading indicator), and click **Pin** in
  the box that opens, and choose the folder and the chapter you are at. Or pin it in Shiori's popup, with a name
  and folder; it starts at the chapter page you are on, or further on if you had read further there.
- **Read:** a chapter counts as read once its tab has been in front for 5 seconds (a chapter
  you open in a background tab counts when you switch to it). Progress only moves
  forward, and only to the next chapter by itself: a skip ahead (22 → 66, or chapter 103 of a series you
  haven't started) asks first in the box, **Save ch 66** or **No**. Moved by mistake? **Undo** in the box,
  or set the chapter in the popup.
- **A site Shiori can't follow:** open the chapter, click Shiori's icon, type the chapter number and save it, as a new series or to
  one you have on that site. Where the address has that number in it, the next chapters count by themselves.
- **Next chapter:** the box's **Next ch N** button, the **›** on the small tab at the screen's edge, or a
  keyboard shortcut: Library → ☰ → Settings → Reading indicator → *Choose keys…*.
- **New chapters:** checked every 6 hours for the series in your release-check folder (*Reading* by
  default; change it in ☰ → Sync settings). **Check releases** checks them now. Rather read several at once?
  ☰ → Settings → New chapters: a series then counts in the toolbar number, the popup's list and the box's next
  series only once that many chapters are waiting (each computer has its own number).
- **Sites with a bot check** (comix): Shiori can check them only while you have the site open in a tab. Open any page there,
  and its waiting series are checked through it. See [Sites with a bot check](how-it-works.md#sites-with-a-bot-check).
- **Series in Hiatus** are checked once a week. When one you had read to the end gets a new chapter, a notice names
  it: **Move to Reading** (your release-check folder) puts it back, × leaves it in Hiatus. One you paused with
  chapters still to read is not announced: it had some waiting anyway.
- **When Shiori can't look:** a series whose last check failed says *check failed*, and the popup says how many could
  not be checked. When no check of a site has worked for 3 days, a notice says why, with a button to ☰ → Sites; when
  automatic sync has failed for a day, one leads to the Sync settings. Each comes once, until it works again.
- **A wrong latest chapter** (the site listed 1223 for 123, so the cover says +1100): the series → *Edit details* →
  **Latest chapter**. Yours counts on all your computers, and checks skip the wrong one until the site lists a newer
  chapter than it. (Is that number real later on, as the last chapter? Put it in yourself.) Shiori forgets the correction when you delete the series and restore it, or move it to another
  site: correct it again if the wrong number returns. A computer with a Shiori older than 0.8.1 goes on showing the wrong one until you update it.
- **The library** (popup → Library): folders across the top, search (names in any word order, tags, site, or a pasted address; **/**
  goes to it), tag and site filters, *Unread only*.
  **Grid / List** switches between covers and rows (each computer keeps its own choice); a row shows the
  new chapters and when you last read it. Sort: recently updated, name, most unread, recently added, latest
  release, or **Last read**.
  Click a series to see it, continue where you were, edit it, find or upload a cover, or delete it.
- **Several series at once:** **Select** in the library, tick the series (or *Select all shown*), then move them
  to a folder, add or remove a tag, or delete them. A filter or search that hides a ticked series unticks it.
- **Duplicates:** ☰ → Duplicates lists series with the same title, on two sites or on one. Below them, pairs that may
  be the same: a title that differs by a word or a letter or two, or nearly the same cover. **Keep this one** takes
  the furthest chapter of them and keeps its own folder, tags, score and dates; the others go to the Trash. Do it on
  one computer: if two that are offline each keep a different one, both end up in the Trash (**Restore** one).
- **Add series:** in the library, paste the address of a series or chapter page, on any manga site. Shiori
  reads the name from the page (type it if the page can't be read), starts at the chapter in the address
  (or the one you type, 0 = not started), and finds the cover. It goes in your release-check folder, as Pin
  does, unless you pick another. A series you already have opens instead. A tracker's page (MyAnimeList,
  AniList, MangaUpdates…) is no series to read, here or for Pin: use the series' page on the site you read it on.
- **Trash:** a series you delete waits in ☰ → Trash for 30 days, on all your synced computers.
  **Restore** brings it back with its chapter (or the one you read on to meanwhile, also on another computer), folder, tags, score,
  dates and cover; **Delete now** and
  **Empty trash** delete for good, on every computer.
- **Started and finished dates** fill in by themselves: *Started* is the day you pin a series (or the day
  it leaves *Planned*, if you pinned it there), *Finished* the day you move it to *Completed*. A series
  you finished before asks whether to keep that date or use today. Change either in *Edit details*.
- **Import from MangaPin:** ☰ → Import / Export → choose *MangaPin export* → pick the file. You see what
  will change before anything is applied.
- **CSV (a spreadsheet, or another tracker's list):** ☰ → Import / Export → **Export CSV** writes one row per
  series. To import one, choose *CSV*: each row needs the series' address (a column named Address, URL or
  Link); name, folder or status, chapter or progress, tags or genres, score or rating and the dates are read
  when they are there. A CSV only adds: new series come in with their row, and a series you have only moves
  to a further chapter, never back, keeping its own folder, name and tags. A list of bookmarks works too:
  a row without a chapter takes the one in its address (`…/solo-leveling-chapter-5/`). A row whose address is a
  tracker's page (MyAnimeList, AniList…) is left out: Shiori needs the series' page on the site you read it
  on. From Excel, save as *CSV UTF-8*: its plain *CSV* turns accented letters into �.
- **Back up:** ☰ → Import / Export → **Export backup** saves your whole library, covers included, to one file.
  Without sync, a notice reminds you every 30 days.
- **Backups in your cloud:** with sync, your cloud keeps your library as it was before the first change of each day,
  and before an import (the newest 14 of each). ☰ → Import / Export → **Backups in your cloud…** lists them. Pick
  one and you see what would change, as with a file. **Replace** brings back series deleted since and deletes the
  ones added since; **Merge** brings back no series you deleted. Neither turns back what you read or edited
  since (but with **Replace** a series you moved to another site since goes back to the old one).
- **A site changed its domain?** When a site's checks keep failing, Shiori looks for its new domain and
  asks you before switching. To move a series to a different site yourself: its window → *Edit details*
  → **Site** → *Move to another site…*. For all of a site's series: ☰ → Sites → **Move all…** (see
  [Moving all series of a site](how-it-works.md#moving-all-series-of-a-site)).
- **The box on manga pages:** ☰ → Settings → Reading indicator turns it off, keeps it always full, puts it left or
  right, and sets whether the small tab opens when the mouse comes near or only on a click. After a new chapter of a
  series in another folder it offers **Move to Reading**; when you are caught up, the next series with new chapters
  (that too can be turned off). See [Reading indicator](how-it-works.md#reading-indicator-on-manga-pages).
- **Folders:** ☰ → Settings → Folder names renames them and adds your own, on all your computers. Hiatus, Planned and
  Completed keep their meaning when renamed. A series' *Type* (Comic, Novel, Anime) is in *Edit details*.
- **Something is wrong?** ☰ → Sync settings → Status → **Copy diagnostics** and **Report a problem**. The text has no
  series names, addresses, server or password.
- **Look:** ☰ → Settings → Appearance: dark, light or follow the system, and an accent colour.
- **Stats:** ☰ → Stats: chapters read today, in the last 7 days, this month and this year, your reading streak, a
  chart by day (30 days), week or month (12 each), and totals. The reading log counts from the version that added it
  on: earlier days were never recorded.

## Firefox

Firefox removes temporary add-ons when it restarts, so set up sync to get your library back after you
load Shiori again. A permanent install needs the add-on signed (unlisted on AMO), or Firefox Developer
Edition / Nightly with `xpinstall.signatures.required` set to `false`.

Firefox also asks for site access separately: if it is missing, Library → ☰ → Sync settings shows a
**Grant access** button.

Apart from that Shiori works there as in Chromium: the tests run it in Firefox 128 and a recent version (import,
covers, Add series, a chapter that counts, the popup, and the rules for [your home
network](how-it-works.md#your-home-network)). One difference: on the browser's own error page (no connection)
Shiori does nothing in Chromium, but can't tell it apart in Firefox. Another: Firefox asks every site over https, so
*Add series* and the release checks don't work there for a site that has only http.

## Certificates (self-hosted servers)

A browser extension cannot accept a certificate the browser doesn't trust: there is no "accept the
risk" button for it. A server with a self-signed certificate therefore fails with a network or TLS
error. Fix it on the server's side:

- **A proper certificate** for a name you control, e.g. Let's Encrypt with a DNS-01 challenge (which
  also works for a server on a private IP). Trusted everywhere, nothing to set up per device.
- **Your own CA** (e.g. mkcert), installed on every device (macOS Keychain, `trust anchor` on Linux).
  Firefox also needs `security.enterprise_roots.enabled=true`, or the CA imported into Firefox itself.
- **Tailscale HTTPS** (a `*.ts.net` certificate), with the server set up to use that name.

Reverse proxies such as Traefik serve a self-signed *default* certificate that changes on every
restart, so trusting it once is not enough. Wildcard-DNS names such as `*.sslip.io` need public DNS;
routers with DNS-rebinding protection drop their private answers, even on your own network.
