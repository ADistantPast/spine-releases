# Spine

**An audiobook reader that shows you the words as you hear them.**

Point Spine at an audiobook and it listens to the whole thing once, writing down
every word and exactly when it is spoken. After that, playing the book gives you
the text on screen with the current word lit up — the way a lyric video follows
a song. You can read along, skim ahead, search the whole book for a half-remembered
phrase, and tap any word to jump to that moment.

Everything happens on your own computer. There is no account, no subscription and
no server — your books never leave the machine.

This repository is only where the downloads live. The source is private.

---

## Read a book right now, with nothing to install

**[Open the web reader →](https://adistantpast.github.io/spine-releases/)**

Open **Import** to select an M4B, MP3, M4A, MP4, or Spine book. Use
**Open an audiobook folder** to play a folder of chapter files as one book.
Spine sorts the tracks in numeric filename order and saves one listening
position. If your browser has no folder picker, select the chapter files
together using **Or open a file**.

Audio stays on your device. The web reader saves a local copy of direct
audio imports for offline playback when browser storage is available.
Use the Windows app if you also want to transcribe an audiobook.

### Make it an app

The reader can install itself, with no app store and nothing to approve:

| | |
|---|---|
| **Mac, Chrome or Edge** | the install icon in the address bar, right-hand end |
| **Mac, Safari** | **File → Add to Dock** — needs macOS Sonoma or newer |
| **iPhone or iPad** | Safari → Share → **Add to Home Screen** → **Open as Web App** |
| **Windows, Chrome or Edge** | the install icon in the address bar |

You get a real icon, its own window with no browser around it, and it opens
offline.

**On a Mac, Chrome is the easier route**, and not only because older versions
of Safari cannot do this at all — Safari has no *Add to Dock* before macOS
Sonoma, and its File menu simply will not have the item. Safari is also the
strictest browser about clearing stored data, so a book kept in Chrome is
less likely to need fetching again.

**Do this before you settle in with a book.** It is not decoration. Browsers
are allowed to clear a website's stored data when space runs short, and
Safari clears it after seven days of not visiting — but an installed app is
treated as software rather than a website and is left alone. Installing is
what makes the next part stick.

### Keep a book on the device

Open a book, then in **Library** tick **Keep offline** next to it.

Without this the reader remembers the book — the words, chapters, notes and
your place — but not the audio, because the audio is hundreds of megabytes
and it was only ever reading your file where it sat. So it would ask for the
file again each visit.

With it, the book opens on its own, offline, straight back to where you were.
Untick it whenever you want the space back; your place and notes stay.

---

## Download

[![latest release](https://img.shields.io/github/v/release/ADistantPast/spine-releases?label=latest&color=2563EB)](../../releases/latest)
[![released](https://img.shields.io/github/release-date/ADistantPast/spine-releases?label=released&color=6B665C)](../../releases/latest)

| | |
|---|---|
| **Windows** | `Spine-Installer-<version>.exe` from [the newest release that has one](../../releases) — about 1 GB. Most releases only change the interface and update in place, so they carry no installer; any recent one installs, and Spine brings itself up to date on its next launch. |
| **Android** | [**Spine-latest.apk**](../../releases/latest/download/Spine-latest.apk) — a link that always points at the newest build |
| **Wear OS watch** | [Spine-Wear-1.1.42.apk](../../releases/download/v1.1.42/Spine-Wear-1.1.42.apk) — install on the watch, with the matching phone app. Controls phone playback and book selection. |

Those badges read the release list directly, so the version above is always
the current one — nothing here has to be edited when a release goes out.

The `spine-web-*.zip` and `spine-android-web-*.zip` files are not for
downloading by hand. Spine fetches those itself when an update only changes
the interface, which is most of them.

### Installing on Windows

Double-click the installer. It installs just for you, so there is no
administrator prompt.

Two things you are likely to hit the first time:

- **"Windows protected your PC."** Click **More info**, then **Run anyway**.
  This appears because the installer is not signed with a paid code-signing
  certificate, not because anything is wrong with it.
- **On Windows 10 you may be asked to install the WebView2 runtime.** Spine
  draws its window with it and will not open without it. The installer checks,
  and links you to Microsoft's free download. Windows 11 already has it.

### Installing on Android

Open the `.apk` and let Android install it. It will ask you to allow installing
apps from wherever you downloaded it — that permission only lets the file be
opened, and you can turn it back off afterwards.

---

### Book covers

Tap the square cover button beside an audiobook title to choose an image. Covers
are shared with your cloud-paired Spine installs and supplied to Android media
displays, including the watch’s Now Playing screen. Both installs need the cover
update and the same book. Windows receives this through its interface updater;
Android needs version 1.1.42 or newer. The Wear OS APK goes on the watch only.

## What you get

**Read along with the narrator.** Every word is highlighted as it is spoken.
Tap any word to start playing from there.

**Chapters, found by listening.** Spine picks up the narrator saying "Chapter
Four" or "Prologue" and builds a chapter list from it. It gets most of them, and
you can rename, delete or add your own — the chapter numbers sit along the
timeline where they actually fall, so you can see how far in you are.

**A scrub bar that browses.** Dragging it moves the page, not your place. You
can look ahead at what is coming, or back at something you missed, and
playback carries on from where it was. A small mark on the bar shows where the
audio actually is, and "Snap to playhead" brings you back.

**Notes and bookmarks.** Select any passage to attach a note; notes appear as
green marks on the timeline. One bookmark per book, in red, for the place you
want to return to.

**Search the whole book,** by chapter name or by anything anyone said.

**Your place is kept,** per book, automatically.

**A sleep timer** that keeps working with the screen off.

**A compact view** — one sentence at a time, large. On Windows it pops out into
a small window you can leave in a corner.

---

## The phone app

The Android app is a **player, not a transcriber**. Phones are not fast enough
to do the listening part in a reasonable time, so the work happens once on the
computer and the finished book is carried across.

1. On Windows, open the book and choose **Export → Phone bundle**. You get a
   single `.spinebook` file — the audio plus everything Spine worked out about it.
2. Copy that file to your phone.
3. In the phone app, tap **Import** and pick it.

Everything else works the same: reading along, chapters, notes, bookmarks,
search, resume. It also puts proper playback controls on your lock screen and
in the notification shade, and it vibrates gently as you cross a chapter while
scrubbing.

Hold the scrub bar for a second and a reel of chapter numbers comes up — drag
left or right to spin through the book, let go to land.

---

## Updates

Spine checks for updates when it starts, and you can ask it to check again at
any time by tapping the version line at the bottom of the Library.

There are two kinds:

- **A small update (about 40 KB)** — most of them. Spine downloads it, swaps the
  files and restarts itself. On the phone this happens without reinstalling
  anything.
- **A full update (about 1 GB)** — only when the engine underneath changes. This
  runs the installer again.

Both are checked against a SHA-256 hash before anything is replaced.

---

## What it needs

**Windows:** Windows 10 or 11, 64-bit. An NVIDIA graphics card makes the
one-time transcription many times faster, but it is not required — without one
Spine falls back to the processor and simply takes longer.

**Android:** Android 8 or newer.

**Internet, once.** The first time you transcribe a book, Spine downloads the
speech model it uses (a few GB). After that it is cached and everything works
offline, including playback and reading.

**Disk space.** The Windows app is large, around 2 GB installed, because the
speech engine and its GPU libraries ship inside it.

---

## Where your library is kept

`%LOCALAPPDATA%\Spine` on Windows — one file per book holding the words, the
chapters, your notes and your position. Your actual audio files are never
copied or moved; Spine only remembers where they are.

Uninstalling asks before deleting any of that, because transcribing a long book
again takes a while.

---

## If something goes wrong

Spine writes what it is doing to `%LOCALAPPDATA%\Spine\spine.log`. If it will
not open, or a book fails to transcribe, that file explains why and is the
useful thing to send on.

A few common ones:

- **It opens and immediately closes** — almost always the missing WebView2
  runtime. Install it from Microsoft and try again.
- **Transcribing is very slow** — it is running on the processor rather than the
  graphics card. The log says which. It still works; it just takes longer.
- **A file will not play** — Spine plays mp3, m4a, m4b, mp4, wav, flac, ogg and
  aac. Anything else needs converting first.

---

## A fair warning about the text

The words on screen are what a speech model heard, not the publisher's text. It
is very good, but it guesses at names and invented spellings, adds its own
punctuation, and now and then writes something during a silence that nobody
said. It is excellent for following along and for searching. It is not a
substitute for the ebook.

---

## For maintainers and AI assistants: how releases work

Read this before shipping anything. It was written from the actual published
releases (checked 2026-12-20 against v1.1.42, v1.1.49, v1.1.58, v1.1.62,
v1.1.64, and the v1.1.65-preview.1 / v1.1.66-preview.1 pre-releases), not from
assumptions. If a future release contradicts it, update this section in the
same change.

### The one rule that matters most

**A commit to this repository does not update anyone's app.** Installed copies
of Spine check one URL:

```
https://github.com/ADistantPast/spine-releases/releases/latest/download/update.json
```

That is the `update.json` asset on the newest **non-prerelease** GitHub
release. Until a new release is published with a new `update.json` whose
`version` is higher than what an install already has, phones and desktops see
no update — no matter what was pushed to `main`, and no matter what version
strings in this repo say. (GitHub Pages does serve this repo's web reader, so
web-reader changes go live on push; that is the only thing a push ships.)

### There are three interface copies. Do not mix them up.

The reader UI exists in three variants that look alike and are **not**
interchangeable:

1. **Web reader (this repo).** `index.html`, `app.js`, `style.css`, plus
   `shelf.js`, `open.js`, `audiobook.js`, `sw.js`, the manifest and icons.
   Here `app.js`'s `api()` calls go to `SpineLocal` in `shelf.js`, which
   stands in for a server using IndexedDB/OPFS in the browser.
2. **Android interface.** The copy inside the Android app (and in the
   `spine-android-web-<version>.zip` update payload). It talks to the phone
   app's own local server for the library, positions and audio.
3. **Desktop interface.** The copy inside the Windows app (and in the
   desktop interface zip payload). It talks to the desktop backend.

**Never zip this repo's files as the Android or desktop interface update.**
The web copy reads books from browser storage; applied to the phone it cannot
see the phone's library. Interface zips must be built from the matching
interface copy in the private source. Likewise, a UI change made in this repo
must be applied to the other copies in the private source, or the next
publish from there will overwrite it here.

### Where the version number lives

One version number covers everything; never reuse a number, including ones
used by preview builds.

- This repo: `WEB_VERSION` in `shelf.js` and `VERSION` (`"spine-web-<version>"`)
  in `sw.js`. **Bump both together** — the service worker serves the shell
  cache-first, so a stale `VERSION` means installed web readers keep the old
  files indefinitely.
- Private source: `APP_VERSION` in `app.py`, `AppVersion` in `Spine.iss`, and
  `versionName` in `android/app/build.gradle.kts` must agree.
- Android `versionCode` increments on **every** Android build, preview or
  stable (1.1.42 = 63, 1.1.65 preview = 84, 1.1.66 preview = 85, so the next
  Android build is 86). Android refuses to install a lower or equal code over
  an existing install.
- Wear OS has its own APK/version; bump it when the watch app changes.

### Release types and their assets

Tags are `v<version>` for stable (e.g. `v1.1.64`) and
`v<version>-preview.<n>` for previews (e.g. `v1.1.66-preview.1`). Previews
**must** be marked pre-release on GitHub, or they become "latest" and the
update feed points at a test build. Verified patterns:

- **Full / native release** (engine or native code changed; e.g. v1.1.64):
  `Spine-<version>.apk`, `Spine-latest.apk` (byte-identical alias of the
  versioned APK), `Spine-Installer-<version>.exe` if Windows native changed,
  and `update.json`. In v1.1.64 the manifest carried no interface zips —
  everyone takes the full download.
- **Android APK release** (e.g. v1.1.58, v1.1.62): `Spine-<version>.apk`,
  `Spine-latest.apk`, usually `spine-android-web-<version>.zip` and a desktop
  interface zip, `Spine-Wear-<wearversion>.apk` if the watch changed (v1.1.58
  re-uploaded the 1.1.57 wear APK), and `update.json`. No new Windows
  installer; the manifest carries the old one forward (below).
- **Interface-only update:** no new APK or installer. The release carries the
  interface zips — `spine-android-web-<version>.zip` for Android and the
  desktop zip (named `spine-web-<version>.zip` in v1.1.42,
  `Spine-Desktop-UI-<version>.zip` in v1.1.49/v1.1.58; v1.1.49 also carried a
  `Spine-Web-<version>.zip`) — plus `update.json` with a bumped `version`.
  Installs whose native app is new enough swap the interface files in place;
  older ones fall back to the APK/installer the manifest points at. That
  fallback is why the manifest must always carry working installer/APK
  entries, even when they did not change.
- **Preview build** (e.g. v1.1.65-preview.1, v1.1.66-preview.1): pre-release
  flag set, a single `Spine-<version>.apk` asset, no `update.json`, notes say
  it is a test build to install over the current copy. Previews consume their
  version number and `versionCode` permanently.

### The update.json manifest

Every stable release carries `update.json`. Shape, as published (v1.1.42
through v1.1.64):

```json
{
  "version": "1.1.64",
  "notes": "One or two plain sentences shown in the update prompt.",
  "installer": { "url": ".../Spine-Installer-<v>.exe", "size": 0, "sha256": "..." },
  "web":       { "url": ".../Spine-Desktop-UI-<v>.zip", "size": 0, "sha256": "..." },
  "webRequiresApp": "1.1.44",
  "android": {
    "url": ".../Spine-<v>.apk", "size": 0, "sha256": "...",
    "apk":  { "url": ".../Spine-<v>.apk", "size": 0, "sha256": "..." },
    "web":  { "url": ".../spine-android-web-<v>.zip", "size": 0, "sha256": "...",
              "requiresApp": "1.1.58" },
    "wear": { "url": ".../Spine-Wear-<v>.apk", "size": 0, "sha256": "...",
              "requiresPhone": "1.1.57" }
  }
}
```

Rules that the published manifests follow:

- **Every payload entry has `url`, exact byte `size`, and `sha256`.** Installs
  verify the hash before replacing anything; a wrong size or hash means the
  update is refused.
- **Unchanged payloads are carried forward by pointing at the older release's
  URL**, with that file's original size/hash — e.g. v1.1.62's manifest points
  `installer` at the 1.1.44 installer in the v1.1.49 release, `web` at the
  1.1.58 desktop zip, and `wear` at the 1.1.57 wear APK; v1.1.64's manifest
  likewise carries the 1.1.57 wear APK forward. Do not re-upload identical
  payloads under the new tag just to make URLs match the version, and never
  drop an entry because it did not change.
- `android.url`/`size`/`sha256` duplicate `android.apk` (legacy field; keep
  both, identical).
- `webRequiresApp` is the oldest desktop native version that may take the
  desktop interface zip; `android.web.requiresApp` is the same floor for
  Android; `android.wear.requiresPhone` is the oldest phone version the wear
  APK works with. Set the floor to the first native version containing
  whatever the new interface depends on — when in doubt, the current version.
  In v1.1.64 the `web`/`android.web` entries were omitted entirely because
  that release required the full download; omitting them is how you force
  that.
- `notes` is a single string, not a list.

### Signing: why APKs are built on the owner's PC

Published APKs are signed with the Android debug keystore on the owner's
machine (`~/.android/debug.keystore`). Android refuses to upgrade an install
whose signing certificate changed, so an APK built on any other machine —
including an AI assistant's — **will not install over existing copies**
without uninstalling first and losing the on-phone library. Build and sign
APKs (phone and wear) on the owner's PC with that keystore. Interface-only
updates do not have this problem, which is another reason to prefer them
when native code did not change.

### Checklist: interface-only update

1. Make the change in **all** interface copies it applies to (private source
   Android + desktop, and this repo for the web reader).
2. Pick the next unused version. Bump `WEB_VERSION` + `sw.js` `VERSION` here;
   bump the private-source version strings to match.
3. Push this repo (web reader goes live via Pages).
4. Build `spine-android-web-<version>.zip` from the **Android** interface
   copy and the desktop zip from the **desktop** copy. (Exact zip contents
   are defined by the private source's packaging; not verified from this
   repo — check a previous zip or the private build before inventing a
   layout.)
5. Write `update.json`: new `version`/`notes`, new zip entries with size +
   sha256, installer/APK/wear carried forward from the previous manifest.
6. Publish a non-prerelease GitHub release tagged `v<version>` with the zips
   and `update.json`. (Also re-upload `Spine-latest.apk` only if the APK
   changed; otherwise the previous release's alias is what
   `releases/latest/download/Spine-latest.apk` must still resolve to — note
   that URL resolves against the *newest* release, so if the new release has
   no `Spine-latest.apk` asset, that download link breaks. When in doubt,
   include a copy of the current APK as `Spine-latest.apk`.)
7. Verify (below) before telling anyone to update.

### Checklist: full Android / Windows release

1. Bump version everywhere above; increment Android `versionCode` (and wear
   if it changed).
2. Build APK(s) on the owner's PC with the existing keystore; build the
   Windows installer if native Windows code changed.
3. Release assets: `Spine-<version>.apk`, `Spine-latest.apk` (identical
   bytes), `Spine-Wear-<version>.apk` if changed,
   `Spine-Installer-<version>.exe` if built, interface zips if installs
   should also be able to patch in place, and `update.json`.
4. Manifest: point changed entries at the new assets, carry the rest forward,
   set `requiresApp`/`webRequiresApp` floors honestly (omit the zip entries
   to force the full download, as v1.1.64 did).
5. Publish as non-prerelease `v<version>`, then verify.

### Checklist: preview build

1. Use the next version number and `versionCode` — they are spent even if the
   preview is discarded.
2. Tag `v<version>-preview.<n>`, mark **pre-release**, attach only
   `Spine-<version>.apk`, no `update.json`, notes say what to test and that
   it installs over the current copy.

### Verification, every release

- `releases/latest/download/update.json` returns the new version (this also
  proves the release is not flagged pre-release and is the newest stable).
- Every `size`/`sha256` in the manifest matches the asset it points at,
  including carried-forward entries.
- `releases/latest/download/Spine-latest.apk` downloads and is the intended
  APK.
- The web reader on GitHub Pages reports the new version (Library footer),
  which proves `WEB_VERSION`/`sw.js` were bumped and Pages rebuilt.
- On a real phone: Check for updates offers the new version, applies it, and
  the library/positions survive. On Windows likewise if the desktop zip or
  installer changed.

### Current state (2026-12-21) — update this when it changes

- Latest stable release: **1.1.89** (Android interface-only update; the APK
  remains 1.1.64). Previews 1.1.65 (code 84) and 1.1.66 (code 85) exist as
  pre-releases, so the next version is **1.1.90** and the next Android
  `versionCode` is **86**.
- The 1.1.67 sync-orb toolbar layout change, the 1.1.68 top-bar
  right-padding fix, the 1.1.69 vertical segbar padding fix, the
  1.1.70 return-from-other-app stall fix (skip the playhead re-snap and
  forced layout when nothing moved while away; coalesce duplicate
  resume/media/cover-sync work), and the 1.1.71 drawer redesign
  (Settings/Library/Chapters/Notes/Import containers) plus reading/book
  mode (webtoon scroll, pure-book fullscreen spread, two-/three-finger
  exits, Bluetooth icon button), the 1.1.72 two-/three-finger exit
  and fullscreen-entry fix, and the 1.1.73 library drawer polish,
  compact reading pill, symmetric two-/three-finger gestures, and
  Apple Books-style corner-peel page turn, the 1.1.74 WebGL
  conical page-curl rebuild (textured mesh leaf, 1:1 finger tracking,
  velocity release), gesture ladder from the listening view, and
  status-strip chapter head, and the 1.1.75 Astra page-turn rebuild
  (live-DOM sheet replacing the WebGL leaf, shared crease, silhouette
  cast shadow, constrained corner arc, hardened turn lifecycle), and
  the 1.1.76 fullscreen status-strip divider (the listening top
  bar's 1px --hair line under the book-mode strip), and the 1.1.77
  chapter-head row (the head moves below the status row so the Fold
  cover-screen camera no longer covers it), and the 1.1.78 running
  heads (chapter below the divider line; in a spread, chapter over
  the left page and the page number over the right, replacing the
  bottom folios), and the 1.1.79 top-geometry polish (the page
  runs all the way up to the divider line, running head printed
  on the page a little lower, heads fade while a leaf turns), and
  the 1.1.80 top-bar treatment (the status bar a shade darker than
  the page so it reads recessed behind the sheet, the divider line
  moved down to close the bar, page and peel below it), and the
  1.1.81 layer-order fix (the bar's colour layer moved to the very
  bottom of the fullscreen book, under the page stage, so a turning
  leaf paints over the bar and its divider line instead of being
  cut off at it; a top corner now rises into the bar area, capped
  on-screen, in both the tap arc and drag tracking, while at rest
  the page still starts below the line), and the
  1.1.82 top-bar trim (bar 8px shorter so the clock, icons and
  camera sit centred in it, a soft shadow under the bar onto the
  page, spread bottom folios back on both pages, the bottom
  corner riding the bottom edge through the bottom inset so the
  sheet reaches the screen bottom mid-swipe, and play intent
  resynced on exit from book mode so the first play press after
  reading is never eaten by a stuck flag), and the
  1.1.83 shadow-direction fix (the page casts its shadow up onto
  the top bar, darkest at the divider and fading up, instead of
  the bar shadowing down onto the page; the hard hairline stays
  at the page top and the turning leaf's cast shadow rides over
  the bar), and the
  1.1.84 reading-position sync (a settled page turn commits the
  first word of the left/single page: its timestamp is saved
  locally at once, the paused audio seeks there, and the sync
  push is coalesced to at most one per 10s while reading,
  flushing on exit or app hide; entry and cancelled turns commit
  nothing, leaving the reading column commits its anchor), and the
  1.1.85 bottom-footer treatment (the home-indicator inset area
  mirrors the top bar: recessed darker strip sent to the back
  under the stage, hard hairline at the page's bottom edge, the
  page casting its shadow down onto the footer, darkest at the
  line and fading down; footer height is the bottom inset clamped
  18-40px and the turning leaf still paints over it to the
  screen's bottom edge), and the
  1.1.86 gesture fix (a legacy three-finger touchstart handler that
  entered reading the instant the third finger landed was removed, so
  the multi-finger ladder fires exactly once on lift for the max
  finger count in the mode the gesture started in: listening
  two->reading, three->fullscreen, no double-fire), and the
  1.1.87 paper grain (a subtle 3.5% tiled fractal-noise overlay,
  180px SVG tile, pointer-events none, over the fullscreen book
  pages inside the spread and on the turning leaf's back face so
  the sheet matches at rest and mid-turn; heads, controls and
  toast stay above it), and the 1.1.87 drawer-divider polish
  (card rows separated by an inset hairline divider instead of a
  border-top that curved with the row radius and read as a nested
  card, e.g. Import "From this phone"; import rows lose their
  per-row radius), and the 1.1.88 two-boolean gesture model
  (bookMode and fullscreenMode toggle independently: a two-finger
  tap flips book only, a three-finger tap flips fullscreen only,
  fired once on the last lift for the max fingers seen against a
  snapshot; four states — listening, listening fullscreen with
  chrome hidden, tracker running and a minimal fading pill,
  reading column, fullscreen book; the book button toggles book
  keeping fullscreen, the reading pill turns fullscreen on), and the
  1.1.89 listening-fullscreen crash fix (no native requestFullscreen
  from listening fullscreen — pure CSS chrome-hiding over the
  protected strip — no entry scroll-snap or page-padding reflow,
  guarded entry with fallback)
  are published for Android
  (interface zips built from the 1.1.64 APK interface); all but the
  segbar rule and the Bluetooth button — which exist only in the
  Android interface copy — are also in this repo's web reader
  (`shelf.js`/`sw.js` at 1.1.89). None has
  been applied to the desktop interface copy, and none of these releases
  carries a desktop zip, so Windows sees no interface change in them.
- Android Auto does not list Spine: the APK has a media session but no car
  meta-data or media browser service. A ready-to-apply native patch
  package (MediaBrowserServiceCompat on PlaybackService, automotive app
  description, manifest changes) is prepared locally; it needs the current
  source and signing key on the owner's machine to build.
- The private source repo on GitHub is stale (HEAD `114306a`, 2026-11-06,
  Android 1.1.42/code 63) compared with published builds; the current source
  is on the owner's machine. Do not build releases from the GitHub copy of
  the private repo until it is brought up to date.
