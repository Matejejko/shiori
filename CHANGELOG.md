# Changelog

## 1.0.0

Any manga site can be followed or noted by hand, and fixes from an audit of 0.8.4. **Update soon:** one fix keeps chapters
you read from being lost. It syncs with 0.7 and 0.8, so you can update your computers in any order.

**How to update:** the release's files into the **same folder**, then ↻ on Shiori's card in `chrome://extensions`.

### Any manga site

- **Shiori follows many more sites it doesn't know:** chapter addresses with only a number (`/manga/solo/5`), an id
  (`/chapter/98121`, the page's title says the chapter), after a `?` or a `#`, and in other languages (`capitulo-5`, `bab-5`).
- **Note a chapter by hand on any site:** the popup has a chapter field. Save it as a new series, or to one you have there. Where
  the address has the number in it, the next chapters count by themselves.
- **MangaDot, Atsumaru and Chikari** are followed, with the box on the series' page and on its chapters. Shiori also takes the chapter
  from a reader's button ("Chapter 1 / 20") where the page has no title.
- A title that names two different chapters (*Re:Zero Chapter 3 … Chapter 12*) says nothing where the address doesn't either: note
  that chapter by hand.
- Where a site's chapter addresses are ids that stand under no series, the box has no Next, and new chapters can't be checked.

### Reading

- **On a domain you switched a site to, every chapter counts again.** After Shiori's background had slept (30 seconds
  without use), the next chapter you opened there could go unsaved.
- **Sites Shiori doesn't know:** chapters count and are found where the site keeps them outside the series' own address
  (`/solo-chapter-6/` for a series at `/manga/solo`, as after some imports; Webtoons). A reader that adds a page or a language after the
  chapter (`/chapter-5/page-2`, `/chapter-5/en`) is still that chapter, and a side story's chapter 9 no longer counts as yours.
- **Undo is there for the first chapter** of a series you had not started.
- **A double click on the box presses one button.** The second click could take the save back, or open the next chapter.
- **Save ch N in a notice** works after a browser restart too, on sites whose chapter addresses are ids.
- **Two series that differ only after the `?`** of their address (`?titleId=1`, `?titleId=2`) are no longer taken for one.

### New chapters

- **A site that has no chapters for you yet** (nothing in English on MangaDex, all of them still paid) is no failed check any more.
- **Next stays in the main story** on sites Shiori doesn't know, where a season has a chapter of the same number.
- Chapter lists with ports, `//` addresses or letters such as é and ソ in them are read.

### Sync and import

- **A chapter read on one computer after you deleted and restored the series on the other** is kept.
- **Progress you set back stays back**, also when your other computer's clock runs ahead.
- **A cover cut off on your server** is uploaded again, and so is a daily backup.
- **Two different series of a site Shiori doesn't know are never merged into one** when their addresses differ only after the `?`, or
  in capitals. For this to hold, update all your computers.
- **Sync settings:** a library page that was open before you set up sync no longer switches it off when you press Save there.
- **Import says more before you confirm:** folder names, the reading log and the trash it changes, and the address of each
  series on a site Shiori doesn't know. Its button counts deleted and restored series too.
- **CSV from other trackers:** a score or chapter of 0 is "none yet", scores up to 100 are divided by 10, Excel's `sep=;` line
  is understood, and columns that are not used are named.

### Security

- **Only the domains Shiori lists, and the one you switched to, count as a site.** Any domain with MangaNato's name did, so
  whoever registered one could change your progress.
- **An address in an imported file is opened only if it is a series page** of its site.
- **Huge chapter numbers and addresses** a site sends no longer get into your library.
- **Copy diagnostics** leaves out the names of cover files.

### Library page

- **Search** finds words in any order, without accents or apostrophes, a site by its name, and a series by its pasted address.
- **Notices** no longer cover the buttons at the top right: they stand above the page.
- **Select:** a double click ticks a series once.
- **"Finished before":** Escape cancels the save, and no longer keeps the old date without saying so. Closing the page with
  unsaved edits asks first.
- **Delete and Restore keep your furthest chapter.** One you read on another computer that had not synced yet is kept, also when
  you read an earlier one here after it. So is a latest chapter you corrected here.
- **A library.json cut off while it was uploaded** (the computer went to sleep, say) no longer stops sync on every computer until you
  delete it on the server: the computer that wrote it writes it again.
- A new library starts with *Add a series*, and says what to do if you loaded Shiori from another folder. Sync says more plainly what
  it did and what is wrong with an address.
- What you type in the series window during a Move, in Sync settings during a Save, or in the popup while covers load is kept.
- The popup no longer stays empty while a page loads. The keyboard focus stays after you remove a folder or import a file.
- On a very narrow window all of the series window can be reached. A theme you change shows in every open window of Shiori.

## 0.8.4

It syncs with 0.7 and 0.8, so you can update your computers in any order.

**How to update:** the release's files into the **same folder**, then ↻ on Shiori's card in `chrome://extensions`.

### New

- **Duplicates finds more:** below the series with the same title, it lists pairs that may be the same: a title that differs by
  a word or a letter or two (*You're the Last Lamp I Can Carry* and *You're the Last Lamp I Carry*), or nearly the same cover. You
  decide: nothing is merged by itself.

### Fixes

- **CSV: a row named after a chapter's page** (*Solo Leveling Chapter 5*, as a bookmark is) belongs to its series again. 0.8.3
  made it a series of its own, which never got new chapters. If you have such series from a CSV, delete them.
- **CSV: a list of bookmarks keeps its chapters.** A row without a chapter takes the one in its address, and the series is named
  without it (*Solo Leveling*, on chapter 5). Such a series came in as *Solo Leveling Chapter 5*, not started, with no warning.

## 0.8.3

Fixes from an audit of 0.8.2. **Update soon:** the first fix under *Security* closes a hole that 0.8.2 has. It syncs with
0.7 and 0.8, so you can update your computers in any order.

**How to update:** the release's files into the **same folder**, then ↻ on Shiori's card in `chrome://extensions`.

### Security

- **A dead manga site can't use your login on another site.** Whoever takes over the domain of a site you follow could
  send Shiori on to an address of any site you have open. If that site has a bot check, Shiori opened the address through
  your tab, with your login. It could not read the answer, but opening an address can already change something there.
- **A page can't freeze Shiori** by naming thousands of domains the site may have moved to.
- **Export CSV: an invisible character in front no longer hides a formula** in a site's tag or name. LibreOffice ran it.
- **A server address with a password in it** (`https://me:password@…`) is refused, and says why.
- **No server, no password:** when you empty the server under *Sync settings* and save, the saved app password goes too.

### Fixes

- **Restore brings back what you read on your other computer too.** Chapters read there and not synced yet were lost when
  you deleted the series here and restored it, without a word.
- **Private windows are ignored.** If you had allowed Shiori there, what you read in them was noted, counted and synced.
- **A site that moves to its name with another ending is noticed** (Arena, King of Shojo, Thunderscans, MangaRead). Shiori
  said "no chapters found"; now it offers to switch.
- **Titles with "Episode 1" or "Chapter 3" in them**, on sites Shiori doesn't know: *Umineko Episode 1* and *Episode 2*
  became one series, at an address that doesn't exist. Pin, Add series, Move and a CSV now keep them apart. If two of yours
  were mixed up, delete that one and add both again.
- **A Move that fails** after it saved your other edits: when you put those back and pressed Save, the window closed
  and the edits stayed.
- **New chapters on sites Shiori doesn't know that use `http://` or a port of their own** are found: it asked the wrong address.
- **A damaged backup or library.json** with one malformed series or folder name no longer leaves the library page empty.
- **A series you deleted and pinned again** keeps its new chapter also when your other computer had checked its old copy for
  new chapters since.
- **Import says so** when your library changed since the dry run: it started over without a word.
- **A computer whose clock ran a month ahead** no longer wipes the chapters noted before you pinned a series.
- One bad site icon no longer stops the ones after it on the Sites page.
- The notice about a new version points to the newest release again (it still named 0.7.1).

## 0.8.2

Fixes from an audit of the whole app after 0.8.1. **Update soon:** the first two fixes under *Security* close holes that
0.8.1 has. They came in with the check through your open tab.

It syncs with 0.7 and 0.8, so you can update your computers in any order.

**How to update:** the release's files into the **same folder**, then ↻ on Shiori's card in `chrome://extensions`.

### Security

- **A site that only calls itself comix is not believed.** For a site with a bot check, Shiori asks through a tab you have
  open there. Any `comix.` address counted as Comix: such a page could learn which series you follow there, and set a
  wrong latest chapter. Now only the domains Shiori knows for a site and the one you use count, and for an https site
  only its https pages.
- **A series' page can't have another site asked in your name.** The address of its cover could lead to another site you
  had open, and that site then got a request with your login there. A cover is now asked for only through a tab of the
  series' own site.
- **A page can't fill or freeze Shiori.** A script on a manga page could put addresses of a megabyte into your synced
  reading history, stop Shiori for 20 seconds with thousands of long links, or use up the space Undo needs.
- **A damaged or tampered library.json in your cloud** can't stop sync, and a change dated beyond any clock no longer wins
  for good.

### Fixes: reading and new chapters

- **Chapter 10,5 is 10.5.** With the browser in English, a chapter typed with a comma became 105 (Firefox did not
  take it at all). In the popup, the series window, *Add series* and the reading box the comma is now the decimal
  point.
- **Weeb Central and MangaDex: a chapter counts for its own series.** After you had seen a page that lists chapters of many
  series (the home page, the latest updates), one of them could count for the first series on that page, and yours stayed
  where it was. If you read there, look once whether a series jumped ahead; opening a chapter puts what Shiori had learnt
  right. *Next* inside the site's own reader counts too when the page's title comes late.
- **Chapters you had open while Shiori was updated** count and get their box again. They did only after a reload.
- **Thunderscans, Arena Scans, King of Shojo:** with a series and its sequel pinned (*Hero*, *Hero 2*), some chapters of
  the sequel were taken for the first part's. And a chapter the site lists under another spelling of the title was
  offered as **Next**, but then not counted.
- **Undo stays when Chrome puts a tab to sleep.** The chapter you had taken back was counted again when you came back.
- **Every series Shiori could not check says so.** When a site stopped it, only the first ones were marked and counted in
  the popup; the other series there looked up to date. The ones not asked for the longest now go first, so with a site
  you have open only for a moment all get their turn.
- **MangaFire, Kagane and MangaPin's own reader** can't be checked for new chapters. *Check releases* answered "No new
  chapters." there, and Sites said "Working". Both now say so.
- **Behind a bot check** the message says what is missing: no tab of the site open, your tab refused as well, or no
  answer from it. The check runs as soon as the site lets you in, not only a minute later.
- **A site that is down behind Cloudflare** (error 522 and the like) is no longer called a bot check.

### Fixes: sync, import and trash

- **Replace with a MangaPin file** no longer takes a cover away that is missing from the file (MangaPin loses some).
- **Replace brings a series back from the trash as you left it.** It came back as the backup had it: what you had
  read and changed between the backup and the delete was lost.
- **A backup from before 0.5** adds no second copy of a series on a site Shiori got to know since (Weeb Central,
  MangaDex, Manganato, MangaFire).
- **A CSV never moves another series on.** Some sites (Naver) tell their series apart only after the *?* of the
  address, which Shiori can't: such a row is left out, with a warning, when it means another one of yours.
  A series you have that a list moves on is no longer *read just now*: the list's date counts, as for a new one.
- The Help's OpenCloud command makes an app password for a year. As it was, it ended after 3 days, and sync with it.
- **A series you deleted and pinned again keeps its new chapter.** When two computers had pinned it on their own before
  they synced, and one was off since, that one could bring its old chapter back.
- **Next no longer sticks to an old chapter** after a check that ran while the computer's clock was ahead.
- **After a time with a wrong clock** (another system on the same PC, a wrong date) checks and syncs go on. Set while the
  clock was ahead, their next turn stayed that far away: a month ahead was a month without either, and nothing said so.
- **One cover your cloud can't give back** no longer counts as "Sync does not work": what you read is synced.
- A sync behind a server that compresses its answers (nginx, Caddy) can upload again. A sign-in page your server sends
  instead of the library is called one.
- **Firefox:** a server with a port in its address (`https://nas.example:8443`) works once you allow it.
- **Deleting the Shiori folder in your cloud** no longer makes the next sync fail: it puts everything back at once.
- **Firefox: Test connection, Save and the list of backups** with a server that doesn't answer said "Receiving end does
  not exist" and could save nothing. Firefox stopped Shiori while it waited.

### Fixes: the library and the popup

- **A double click presses one button.** On a notice (*Save ch 60*) or **Restore** in the Trash, the next one slid under
  the mouse and was pressed too: another series was set to a chapter you had not read.
- **The open popup follows the page.** A chapter that counted meanwhile was not shown, and **Set** put the old one back.
- **Sync settings keep what you typed** when you press *Sync now*, look at another tab or give site access.
- **Series window:** a year with a digit too many erased the date, a tag without a letter (*18+*) and an address you had
  pasted under *Move to another site…* were dropped by **Save** without a word. You are told now. Closing the picker of
  *Upload image…* no longer counts as the first Escape.
- **Pages open at their top**, and the library where you left it. The page you had open last time comes at once, not
  after all covers. *Sites* keeps showing a check under way and why it failed.
- *Add series* with one you already have says so in its window, and that the chapter you typed was not saved. **Save** says
  *Saving…* while it waits. In the Trash the question before *Delete now* names the site.
- By keyboard: the focus stays in the notices and, with two of one title in the Trash, on the right one. *Show as table*
  in Stats stays open. On small screens *Sites* fits, and a long question can be scrolled.

## 0.8.1

Fixes from three audits of the whole app after 0.8.0, and a few new things: Shiori now says when it can't look, watches
your paused series, and brings back a backup by itself. **Update soon:** the first two fixes under *Security* close holes
that 0.8.0 has.

Update every computer, in any order. It syncs with 0.7 and 0.8 meanwhile; one that isn't updated yet goes on
showing the wrong number for a latest chapter you corrected.

**How to update:** the release's files into the **same folder**, then ↻ on Shiori's card in
`chrome://extensions`. Restarting the browser is not enough: Chrome then shows the new pages and goes on
running the old Shiori, with its hole. From this version on the popup and the library page notice, and reload Shiori
themselves: if one closes right after an update, open it again.

### New

- **A notice when a site or sync has stopped working.** Until now only a tile or a small label said so, and missing
  chapters looked like no news. When no check of a site has worked for 3 days, or automatic sync has failed for a
  day, a notice says why and opens the right page. Each comes once, until it works again. The popup says how many
  series could not be checked.
- **Series in Hiatus are checked once a week.** When one you had read to the end goes on, a notice offers to move it
  back to *Reading*.
- **Backups in your cloud** (☰ → Import / Export): choose one of the copies your cloud keeps, see what would change,
  and import it. No more looking for the file in your cloud's own pages. *Replace* brings back deleted series; it
  never turned back edits or reading, and the Help now says so. After you change the server, the new one gets its
  first copy the same day (it waited for the next day).
- **A wrong latest chapter can be corrected** (*Edit details* → **Latest chapter**). When a site listed chapter 1223
  for 123, the +1100 stayed for good. Yours now counts on every computer, and checks skip the wrong number.

### Security

- **A manga page can no longer operate the reading box.** A script on a page could make the browser draw the
  box where the page can reach it, read it and press its buttons without a click of yours: change the chapter
  or folder of the series you have pinned on that site, and pin others. It could not change series on other
  sites, and could not reach your password or the sync server.
- **In Firefox a page could press the box's buttons in another way too:** when your mouse passed over the box, a script
  could change the chapter and folder of the series of that page. The box now acts only on your own clicks and keys. A
  script can still *read* the box in Firefox: your progress there, the series *Next: …* names, and your folder names
  while Pin or Edit is open. The box turned off (☰ → Settings → Reading indicator) shows a page nothing.
- **Firefox: Shiori's own requests can no longer be sent to your home network by a redirect.** The browser rules for it
  worked in Chrome only.
- **The box's size no longer gives away your next series.** A page could work out from it which series
  *Next: …* names.
- **Import and sync leave out a series of the site `__proto__`.** Only a tampered file could hold one. Checking
  it could show other sites as *Not working* until the browser restarted Shiori's background.
- **Export CSV: text from a manga site can't become a formula.** Shiori already guarded a name or tag that
  starts like one. But a spreadsheet that splits at semicolons (the default in many countries) starts a new
  cell in the middle of a name such as `Name;=1+1`, and computed it. The guard now goes there too, in names,
  tags and addresses, and importing the file takes it off again. If you open an older export of yours in a
  spreadsheet, export it again first.

### Fixes: reading and new chapters

- **A page that did not load no longer counts as read.** Without a connection, or when the site answered with
  an error, the chapter was saved after 5 seconds all the same. The browser's own error page now counts
  nothing (Chrome only), and on a site's error page the box asks.
- **Chapters that are still locked** (paid early access) are not offered as **Next**, and opening one asks
  before it counts. It is new once it is free.
- **A laptop that wakes up before its Wi-Fi** marked every series *check failed* and looked again 6 hours
  later. Shiori now waits for the connection, and tries again after an hour when a site was down. A site that
  did not answer is also no longer reported as moved to another address.
- **A chapter whose title comes late counts** (Weeb Central, MangaDex, MangaFire: a slow page, or a bot check
  first). Shiori looks again for a minute. A number inside the series' name (*Night Watch 2 - Chapter 14*) is
  not taken for the chapter any more.
- **comix is checked again.** Its bot check (Cloudflare) now stops everything that has not passed it, so every check failed.
  While you have the site open in a tab, Shiori asks through that tab, with the pass your browser got there. Open any
  comix page, and its waiting series are checked. Covers come the same way.
  The same for every other site with such a check.
- **Check releases** pressed while the automatic check runs now checks your folder too; it only waited for that one.
- **Thunderscans, Arena Scans, King of Shojo:** chapters at unusual addresses (`/chapter-23/`,
  `…-chapter-120-end`) were missing from the list, so Continue jumped over them.
- **Pin on a reader page** (`/episode-5/viewer`, `/chapter-5/p/2/`, `/volume-2/chapter-12/`) of a site Shiori
  doesn't know pinned that one chapter. It pins the series now. Pin also cut titles at a hyphen: *The Well-Read
  Princess* became *The Well*.

### Fixes: sync, import and trash

- **Importing a newer MangaPin file keeps what you did in Shiori.** A file can write a series' address another
  way (with `www.`, a slash at the end, or the old name of a site). It was taken for another series: **Replace**
  put your chapter and score back to the file's, and Merge added the series a second time.
- **Delete and Restore keep a chapter you set back and a score or date you cleared,** also when you import an
  older backup later.
- A new app password saved while a sync was still trying the old one could be paused by the old one's refusal.
- A damaged file list from the sync server can't stall Shiori.

### Fixes: the library and the box

- **The library keeps its place.** A sync, a release check or a chapter read in another tab redrew the page and
  shifted it under the mouse. The keyboard focus stays too.
- **An open series window follows** when you read on in another tab. While you edit, it stays as it is.
- **Move no longer erases a half-typed score or date.** It saves your edits first, but did not check them.
- **The box shows its question whole:** *Chapter 40 · you were on 38* was cut off before the number.
- **Windows close only when you mean it:** not when you drag a text selection out of one or double-click a
  tile. On a small or zoomed-in screen you can now scroll to their buttons.
- An empty folder that is gone shows the whole library instead of nothing, folder tabs past the edge have a
  scrollbar, an empty import file is refused in words, "Sync error" goes when you remove the server, and **Set**
  pressed twice in the popup shows the series once.
- **Series window: Save and Delete say so when the series is gone.** When a sync, another library tab or a
  Move took the series away while its window was open, a new chapter or **Delete** closed the window as if it
  had worked. The window now stays, with what you typed.
- **Sites: "Not working since" is the day a site stopped working.** It was the time of the last check, so a site
  that has been down for a week seemed to have stopped a few hours ago.
- **The box's buttons work right after a pause.** The browser stops Shiori's background when it has nothing to
  do and starts it at your next click. A button pressed at that moment could answer "The page changed: open the
  form again", because the domains you switched sites to and the chapters Shiori had learnt were not loaded yet.
- **Series window: a slow Move no longer closes another series' window.** A move can take half a minute. If you
  closed its window meanwhile and opened another series, that one was closed when the move was done, with what
  you had typed in it. A cover that came late was shown on the wrong series in the same way. Move also says it
  is on its way, and pressing it twice asks once.
- **Undo stays in every tab.** When two tabs saved a chapter at the same moment, or one closed while another
  saved, one of them could lose its **Undo**.
- **Next stays when you open several chapters at once.** Tabs that loaded together overwrote what each had
  remembered of its series' chapters: the box could have no **Next**, or ask before going on across a chapter
  number the site doesn't have (63 → 65).
- **CSV import:** a new series on two rows of the file is read on the day its row says. It counted as read
  just now, and came first under *Last read*.
- The question before a delete says where the trash is: ☰ → Trash.
- Firefox: after an update a tab that was open no longer shows two reading boxes, one of them dead.
- Every change is now tested in Firefox 128 and a recent version too.

## 0.8.0

New ways to keep a big library in order. It syncs with 0.7: update your computers in any order.

**How to update:** the release's files into the **same folder**, then ↻ on Shiori's card in
`chrome://extensions`.

### New

- **Continue is always in the series window,** next to *Open series*. It opens the next chapter, or **Back
  to ch N**, the last one you read, when you are caught up. On sites without built-in support, Shiori now
  remembers the address of the chapter you read last, so Continue is there after the next chapter you read.
- **Search finds tags,** by the start of a word: *slice* finds *Slice of Life*. Press **/** to go to the
  search box.
- **Select several series** (Library → **Select**), then move them to a folder, add or remove a tag, or
  delete them together. Only series you can see are changed. Delete asks first, and goes to the Trash.
- **Hear of a series only once several chapters are waiting** (☰ → Settings → New chapters): the number on
  Shiori's icon, the popup's list and the next series the box offers wait until then. The library still
  shows every **+N**. Each computer has its own number; it starts at 1, so nothing changes until you set it.
- **Duplicates** (☰ → Duplicates) lists series with the same title, on two sites or on one. **Keep this
  one** takes the furthest chapter of them, and the others go to the Trash. Titles written differently are
  not found.
- **Move all** (☰ → Sites → **Move all…**): when a site closes, paste the address of one of its series on the
  new site. Shiori finds the others there, checks each page's title, and shows you the list before anything
  moves. It opens a page every 1.5 seconds or so, so 100 series take a few minutes. It can't do this on sites
  with an id in each address (Comix, Kagane, MangaDex, MangaFire, Weeb Central).
- **The ☰ menu shows the version you have,** at the bottom.

### Fixes

- **Moving a series keeps the day you last read it.** It counted as read at the moment of the move, in the
  *Last read* order, the stats and the CSV.
- **Moving a series syncs first** (with automatic sync on). A chapter your other computer had read on the old
  site, and this one had not heard of yet, stayed behind.
- The next chapter's link is right on sites that are on http only, or on a port of their own.
- **Sync settings:** what you change while the page is still filling in stays. It could jump back, and Save then
  kept the old value.

## 0.7.1

Fixes only, found in an audit of 0.7.0. It syncs with 0.7.0: update your computers in any order.

**How to update:** the release's files into the **same folder**, then ↻ on Shiori's card in
`chrome://extensions`.

### Fixes

- **The Next link stays right.** On a site that changes its chapter addresses (Thunderscans), the link to
  the next chapter could stay a dead one. Release checks now replace an address the site's chapter list no
  longer has. And after you set a series back across a missing number (65 → 63, no 64), the next release
  check offers 65 again.
- **Release checks run again after the computer's clock was wrong.** Series checked while the clock ran
  ahead were skipped until that future time, also by **Check releases**. The update notice, site icons,
  cover lookups and the backup reminder waited the same way.
- **Accents in an address** (`/manga/café/`) on a site Shiori has no adapter for, with the chapters at
  `/café-chapter-3/`: reading them now counts, and release checks find them. Series you already added need
  nothing.
- **Import:** a file you changed and pick again is read again (Shiori kept using the old text), and one that
  can't be read says so. The cover upload also takes the same file again.
- **Pin** refuses a tracker's page (MyAnimeList, AniList…), as Add series, Move and the CSV import do.
- The series window no longer closes as if saved when you empty **Progress**: it asks for a number.
- The popup says when release checks are off, instead of "every 6 h".
- Weeb Central and MangaDex: past 5,000 remembered chapters, the oldest is forgotten, not the first in the
  alphabet.

## 0.7.0

> [!IMPORTANT]
> **Update every computer you sync.** 0.7.0 adds the trash to the synced library. Once one computer
> syncs with 0.7.0, a computer still on 0.6 stops syncing and says "written by a newer Shiori" until you
> update it too. Nothing is lost meanwhile: it syncs again, with everything, once it runs 0.7.0. A 0.7.0
> backup can't be imported into 0.6 either.

**How to update:** as for 0.6.2: the release's files into the **same folder**, then ↻ on Shiori's card in
`chrome://extensions`.

### New

- **Trash.** A series you delete waits in ☰ → Trash for 30 days, on all your synced computers.
  **Restore** brings it back with its chapter, folder, tags, score, dates and cover, on either computer.
  **Delete now** and **Empty trash** delete for good. Until now, Delete was final at once, and so was a
  notice's **Delete it again** (a deleted series that a backup brought back): it now goes to the trash too.
- **List view.** **Grid / List** above the library: a row per series with its chapter, new chapters and
  when you last read it. Each computer keeps its own choice.
- **Sort by Last read**, next to the other sorts.
- **Add series** by its address. Paste a series or chapter page, on any manga site: Shiori reads the name
  from the page, starts at the chapter in the address and finds the cover. You don't have to open the page
  and pin it. A series you already have opens instead. A tracker's page (MyAnimeList…), a page that doesn't
  exist and addresses on your home network are refused.
- **CSV import and export** (☰ → Import / Export).
  - **Export CSV**: a spreadsheet of your library, one row per series.
  - **Import a CSV**: a list from another tracker or a spreadsheet. It only adds: new series come in with
    their row, and a series you already have only moves to a further chapter, never back, keeping its own
    folder, name and tags. Rows without a series address, or with a tracker's page (MyAnimeList…) as
    their address, are left out and listed in Warnings.

### Changes you'll notice

- **A skip asks first.** Shiori saves the next chapter by itself, as before. A chapter further on
  (22 → 66, or chapter 103 of a series you haven't started) waits in the box: *not saved · you were on
  22*, with **Save ch 66** and **No**. No answer counts as No. Reading on from where you were counts
  again (23 after a No to 66, chapter 1 after a No to 103), and so does the next chapter across a missing
  number (63 → 65, as the box's Next button offers it). A tab you opened ahead counts once you come back to
  it in order. Shiori syncs once first, in case your other computer read up to there. With the reading box
  off, or on a site where Shiori can't draw it, a skip waits in a notice in the popup and the library
  instead. Until now a peek
  at chapter 100 of a series you never started was saved with no Undo, and so was any chapter the site
  already had.
- Delete asks "It stays in Trash for 30 days…" instead of saying it is gone everywhere.
- **Move to another site** takes a chapter you read on the new site before (noted as read before pinning)
  only if it is the next one. One further on may have been a look: it waits in a notice with **Save ch N**.
  Until now Move saved it without asking. Restore does the same. Like Add series, Move now refuses a
  tracker's page, a page that doesn't exist and addresses on your home network.
- The library toolbar has an **Add series** button. Below 1360 px wide the toolbar takes two rows.

### Security

- **A site can't send Shiori into your home network.** A manga site that redirects Shiori's request to
  your router or another device at home gets nothing through (Chromium; your sync server is let through),
  and in every browser Shiori never reads what answers there. Until now, the request went out, and a
  release check read the answer. This uses one new permission, which installs without a
  warning. See [Your home network](docs/how-it-works.md#your-home-network).

### Fixes

- A chapter page whose title names another chapter than the site's list (a page that says chapter 999
  while the list says 6) asked the site every 1.5 s while the tab stayed open. A skip no longer asks the
  site at all: the box asks you.
- **Pin** and **Move** on a site Shiori has no adapter for, with the series at `/manga/x/` and its
  chapters at `/x-chapter-3/` (the MangaThemesia theme), now take the series its chapters belong to.
  Until now its chapters never counted, and the box offered to pin it a second time.
- The series window saves a cleared Score, Type, Started or Finished. It shows a tag that another series
  spells otherwise ("Rival arc", "Rival Arc") ticked, and keeps it when you change the tags. It opens
  for a series whose dates an import brought as text.
- Settings: a pick changes only that setting. A second library tab, or Settings opened while a big library
  was still loading, could send older settings back and switch the reading box off.
- The library page is drawn at once, and covers come in as they load (at 5,000 series the page stayed
  blank for about 8 seconds).
- A site that fails once (one series' check, or one run of all your series where it was down for a
  moment) no longer looks for its site on other domains: it takes two failures running, or three checks in
  a row in one run. A "site moved?" notice goes once the site answers again. A parked domain that repeats
  the address you asked no longer counts as showing your series, and a new domain is tried with the series
  you read last, not the first ones you pinned (which the site may have removed).
- Sites: a domain you picked stays picked when the page is drawn again.
- Export: an emoji where a big backup is cut into parts is saved whole.
- The reading box's **Undo** stays on every page of the chapter (a reader that puts its page number in the
  address). Until now it went away for 5 seconds after each page turn.
- **Pin** in the popup pins the page it showed. If the tab went on to another series meanwhile (a page's
  script), it says so instead of pinning that series under the name you typed.
- A cover image sent without its size is read only up to 15 MB, as one with its size. A site page that lists
  hundreds of icons gets only its 4 best asked.

## 0.6.2

**How to update:** download the release, put its files in the **same folder** as before, replacing the
old ones (`manifest.json` stays directly in that folder), then press ↻ on Shiori's card in
`chrome://extensions`. Chrome treats another folder as another extension, which starts with an empty
library (sync brings it back).

### New

- **A chapter counts only once its tab is in front.** A chapter you open in a background tab counts when
  you switch to it and stay 5 seconds.
- **A welcome panel** in an empty library says how to start: pin a series, import a backup or a MangaPin
  export, set up sync.
- **Copy diagnostics** and **Report a problem** (☰ → Sync → Status). Diagnostics hold no series names,
  addresses or password, and you see them before anything is copied.
- **Backup reminder without sync:** a week after you start, then every 30 days, Shiori reminds you to
  export a backup.
- **Update notice:** Shiori tells you when a newer version is out.
- The library reopens on the tab you left.

### Tracking

- Readers that put the page in the address (MangaDex's `/chapter/<id>/N`, readers with `#page-N`): turning
  pages no longer restarts the 5 seconds, so chapters you read quickly are saved.
- On sites Shiori doesn't know, the chapter is the number in the chapter part of the address: a series
  called "ch-3-boys" is no longer pinned at chapter 3.
- A page that sets a huge address can no longer freeze Shiori.

### Reading box

- **Next** is opened by Shiori, not the page: the site never learns which series you read next.
- A page can't hide or fade the box to make you click through it.
- Pin and Edit keep your chapter out of the form fields, and the box uses only the system font: a page
  can't read your series or chapter from it.
- "caught up ✓" shows again, and Pin no longer fills your tags with a site's whole genre list.
- **Save ch N** for a chapter far ahead stays after Chrome puts Shiori's background to sleep.
- Faster with many manga tabs open.

### Sync

- Errors say what's wrong first: a wrong password, a redirect to another server, a full cloud, an
  unreadable `library.json`, a server backup copy that failed.
- Chrome no longer cuts off a sync, a release check run or the search for a moved site halfway.
- Slow connections get the time they need, for big libraries and many covers.
- Covers stop on a refused login, "too many requests" or maintenance; a new computer stores covers 50
  at a time.
- A sync with nothing new is one small request; during a release check run, Shiori syncs at most once
  a minute.
- No more false "Older progress came back" notices from your other computer's reading.
- A clock running ahead on one computer can't undo a folder rename.

### Import and export

- Big libraries import and export in parts (files over 64 MB used to fail).
- Importing your other browser's backup no longer raises a false "Older progress came back" notice.
- A shared backup can't move a site to a look-alike domain.
- The import says how many MangaPin entries it left out.

### Release checks and covers

- A site that says "too many requests", answers with a bot check (on another of its own domains too),
  fails, or cuts pages off is left alone for the rest of that run: its series wait for the next one.
  Pages over 10 MB are refused.
- Checking one series (a new pin, Check now) doesn't wait for a whole run.
- The series window says why the last check failed.
- Page readers stay fast on hostile pages.
- Home network names (FRITZ!Box, `.home`, `.lan` and others) count as local: Shiori never asks them.
- The search for a site's new domain finds series whose names have an apostrophe or "&".

### Popup and library

- The popup shows the Unread list at once, covers after.
- A pin from the popup isn't lost when the popup closes during a slow cover.
- After **Set back**, the popup and the series window no longer offer the next chapter found before,
  which skipped chapters and saved over your correction.
- The library draws once, search waits for a pause in typing, and covers off screen load later.
- Keyboard focus stays where it was, and results are read out to screen readers.
- Notices change one at a time, and a fix that's refused says why.

### Changes you'll notice

- **Next** opens in the same tab (no middle-click or Ctrl-click).
- Pin form: when you had read further than the page you're on, the chapter field stays empty (empty means
  that chapter); type 0 to start from the beginning.
- While a sync, a release check run, a cover lookup, a pin or a site icon download runs, Shiori keeps
  Chrome's background awake.
- Form hints are in the field labels.
- Checks of single series run next to a release check run.
- "Older progress came back" now comes only from **Replace my library with the file**; a sync or a merge
  import no longer raises it.

### Heads-up

If 0.6.1 showed you an "Older progress came back" notice after a sync, it may be false: dismiss it with
×. Press **Set back** only if you know the chapter is wrong.
