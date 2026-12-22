const $ = id => document.getElementById(id);

/* ---- preferences that outlive the origin (Android only) -----------------
 *
 * `localStorage` is partitioned by origin, and on the phone the origin is
 * `http://127.0.0.1:<port>` with the port coming from `ServerSocket(0, ...)`
 * — a fresh one on every launch. So the page opened each time to an empty
 * store and the phone forgot the sync code it had joined, what it calls
 * itself, its theme, and which series were folded shut. Reported as having
 * to type the code in on the phone every time.
 *
 * The fix is not to stop using localStorage — every call site in this file,
 * and in the two copies that share it, would have to change and the desktop
 * and the web reader have no such problem, their origins being stable. It is
 * to hydrate localStorage from a native store at startup and mirror writes
 * back into it. Where the bridge is absent (desktop, web reader, an APK
 * older than this) nothing happens at all and localStorage behaves exactly
 * as it always has.
 *
 * Runs before anything reads a preference, which is why it is at the top of
 * the file rather than beside the sync code that needed it. */
(() => {
  const n = window.SpineNative;
  if (!n || !n.prefAll || !n.prefSet) return;
  try {
    const saved = JSON.parse(n.prefAll() || "{}");
    for (const k of Object.keys(saved)) {
      // The native store is the survivor, so it wins: anything in this
      // origin's localStorage is from a port we will never see again.
      localStorage.setItem(k, saved[k]);
    }
  } catch (e) { /* a corrupt store is not worth failing the launch over */ }

  const set = Storage.prototype.setItem, del = Storage.prototype.removeItem,
        clr = Storage.prototype.clear;
  /* Guarded on `this === localStorage`: sessionStorage shares this prototype
     and is deliberately per-session. */
  Storage.prototype.setItem = function (k, v) {
    set.call(this, k, v);
    if (this === localStorage) { try { n.prefSet(String(k), String(v)); } catch (e) {} }
  };
  Storage.prototype.removeItem = function (k) {
    del.call(this, k);
    if (this === localStorage) { try { n.prefDel(String(k)); } catch (e) {} }
  };
  Storage.prototype.clear = function () {
    const keys = this === localStorage ? Object.keys(localStorage) : [];
    clr.call(this);
    for (const k of keys) { try { n.prefDel(k); } catch (e) {} }
  };
})();
const audio = $("audio");
const bookAudio = typeof audiobookPlayer === "function" ? audiobookPlayer(audio) : null;

const PAGE_SECONDS = 12 * 60;   // long chapters get split so the DOM stays light
const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const SENTENCE_END = /[.!?]+["'”’)]?$/;

let book = null;
let pages = [];
let curPage = -1;
let segs = [];                  // book.segments, split at any mid-segment chapter mark
let lyric = [];                 // segs re-cut into sentences, for the compact view
let pw = { s: [], e: [], el: [] };     // words on the page now
let nowIdx = -1;
let liveSeg = null;
let lastWordTop = -1;
let follow = true;              // is the view tied to the playhead?
let browseT = 0;                // the time the bar and the reader are on
let autoScrollUntil = 0;
let speedIdx = 2;
let saveTimer = null;
let compact = false;
let pmMode = "normal";   // page mode: "normal" | "reading" | "book" (module at end of file)
let lyricIdx = -1;
let notePopMode = null;         // {kind:"new", s, e} | {kind:"edit", idx}
let editingClock = false;       // the clock is a jump-to field while typing

/* ------------------------------------------------------------ helpers */

const clock = sec => {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};
const short = sec => {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}` : `0:${String(m).padStart(2, "0")}`;
};


/* ---- the icon set ------------------------------------------------------
 *
 * One grid (24×24), one weight (1.6), round joins and round caps throughout,
 * and a radius on every box shape rather than a mitred corner.
 *
 * Five of these did not exist as icons at all: the transport's |◀ ◀30 ▶ 30▶
 * ▶| were Unicode geometric *characters*, rendered from whatever system font
 * claimed them — which is exactly why they never matched anything else in the
 * app, and why restyling could not have fixed it.
 *
 * They are constants because they are used in more than one place: the
 * transport, the swipe-up tray, the drawers, and the phone's reading view.
 */
const EYE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M2.8 12C6.2 6.6 17.8 6.6 21.2 12 17.8 17.4 6.2 17.4 2.8 12Z"/><circle cx="12" cy="12" r="3.4"/></svg>';
const EYE_OFF_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M2.8 12C6.2 6.6 17.8 6.6 21.2 12 17.8 17.4 6.2 17.4 2.8 12Z"/><circle cx="12" cy="12" r="3.4"/><path d="M4.6 19.4 19.4 4.6"/></svg>';
const PLUS_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M12 5.5V18.5M5.5 12H18.5"/></svg>';
const MINUS_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M6 12H18"/></svg>';
const BOOKMARK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M8.4 3.8h7.2a3 3 0 0 1 3 3v12.8a.7.7 0 0 1-1.13.55L12 15.6l-5.47 4.55A.7.7 0 0 1 5.4 19.6V6.8a3 3 0 0 1 3-3Z"/></svg>';
const NOTE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><rect x="4.4" y="3.6" width="15.2" height="16.8" rx="3.4"/><path d="M8.6 9.2h6.8M8.6 12.8h6.8M8.6 16.4h4.2"/></svg>';
const POPOUT_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M14 4.5H19.5V10"/><path d="M19.4 4.6 13.2 10.8"/><path d="M19.5 14.5V17a2.5 2.5 0 0 1-2.5 2.5H7a2.5 2.5 0 0 1-2.5-2.5V7a2.5 2.5 0 0 1 2.5-2.5H9.5"/></svg>';
const POPIN_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M10 20H4.5V14.5"/><path d="M4.6 19.4 10.8 13.2"/><path d="M4.5 9.5V7a2.5 2.5 0 0 1 2.5-2.5H17a2.5 2.5 0 0 1 2.5 2.5V17a2.5 2.5 0 0 1-2.5 2.5H14.5"/></svg>';
const PREV_CH_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M18.4 5.6a.7.7 0 0 0-1.12-.56l-8.5 6.4a.7.7 0 0 0 0 1.12l8.5 6.4a.7.7 0 0 0 1.12-.56Z"/><path d="M5.9 5.4v13.2"/></svg>';
const NEXT_CH_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M5.6 5.6a.7.7 0 0 1 1.12-.56l8.5 6.4a.7.7 0 0 1 0 1.12l-8.5 6.4A.7.7 0 0 1 5.6 18.4Z"/><path d="M18.1 5.4v13.2"/></svg>';
const PLAY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M7.6 5.3a.7.7 0 0 1 1.06-.6l10 6.7a.7.7 0 0 1 0 1.2l-10 6.7a.7.7 0 0 1-1.06-.6Z"/></svg>';
const PAUSE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M9 5.4a1.5 1.5 0 0 1 1.5 1.5v10.2a1.5 1.5 0 0 1-3 0V6.9A1.5 1.5 0 0 1 9 5.4Z"/><path d="M15 5.4a1.5 1.5 0 0 1 1.5 1.5v10.2a1.5 1.5 0 0 1-3 0V6.9A1.5 1.5 0 0 1 15 5.4Z"/></svg>';
const BACK30_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M11.4 5.2A6.9 6.9 0 1 1 5.1 12"/><path d="M11.6 2.4 8.4 5.3l3.2 2.9"/></svg>';
const FWD30_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M12.6 5.2A6.9 6.9 0 1 0 18.9 12"/><path d="M12.4 2.4l3.2 2.9-3.2 2.9"/></svg>';
const SUN_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><circle cx="12" cy="12" r="4.3"/><path d="M12 3.1v1.9M12 19v1.9M3.1 12h1.9M19 12h1.9M5.7 5.7l1.35 1.35M16.95 16.95 18.3 18.3M18.3 5.7 16.95 7.05M7.05 16.95 5.7 18.3"/></svg>';
const MOON_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M20.77 13.76A8.3 8.3 0 0 1 10.29 3.28a8.3 8.3 0 1 0 10.49 10.49Z"/></svg>';
const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6"/></svg>';


/* ---- the transport's own icons -----------------------------------------
 * Filled here rather than written into the markup, so each is drawn once and
 * the three copies cannot drift. Play and pause swap in place, which is why
 * syncPlayButton() sets innerHTML rather than textContent now — a glyph could
 * be assigned as text, an icon cannot. */
const TP_ICONS = { prevCh: PREV_CH_ICON, back30: BACK30_ICON,
                   fwd30: FWD30_ICON, nextCh: NEXT_CH_ICON,
                   /* The bookmark joined them once it was rounder and filled:
                      it had a constant and an inline copy in the markup, and
                      the inline copy was the one being drawn. */
                   btnBookmark: BOOKMARK_ICON };
for (const [id, svg] of Object.entries(TP_ICONS)) { const b = $(id); if (b) b.innerHTML = svg; }
// and the theme switch's two glyphs, so the drawings live in one place only
{ const sun = document.querySelector(".ico-sun"), moon = document.querySelector(".ico-moon");
  if (sun) sun.innerHTML = SUN_ICON;
  if (moon) moon.innerHTML = MOON_ICON; }

const esc = s => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

/* A tick you can feel. "tick" for one chapter crossed, "arm" when a
   press-and-hold engages, anything else for a plain press.

   The work happens natively — SpineNative.haptic() goes through the View,
   so it respects the phone's own touch-feedback setting and needs no
   VIBRATE permission (see MainActivity). navigator.vibrate() is not the
   fallback: it does nothing without that permission, and where it does
   work it is a raw motor buzz rather than a tick. A build of the app
   without the bridge method simply gets no haptics, which is fine. */
function haptic(kind) {
  const n = window.SpineNative;
  if (!n || !n.haptic) return;
  try { n.haptic(kind); } catch (e) { /* older companion build */ }
}

const VOL_BODY = '<path d="M4 9h4l5-4v14l-5-4H4z"/>';
const VOL_ON_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none"
  stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">
  ${VOL_BODY}<path d="M15.4 9.6a3.4 3.4 0 0 1 0 4.8"/>
  <path d="M18 7.1a6.9 6.9 0 0 1 0 9.8"/></svg>`;
const VOL_LOW_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none"
  stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">
  ${VOL_BODY}<path d="M15.4 9.6a3.4 3.4 0 0 1 0 4.8"/></svg>`;
const VOL_OFF_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none"
  stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">
  ${VOL_BODY}<path d="M15.6 9.9l4.4 4.2M20 9.9l-4.4 4.2"/></svg>`;
const VOL_KEY = "spine.volume";

function volIcon(v) {
  return v <= 0.001 ? VOL_OFF_ICON : v < 0.5 ? VOL_LOW_ICON : VOL_ON_ICON;
}

function paintVol() {
  const b = $("btnVol");
  if (!b) return;
  b.innerHTML = volIcon(audio.volume);
  b.title = `Volume ${Math.round(audio.volume * 100)}%`;
  b.classList.toggle("off", audio.volume <= 0.001);
}

function applyVolume(v, save) {
  audio.volume = Math.min(1, Math.max(0, v));
  const r = $("volRange");
  if (r) r.value = String(Math.round(audio.volume * 100));
  if (document.activeElement !== $("volNumber")) $("volNumber").value = r.value;
  r.style.setProperty("--level", r.value + "%");
  paintVol();
  if (save) { try { localStorage.setItem(VOL_KEY, String(audio.volume)); } catch (e) {} }
}

(() => {
  const wrap = $("volWrap"), btn = $("btnVol"), pop = $("volPop"), range = $("volRange");
  if (!wrap || !btn || !pop || !range) return;      // the phone has hardware keys
  let saved = 1;
  try { const s = parseFloat(localStorage.getItem(VOL_KEY)); if (s >= 0 && s <= 1) saved = s; }
  catch (e) { /* first run */ }
  applyVolume(saved, false);

  const number = $("volNumber");
  const normalize = () => { number.value = String(Math.round(audio.volume * 100)); };
  const close = () => {
    normalize();
    pop.hidden = true;
    wrap.classList.remove("open");
    btn.setAttribute("aria-expanded", "false");
  };
  btn.onclick = e => {
    e.stopPropagation();
    if (!pop.hidden) { close(); return; }
    pop.hidden = false;
    wrap.classList.add("open");
    btn.setAttribute("aria-expanded", "true");
    range.focus();
  };
  range.oninput = () => applyVolume(+range.value / 100, true);
  number.onfocus = () => number.select();
  number.oninput = () => {
    if (Number.isFinite(number.valueAsNumber))
      applyVolume(Math.round(number.valueAsNumber) / 100, true);
  };
  number.onblur = normalize;
  number.onkeydown = e => {
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      close();
      btn.focus();
    }
  };
  /* Anywhere else closes it, and the slider's own clicks must not count as
     anywhere else — the same pairing the sync panel uses. */
  document.addEventListener("click", e => {
    if (!pop.hidden && !wrap.contains(e.target)) close();
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
})();

function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 2600);
}

/* There is no server here. shelf.js answers the same calls out of the
   book you opened and IndexedDB, which is what lets this be the phone's
   reader rather than a second one written from scratch. */
async function api(url, body) {
  return SpineLocal.api(url, body);
}

/* ------------------------------------------------------------ opening */

/* Opening a book is picking a file — or typing the code someone read out.
   This is one of the three places the web reader is deliberately allowed to
   differ from the phone copy (see the web reader notes in CLAUDE.md); the
   rest of this file has to stay the same in both. */
$("btnImport").onclick = () => {
  if (!openDrawer("Add a book")) return;
  /* The code goes first because it is the thing you came here to do — you
     have been read a code and you want to type it. Opening a file is the
     fallback, and the explanation belongs under both rather than wedged
     between them. */
  /* No label above the field. It sat between the top of the drawer and the
     one thing you came here to use, and said only what the placeholder
     already shows — so it cost the code box its place at the top for
     nothing. */
  $("drawerBody").innerHTML = `
    <div class="group">
      <p class="group-label">From a code</p>
      <div class="card import-card">
        <div class="code-entry">
          <input id="codeIn" class="code-in" spellcheck="false" autocomplete="off"
                 autocapitalize="off" placeholder="0jhyvy-A7K2-M9QX-P4LT-N3RB"
                 aria-label="Book transfer code">
          <button class="btn" id="codeGo">Get it</button>
        </div>
      </div>
      <div id="recvBox"></div>
    </div>
    <div class="group">
      <p class="group-label">From this device</p>
      <div class="card">
        <button class="row import-row" id="importAudioFolder">
          <div class="row-main"><span class="row-title">Open an audiobook folder</span></div>
          <span class="chev" aria-hidden="true">›</span>
        </button>
        <button class="row import-row" id="addFromFile">
          <div class="row-main"><span class="row-title">Open a file</span>
            <span class="row-sub import-sub">M4B, MP3, M4A, MP4, or .spinebook —
              select multiple tracks to make one audiobook</span></div>
          <span class="chev" aria-hidden="true">›</span>
        </button>
      </div>
    </div>`;

  $("addFromFile").onclick = () => $("filePick").click();
  $("importAudioFolder").hidden = !("webkitdirectory" in $("folderPick"));
  $("importAudioFolder").onclick = () => $("folderPick").click();

  const go = async () => {
    const code = $("codeIn").value.trim();
    if (!code) return;
    const box = $("recvBox");
    $("codeGo").disabled = true;
    box.innerHTML = `
      <p class="export-stage" id="recvStage">Fetching</p>
      <div class="working-bar"><div id="recvFill"></div></div>
      <p class="export-pct" id="recvPct">0%</p>`;
    try {
      const b = await SpineLocal.receiveByCode(code, f => {
        const pct = Math.round(Math.min(1, Math.max(0, f)) * 100);
        if ($("recvFill")) { $("recvFill").style.width = pct + "%"; $("recvPct").textContent = pct + "%"; }
      });
      closeDrawer();
      // A book that came from a code has no file behind it, so shelf.js
      // keeps a copy without being asked. Say so when it could not — the
      // book plays now and will be gone after a reload, and that is worth
      // knowing while the code still works.
      toast(b.keepFailed
        ? `Added ${b.title || "the book"} — but it could not be kept on this `
          + `device (${b.keepFailed}), so get it again before you close the tab.`
        : b.savedAs
          ? `Added ${b.title || "the book"}, and saved ${b.savedAs} to your downloads.`
          : `Added ${b.title || "the book"}`);
      await loadBook(b.id, "last");
    } catch (e) {
      if ($("recvBox")) $("recvBox").innerHTML = "";
      toast(e.message || "Could not fetch that book.");
    } finally {
      if ($("codeGo")) $("codeGo").disabled = false;
    }
  };
  $("codeGo").onclick = go;
  $("codeIn").onkeydown = e => { if (e.key === "Enter") go(); };
};

async function loadBook(id, startAt = "last") {
  const b = await api(`/api/book/${id}`);
  if (b.error) return toast(b.error);
  if (pmMode !== "normal") pmExitToNormal(true);   // a new book opens in the normal reader
  book = b;
  $("placePins").replaceChildren();
  $("placePicker").hidden = true;
  placesError = "";
  void refreshBookPlaces();
  updateBookCover();
  syncBookCovers();
  book.chapters = book.chapters || [];
  book.notes = book.notes || [];
  hiddenChapters = new Set();
  hiddenNotes = new Set();
  closeDrawer();

  $("title").textContent = b.title;
  $("blank").hidden = true;
  $("transport").hidden = false;
  positionJump();
  /* A long title takes room from the tools row, so the segments have to be
     re-asked whether they still fit — the desktop copy learned this the hard
     way: it re-fitted the buttons here and not the pill, so opening a book
     left the labels squeezed until something resized the window. */
  fitSegbar();
  /* Only ever a real source. Assigning "" makes the browser resolve it
     against the page URL, fetch the HTML, fail to decode it and fire
     onerror — which reports "this file will not play". So a book waiting for
     its audio accused itself of being corrupt, and the honest message
     underneath it never got a word in. */
  /* Swapping src silently sets paused = true and fires no pause event, so
     nothing else here would notice the last book stopping. */
  wantPlaying = false;
  syncPlayButton();
  bookAudio?.clear();
  const src = SpineLocal.audioUrl(id);
  if (b.tracks?.length > 1 && SpineLocal.hasAudio(id)) {
    bookAudio.load(b.tracks, i => SpineLocal.trackUrl(id, i));
  } else if (src) {
    audio.src = src;
  } else {
    audio.removeAttribute("src");
    audio.load();               // drop whatever the last book left behind
  }
  audio.playbackRate = SPEEDS[speedIdx];
  buildPages();
  updateSubtitle();

  /* A number opens the book there — that is what a place row hands over.
     "start" and "bookmark" are the Library picker's two words, and anything
     else means the saved position. */
  const t = typeof startAt === "number" ? Math.max(0, startAt)
    : startAt === "start" ? 0
    : startAt === "bookmark" && b.bookmark != null ? b.bookmark
    : (b.position || 0);
  drawTicks(t);
  renderBook(t);
  if (compact) renderLyric(t, true);
  seekWhenReady(t);
  browseT = t;
  lastMarkPct = -1;   // a new book means a new duration behind the same %
  updateTimeline(t);
  noteTheirPlace(syncInfo.others);
  /* Light the word the book is sitting on, straight away.

     Nothing did. The highlight is only ever set by the playback loop or by a
     deliberate jump, so an opened book showed a correct playhead over unlit
     text until you pressed play. Quietly, because renderBook() has already
     scrolled to this moment and setNow aims a little higher up the page —
     doing both is a visible jolt on load. */
  // Math.max: at the very start nothing has been spoken yet and wordAt()
  // rightly answers "no word" — but the word you are *on* is the first one.
  setNow(Math.max(0, wordAt(t)), true);
  playUi();
  updateBookmarkUi();
  placeCarets();
  positionScrollRail();
  setSleep(0);          // a timer set for the last book shouldn't stop this one
  mediaChapter = -1;    // force the lock screen onto the new book
  pushMediaState();

  /* The words survive in the browser's storage; hundreds of megabytes of
     audio do not, and no browser promises to keep them. So a book can be
     here and silent, and the fix is to hand its file back rather than to
     start again. */
  if (b.missing) {
    toast("This book needs its audio — choose the file to carry on.");
    setTimeout(() => SpineNeedsAudio(b.id), 900);
  }
}

/* Where the book should open, applied once the audio can accept it.

   Assigning currentTime before the element has its metadata is silently
   discarded — there is no duration yet to seek within — so a book resumed
   from a saved position sat at 0:00:00 while the text was correctly lit at
   the real place. Remember the intended moment and apply it the instant the
   metadata lands. */
let pendingStart = null, pendingPlay = false;

function seekWhenReady(t, resume = false) {
  pendingStart = t;
  /* Assigned, never OR-ed: opening another book must clear a resume the
     last one left behind. */
  pendingPlay = resume;
  if (audio.readyState >= 1) applyPendingStart();   // already loaded: now
}

function applyPendingStart() {
  if (pendingStart === null || !book) return;
  const t = pendingStart;
  pendingStart = null;
  audio.currentTime = t;
  browseT = t;
  // the bar is only driven by the playback loop, which is not running
  // while the book sits paused at the place it reopened to
  updateTimeline(t);
  setBar(t);
  playUi();
  /* A reload that interrupted playback carries on by itself — see
     audio.onerror. Done here rather than beside the src assignment so the
     sound starts at the restored position, not at 0. */
  reloading = false;
  if (pendingPlay) { pendingPlay = false; startPlaying(); }
}
audio.addEventListener("loadedmetadata", applyPendingStart);

function updateSubtitle() {
  const n = book.chapters.length;
  $("subtitle").textContent =
    `${clock(book.duration)} · ${n} chapter${n === 1 ? "" : "s"}` +
    (book.language ? ` · ${book.language}` : "");
}

/* ------------------------------------------------------------ paging */

function splitSegmentsAtChapters(segments, chapters) {
  let out = segments;
  for (const c of chapters) {
    const t = c.t;
    const i = out.findIndex(s => s.s < t && t < s.e);
    if (i < 0) continue;
    const seg = out[i];
    const words = seg.w && seg.w.length ? seg.w : [{ s: seg.s, e: seg.e, w: seg.t }];
    const splitAt = words.findIndex(w => w.s >= t);
    if (splitAt <= 0) continue;      // the mark already lands at the segment start
    const mk = ws => ({
      s: ws[0].s, e: ws[ws.length - 1].e,
      t: ws.map(w => w.w).join("").trim(),
      w: ws,
    });
    out = [...out.slice(0, i), mk(words.slice(0, splitAt)), mk(words.slice(splitAt)),
           ...out.slice(i + 1)];
  }
  return out;
}

/* Whisper's segments are pause-shaped, not sentence-shaped — some run to a
   whole paragraph. The compact view wants one real sentence at a time, so
   re-cut on end punctuation using the word timings. (Same idea as
   _sentences() in app.py, which does this for chapter detection.) */
/* Same detection renderBook uses to gild a chapter's spoken opening in the
   reader — run once here, directly on the seg.w word objects, so the
   pop-out can gild them too. buildLyricLines() below buffers those same
   objects by reference rather than copying them, so a flag set here is
   still there once a sentence is split into .lw spans. renderBook keeps its
   own copy of this because it spreads into a fresh flat array every render
   and reading a mutated seg.w back out would be no simpler than just
   recomputing it — this is only for the view that has no other route to it. */
function markHeadWords() {
  const opensAt = new Map();
  for (const c of book.chapters) {
    const i = segs.findIndex(s => s.e > c.t);
    if (i >= 0 && !opensAt.has(i)) opensAt.set(i, c);
  }
  const flat = [];
  const segStart = [];
  for (let si = 0; si < segs.length; si++) {
    const words = segs[si].w && segs[si].w.length ? segs[si].w : [];
    segStart.push(flat.length);
    for (const w of words) flat.push(w);
  }
  for (const si of opensAt.keys()) {
    const at = segStart[si];
    const len = headingLength(flat, at);
    for (let k = 0; k < len; k++) {
      flat[at + k].head = true;
      flat[at + k].headEnd = k === len - 1;
    }
  }
}

function buildLyricLines() {
  lyric = [];
  lyricEls = null;          // sentences changed; the laid-out DOM is stale
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    lyric.push({
      s: buf[0].s, e: buf[buf.length - 1].e,
      t: buf.map(w => w.w).join("").trim(),
      w: buf.slice(),           // kept so the reading view can light each word
    });
    buf = [];
  };
  for (const seg of segs) {
    const words = seg.w && seg.w.length ? seg.w : [{ s: seg.s, e: seg.e, w: seg.t }];
    for (const w of words) {
      buf.push(w);
      if (SENTENCE_END.test(w.w.trim())) flush();
    }
  }
  flush();
}

function buildPages() {
  segs = splitSegmentsAtChapters(book.segments, book.chapters);
  if (!segs.length) {
    pages = [];
    buildLyricLines();
    return;
  }
  markHeadWords();
  let bounds = book.chapters.map(c => c.t);
  if (!bounds.length || bounds[0] > 0.5) bounds.unshift(0);

  const starts = bounds.map(t => {
    const i = segs.findIndex(s => s.e > t);
    return i < 0 ? segs.length - 1 : i;
  });

  pages = [];
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k];
    const to = k + 1 < starts.length ? starts[k + 1] - 1 : segs.length - 1;
    if (to < from) continue;
    let a = from;
    while (a <= to) {
      let b = a;
      while (b < to && segs[b + 1].e - segs[a].s < PAGE_SECONDS) b++;
      pages.push({
        from: a, to: b, chapter: k, opens: a === from,
        s: segs[a].s, e: segs[b].e
      });
      a = b + 1;
    }
  }
  buildLyricLines();
}

const pageAt = t => {
  for (let i = 0; i < pages.length; i++) if (t < pages[i].e) return i;
  return Math.max(0, pages.length - 1);
};

const posAt = (list, t) => {
  let lo = 0, hi = list.length - 1, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].s <= t) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
};

/* The words the narrator actually said to announce a chapter — "Chapter
   Eleven", "Prologue" — get set in gold at the head of their page. Same
   vocabulary the detector in app.py works from, so what's gilded is exactly
   what was matched on. A hand-placed mark lands mid-sentence with no such
   words, matches nothing, and is left alone. */
const HEAD_KEYWORD = /^(chapter|part|book|section|episode)$/i;
const HEAD_STANDALONE =
  /^(prologue|epilogue|introduction|foreword|afterword|preface|interlude|conclusion|dedication|acknowledgments?|credits|bloopers|outro|extras)$/i;
const NUM_WORDS = new Set(("one two three four five six seven eight nine ten eleven twelve " +
  "thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty " +
  "sixty seventy eighty ninety first second third fourth fifth sixth seventh eighth ninth " +
  "tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth " +
  "nineteenth twentieth thirtieth fortieth fiftieth").split(" "));

const bare = s => (s || "").replace(/[^\w'’-]/g, "");
const isNumberWord = w =>
  !!w && (/^\d{1,3}$/.test(w) || /^[ivxlc]{1,7}$/i.test(w) || NUM_WORDS.has(w.toLowerCase()));

function headingLength(flat, i) {
  const first = bare(flat[i] && flat[i].w);
  if (!first) return 0;
  if (HEAD_STANDALONE.test(first)) return 1;
  if (!HEAD_KEYWORD.test(first)) return 0;
  let n = 1;
  for (let k = 0; k < 2; k++) {          // "Chapter twenty one"
    if (!isNumberWord(bare(flat[i + n] && flat[i + n].w))) break;
    n++;
  }
  return n;
}

/* Renders the entire book in one pass so the reader scrolls freely end to
   end. Timings are logged because "is 79k word elements too many?" is a
   measurable question, not a matter of opinion. */
function renderBook(jumpTo) {
  const t0 = performance.now();

  // which segment does each chapter open on
  const opensAt = new Map();
  for (const c of book.chapters) {
    const i = segs.findIndex(s => s.e > c.t);
    if (i >= 0 && !opensAt.has(i)) opensAt.set(i, c);
  }

  // one flat pass over every word: note runs need to see their neighbours
  const flat = [];
  const segStart = [];
  for (let si = 0; si < segs.length; si++) {
    const seg = segs[si];
    const words = seg.w && seg.w.length ? seg.w : [{ s: seg.s, e: seg.e, w: seg.t }];
    segStart.push(flat.length);
    for (const w of words) {
      /* A note with no extent — made at a moment rather than over a phrase —
         marks a point and highlights nothing. Without the n.e > n.s test it
         still overlapped whatever word was being spoken, so the word lit up
         *and* placeCarets() drew a bar against it: a line on a highlight,
         which is neither of the two things a note is meant to look like. */
      flat.push({ ...w, noteK: book.notes.findIndex(n => n.e > n.s && w.s < n.e && w.e > n.s) });
    }
  }
  flat.forEach((w, idx) => {
    if (w.noteK < 0) return;
    w.noteStart = !(idx > 0 && flat[idx - 1].noteK === w.noteK);
    w.noteEnd = !(idx < flat.length - 1 && flat[idx + 1].noteK === w.noteK);
  });
  // gild the spoken announcement at the head of each chapter
  for (const si of opensAt.keys()) {
    const at = segStart[si];
    const len = headingLength(flat, at);
    for (let k = 0; k < len; k++) {
      flat[at + k].head = true;
      flat[at + k].headEnd = k === len - 1;
    }
  }

  const out = [];
  let fi = 0;
  for (let si = 0; si < segs.length; si++) {
    const chapter = opensAt.get(si);
    if (chapter) out.push(`<p class="chapter-rule" id="ch-${si}">${esc(chapter.name)}</p>`);
    const seg = segs[si];
    const wordCount = (seg.w && seg.w.length) ? seg.w.length : 1;
    const spans = [];
    for (let n = 0; n < wordCount; n++) {
      const w = flat[fi++];
      let cls = "w";
      let na = "";
      let text = w.w;
      if (w.noteK >= 0) {
        cls += " noted" + (w.noteStart ? " noted-start" : "") + (w.noteEnd ? " noted-end" : "");
        na = ` data-note="${w.noteK}"`;
      }
      if (w.head) {
        cls += " head" + (w.headEnd ? " head-end" : "");
        if (w.headEnd) text = text.replace(/[.,;:]+\s*$/, "");
      }
      spans.push(`<span class="${cls}" data-s="${w.s}" data-e="${w.e}"${na}>${esc(text)}</span>`);
    }
    out.push(`<p class="seg" data-i="${si}">${spans.join("")}</p>`);
  }

  const built = performance.now();
  const page = $("page");
  if (book.directAudio && !segs.length) {
    const chapters = book.chapters.map(({name, t}) =>
      "<button type='button' class='audio-chapter' data-audio-time='" + Number(t) + "'><span>" +
      esc(name) + "</span><span class='audio-chapter-time'>" + clock(t) + "</span></button>");
    out.push("<div class='audio-chapters'>" + chapters.join("") + "</div>");
  }
  page.innerHTML = out.join("");
  for (const entry of page.querySelectorAll("[data-audio-time]")) {
    entry.onclick = () => playFrom(Number(entry.dataset.audioTime));
  }
  const painted = performance.now();

  pw = { s: [], e: [], el: [] };
  page.querySelectorAll(".w").forEach(el => {
    pw.s.push(parseFloat(el.dataset.s));
    pw.e.push(parseFloat(el.dataset.e));
    pw.el.push(el);
  });
  nowIdx = -1; liveSeg = null; lastWordTop = -1;
  readUpTo = -1; readMax = -1; readTarget = -1;   // a new DOM has no .read at all
  if (readTimer !== null) { cancelAnimationFrame(readTimer); readTimer = null; }

  const done = performance.now();
  console.log(`[spine] ${pw.el.length} words | build ${Math.round(built - t0)}ms `
    + `| innerHTML ${Math.round(painted - built)}ms | index ${Math.round(done - painted)}ms `
    + `| total ${Math.round(done - t0)}ms`);

  // the page has just been rebuilt, so any carets went with it
  placeCarets();

  if (jumpTo !== undefined) scrollToTime(jumpTo, "instant");
}

/* Where a word should sit in the reader, as a fraction of its height.
 *
 * **One number, because two of them fight.** scrollToTime() aimed at 0.32 and
 * setNow() wanted 0.40, so every deliberate jump — the snap pill, a word tap,
 * a chapter button, a typed timecode, a bookmark — landed 8% of the viewport
 * away from where the highlight loop wants the word. setNow() then scrolled
 * the difference on the very next frame, smoothly, and because that scroll
 * moves the page the frame after failed the 4px lastWordTop guard and issued
 * another one. The page crept toward a target that kept moving.
 *
 * It is worse in reading mode for the reason everything is: the reader is
 * 915px there against 588px with the bar and transport showing, so the
 * disagreement is 73px instead of 47px.
 *
 * timeAtViewTop() has to use it too — it answers "what time is the reader
 * looking at" by hit-testing the point a jump aims for, so if that point is
 * not the point jumps aim for, scrolling and then reading the position back
 * reports a different time than the one that put you there. */
const READ_ANCHOR = 0.40;

/* A deliberate jump owns the reader until it lands. setNow still lights each
   word, but must not restart that smooth scroll on every spoken word. The
   taller three-finger reading view made that competing animation more visible.
   scrollend releases ownership early; the deadline also works on older WebViews
   and for a no-op jump, where no scrollend event is emitted. */
let readerJumpUntil = 0;
let readerJumpId = 0;
$("reader").addEventListener("scrollend", () => {
  if (!readerJumpUntil) return;
  readerJumpUntil = 0;
  lastWordTop = -1;
});

/* Put the moment at `t` near the top of the reader without re-rendering. */
function scrollToTime(t, behavior) {
  const jumpId = ++readerJumpId;
  const i = wordAt(t);
  const el = pw.el[Math.max(0, i)];
  if (!el) return;
  const reader = $("reader");
  const top = reader.scrollTop + el.getBoundingClientRect().top
              - reader.getBoundingClientRect().top - reader.clientHeight * READ_ANCHOR;
  const far = Math.abs(top - reader.scrollTop) > reader.clientHeight * 1.2;
  autoScrollUntil = performance.now() + 900;
  readerJumpUntil = autoScrollUntil;
  /* **Do not downgrade a far jump to "instant" here.** Tried in 1.1.31 to
     mirror web/app.js, and it made the reading-mode snap worse on a real
     phone — see the long note at the same spot in the Android copy. The
     threshold reasoning behind it was measured and right; the cost of an
     instant scroll on a 162k-span document was not, and is the part that
     decides it. */
  reader.scrollTo({ top, behavior: behavior || "instant" });

  /* And again on the next frame, because the first landing is an estimate.
     .seg carries content-visibility:auto, so the paragraphs between here
     and there may never have been laid out — the browser measures from
     guessed heights, lands nearby, lays out what it just revealed, and the
     target moves. Measured on the real book, paused, jumping seven hours
     in: the word ended up 4,700px below the viewport, and repeating the
     same call put it 440px from the top and kept it there. Playing hid it,
     because the loop re-centres every frame.

     Only if nobody else has scrolled since, so it can never yank a reader
     who took hold of the page in between. */
  if (far) {   /* settle passes are for far-jump estimates; a non-far
     instant snap is already measured against laid-out paragraphs, and
     two more rect reads only re-pay forced layout on return */
    /* Twice more, at a frame and at a quarter of a second.
       One frame is not enough: the layout keeps settling as paragraphs come
       into view, and Chromium's own scroll anchoring moves scrollTop while
       it does — which also rules out "has the position changed?" as a test
       for whether the reader took hold of the page. What answers that
       honestly is lastUserInput, the same signal that decides whether a
       scroll event was a person (see the follow logic below). */
    const startedAt = performance.now();
    const settle = () => {
      if (jumpId !== readerJumpId || lastUserInput > startedAt) return;          // they took over
      const e2 = pw.el[Math.max(0, wordAt(t))];
      if (!e2) return;
      const again = reader.scrollTop + e2.getBoundingClientRect().top
                    - reader.getBoundingClientRect().top - reader.clientHeight * READ_ANCHOR;
      if (Math.abs(again - reader.scrollTop) < 4) return;
      autoScrollUntil = performance.now() + 900;
      reader.scrollTo({ top: again, behavior: "instant" });
    };
    requestAnimationFrame(settle);
    setTimeout(settle, 250);
  }
}

/* ------------------------------------------------------------ the loop */

function wordAt(t) {
  let lo = 0, hi = pw.s.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pw.s[mid] <= t) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
}

/* Words behind the playhead are dimmed with .read. Keeping that true means
   touching every word between where the highlight was and where it now is —
   one class write per word while you listen, and twenty-two thousand of them
   when you press "next chapter". Measured at 18ms on a desktop for a
   five-chapter jump, and a phone is several times slower: that is the pause
   you feel on the button.

   Nobody can see more than a screenful, so the words around the new position
   are corrected at once and the rest converge over the following frames.

   Two pointers, because one is not enough and both earlier attempts proved
   it. A cancellable queue silently abandoned whatever it had not reached, so
   two quick taps of "previous chapter" left 3851 words wrongly dark. A
   single pointer plus an immediate visible window was worse in a subtler
   way: the window dirties words outside the pointer's range, so after five
   taps forward and five back, 2004 words stayed dim above a pointer that
   believed it had finished.

   So: readUpTo is the prefix that definitely has .read, readMax is the
   highest word that might. Convergence is both meeting readTarget, and it
   cannot lose ground whatever order the jumps arrive in. */
const READ_NOW = 500;          // corrected synchronously, around the playhead
const READ_PER_FRAME = 4000;   // the invisible remainder, per frame
let readUpTo = -1;             // 0..readUpTo definitely carry .read
let readMax = -1;              // nothing above this carries it
let readTarget = -1;
let readTimer = null;

const readSettled = () => readUpTo === readTarget && readMax === readTarget;

function markRead(target) {
  const clamped = Math.max(-1, Math.min(target, pw.el.length - 1));
  /* Already there and settled: the loops below would rewrite ~1,000 class
     attributes to say nothing new, invalidating style/layout on the way
     into the next rect read. That is the return-from-Instagram case, where
     focus loss paused the element and the lit word never moved. */
  if (clamped === readTarget && readSettled()) return;
  readTarget = clamped;

  // the screenful you are actually looking at, before the next paint
  for (let j = Math.max(0, readTarget - READ_NOW); j <= readTarget; j++)
    pw.el[j]?.classList.add("read");
  if (readTarget > readMax) readMax = readTarget;
  for (let j = readTarget + 1; j <= Math.min(readMax, readTarget + READ_NOW); j++)
    pw.el[j]?.classList.remove("read");
  /* Those removals are above readTarget, so pull the prefix down to meet it.
     Without this the pointer can later resume adding from *above* a stretch
     the window already cleared and skip it forever — a gap of up to
     READ_NOW words, which is exactly what twelve random jumps produced.
     Safe because readUpTo > readTarget means 0..readTarget were already
     dimmed, so shortening the prefix claims nothing untrue. */
  if (readUpTo > readTarget) readUpTo = readTarget;

  stepRead(READ_NOW);
  if (!readSettled() && readTimer === null)
    readTimer = requestAnimationFrame(pumpRead);
}

function pumpRead() {
  readTimer = null;
  stepRead(READ_PER_FRAME);
  if (!readSettled()) readTimer = requestAnimationFrame(pumpRead);
}

function stepRead(budget) {
  while (budget-- > 0) {
    if (readMax > readTarget) {
      pw.el[readMax--]?.classList.remove("read");
      if (readUpTo > readMax) readUpTo = readMax;
    } else if (readUpTo < readTarget) {
      pw.el[++readUpTo]?.classList.add("read");
      if (readUpTo > readMax) readMax = readUpTo;
    } else break;
  }
}

/* quiet: light the word but do not scroll to it — for when the page has
   already been placed and a second scroll would only shift it. */
function setNow(i, quiet) {
  /* Same word, quiet: it is already lit, its segment already live, and
     markRead would only re-assert the same classes. */
  if (quiet && i === nowIdx && pw.el[i]) return;
  if (nowIdx >= 0 && pw.el[nowIdx]) pw.el[nowIdx].classList.remove("now");

  markRead(i);

  nowIdx = i;
  const el = pw.el[i];
  if (!el) return;
  el.classList.add("now");

  const seg = el.parentElement;
  if (seg !== liveSeg) {
    liveSeg?.classList.remove("live");
    seg.classList.add("live");
    liveSeg = seg;
  }

  if (!follow || quiet || performance.now() < readerJumpUntil) return;
  const reader = $("reader");
  const r = el.getBoundingClientRect(), rr = reader.getBoundingClientRect();
  if (Math.abs(r.top - lastWordTop) < 4) return;   // same line, no scroll
  lastWordTop = r.top;
  const delta = r.top - (rr.top + rr.height * READ_ANCHOR);
  if (Math.abs(delta) > 8) {
    autoScrollUntil = performance.now() + 800;     // so we don't read our own
    // smooth is for line-to-line drift; catching up across screens that way
    // animates the entire distance and feels like it is crawling
    const far = Math.abs(delta) > reader.clientHeight * 1.2;
    reader.scrollBy({ top: delta, behavior: far ? "instant" : "smooth" });
  }
}

// the words of the sentence currently being read, so the playhead word can
// be lit without rebuilding the whole line list every frame
let lyricWordEls = [];
let lyricWordIdx = -1;

let lyricEls = null;

/* Sentences are laid out once and advancing only moves classes and the
   scroll offset. Re-rendering a window of lines on every sentence — what
   this replaced — cannot be made smooth: replacing innerHTML destroys the
   old elements and builds new ones already at their final size and opacity,
   so the CSS transitions have no previous value to animate from, and every
   line's text jumps up a position at once.

   Only a window is left *in layout* though. Measured on the real book
   (7,481 sentences) advancing sentence by sentence: every line laid out gave
   29.1 ms average and 64 frames over 20 ms; windowed gave 8.3 ms and zero,
   identical to idle. The cost is the element count, not which property
   animates — swapping the font-size transition for a composited
   transform:scale changed nothing, since a growing line still reflows a
   container with thousands of children. ±40 means re-windowing lands roughly
   every 20 sentences, minutes apart at reading pace. */
const LYRIC_WIN = 40;     // lines kept in layout either side of the current one
const LYRIC_DRIFT = 20;   // how close to the edge we get before re-windowing
let lyricWin = null;

function windowLyric(idx) {
  const lo = Math.max(0, idx - LYRIC_WIN);
  const hi = Math.min(lyric.length - 1, idx + LYRIC_WIN);
  if (lyricWin) {
    // Only touch the difference. Both passes test against the *other* range
    // rather than assuming the windows overlap: after a seek they can be
    // disjoint, and an earlier version's ranges then overlapped so the show
    // pass re-revealed what the hide pass had just hidden, growing the
    // window to 500+ lines instead of recentring it.
    for (let i = lyricWin.lo; i <= lyricWin.hi; i++)
      if (i < lo || i > hi) lyricEls[i].style.display = "none";
    for (let i = lo; i <= hi; i++)
      if (i < lyricWin.lo || i > lyricWin.hi) lyricEls[i].style.display = "";
  } else {
    for (let i = 0; i < lyricEls.length; i++)
      lyricEls[i].style.display = (i >= lo && i <= hi) ? "" : "none";
  }
  lyricWin = { lo, hi };
}

function buildLyricDom() {
  const box = $("lyricLines");
  box.innerHTML = lyric.map((l, i) =>
    `<p class="lyric-line" data-i="${i}" data-s="${l.s}">${esc(l.t)}</p>`).join("");
  lyricEls = [...box.children];
  lyricWin = null;
  lyricIdx = -1;
  lyricWordEls = [];
  lyricWordIdx = -1;
}

/* `force` re-runs the swap even when the sentence index has not changed.

   It exists because callers used to force a redraw by setting lyricIdx = -1
   first — and lyricIdx is also how this function finds the sentence it has to
   take "now" *off*. Zeroing it skipped that cleanup entirely, so the previous
   sentence kept the class, stayed scaled up, and kept its word spans. Two big
   sentences at once, every time you tapped one, whether playing or paused. */
function renderLyric(t, force) {
  if (!lyric.length) return;
  if (!lyricEls || lyricEls.length !== lyric.length) buildLyricDom();

  const idx = posAt(lyric, t);
  if (idx !== lyricIdx || force) {
    if (!lyricWin || idx - lyricWin.lo < LYRIC_DRIFT || lyricWin.hi - idx < LYRIC_DRIFT)
      windowLyric(idx);
    if (lyricIdx >= 0) {
      lyricEls[lyricIdx - 1]?.classList.remove("near");
      lyricEls[lyricIdx + 1]?.classList.remove("near");
      const prev = lyricEls[lyricIdx];
      if (prev) {
        prev.classList.remove("now");
        prev.textContent = lyric[lyricIdx].t;   // drop its word spans again
      }
    }
    lyricEls[idx - 1]?.classList.add("near");
    lyricEls[idx + 1]?.classList.add("near");

    const el = lyricEls[idx];
    if (el) {
      el.classList.add("now");
      // only the sentence being read is split into words — the faded
      // neighbours never light up, so spans there would be dead weight
      if (lyric[idx].w)
        el.innerHTML = lyric[idx].w.map(w => {
          const cls = w.head ? " head" + (w.headEnd ? " head-end" : "") : "";
          const text = w.headEnd ? w.w.replace(/[.,;:]+\s*$/, "") : w.w;
          return `<span class="lw${cls}" data-s="${w.s}" data-e="${w.e}">${esc(text)}</span>`;
        }).join("");
      lyricWordEls = [...el.querySelectorAll(".lw")];
    } else {
      lyricWordEls = [];
    }
    lyricWordIdx = -1;
    lyricIdx = idx;
    centreLyric("smooth");
  }
  setLyricWord(t);
}

function setLyricWord(t) {
  if (!lyricWordEls.length) return;
  let lo = 0, hi = lyricWordEls.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (parseFloat(lyricWordEls[mid].dataset.s) <= t) { found = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  if (found === lyricWordIdx) return;
  lyricWordEls[lyricWordIdx]?.classList.remove("now");
  lyricWordEls[found]?.classList.add("now");
  lyricWordIdx = found;
}

$("lyricView").onclick = e => {
  const line = e.target.closest(".lyric-line");
  if (!line || line.dataset.s === undefined) return;
  playFrom(parseFloat(line.dataset.s));
};

/* scrollIntoView doesn't reliably drive an overflow:hidden container, so
   work the offset out and scroll the box directly */
function centreLyric(behavior) {
  const box = $("lyricView");
  const el = $("lyricLines").querySelector(".now");
  if (!el) return;
  const top = el.offsetTop - (box.clientHeight - el.offsetHeight) / 2;
  // Sentence to sentence is a short, smooth drift. A seek is not: it can be
  // thousands of pixels, and animating the whole distance left the line
  // visibly off-centre for a second or more (measured 506px out half a
  // second after a jump, only settling by ~2s). Same rule setNow() uses in
  // the reader — smooth for the drift, instant once it's more than a screen.
  const far = Math.abs(top - box.scrollTop) > box.clientHeight * 1.2;
  box.scrollTo({ top, behavior: far ? "instant" : (behavior || "instant") });
}

/* ---- the segmented bar fits by measurement -----------------------------
 * A seg label is nowrap and a flex item cannot shrink below its own text, so
 * a narrow window did not squeeze this bar — the bar overran the padding it
 * sits in and the window's edge cut the last segment in half.
 *
 * Two steps down, tried in order and chosen by measurement, exactly as
 * fitTickLabels() does it: the labels' widths depend on the font, so asking
 * the layout is the only honest test. 11px is the floor and it fits five
 * words inside a Fold's cover screen.
 */
/* Is the book's name being cut off to make room? In the stacked shape the
   title has a line to itself and cannot be, so this only ever refuses the
   one-row shape. */
function titleClipped() {
  const h = $("title");
  if (!h || !h.offsetParent) return false;
  return h.scrollWidth > h.clientWidth + 1;
}

/* Do the controls reach past the bar's own padding? The pill is the last of
   them, so this catches the case where the row holds together only by running
   off the edge of the window. */
function toolsSpill() {
  const bar = $("bar"), tools = bar && bar.querySelector(".bar-tools");
  if (!bar || !tools) return false;
  const pad = parseFloat(getComputedStyle(bar).paddingRight) || 0;
  return tools.getBoundingClientRect().right > bar.getBoundingClientRect().right - pad + 1;
}

function segbarSpills() {
  const bar = $("bar"), sb = $("segbar");
  if (!bar || !sb || !sb.offsetParent) return false;       // hidden: nothing to fit
  /* Does the pill have room for its labels at their own size?
   *
   * Asked by adding up what the segments *need* — the width of each label's
   * text plus that segment's own padding, plus the gaps and the pill's
   * padding — and comparing it with the width the pill actually has.
   *
   * Two earlier versions of this asked the wrong question and both shipped:
   *
   * - `scrollWidth > clientWidth` per segment. A seg-btn carries
   *   `min-width:0`, so a squeezed segment's *box shrinks with its text* and
   *   nothing ever reports overflow. That is the screenshot where the labels
   *   read "LibraryChapters Notes" with no space between them: cramped to
   *   nothing, and the test said everything was fine.
   * - Measuring the text against the segment's own box has the same flaw for
   *   the same reason. It has to be measured against the space available.
   *
   * A `Range` over the label is what gives the text's real width, and it is
   * the only honest instrument here — the same reason fitBarButtons counts
   * line boxes with one rather than trusting a height. */
  const segs = [...sb.querySelectorAll(".seg-btn")];
  if (segs.length) {
    const cs = getComputedStyle(sb);
    const gap = parseFloat(cs.columnGap) || 0;
    let need = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
             + gap * (segs.length - 1);
    const range = document.createRange();
    for (const b of segs) {
      const bs = getComputedStyle(b);
      range.selectNodeContents(b);
      need += range.getBoundingClientRect().width
            + (parseFloat(bs.paddingLeft) || 0) + (parseFloat(bs.paddingRight) || 0);
    }
    if (need > sb.getBoundingClientRect().width + 0.5) return true;
  }
  /* And the other half: the pill fits its labels but has grown into the bar's
     padding, so it ends flush against the window instead of inset from it.

     Deliberately not sb.scrollWidth or bar.scrollWidth. The indicator is
     absolutely positioned and still carries the width and offset of the
     segment it was last measured against, so after a step down it overhangs
     the pill until paintSeg() runs again — measured as a phantom 82px of
     overflow, which sent every width straight to the smallest step. */
  const pad = parseFloat(getComputedStyle(bar).paddingRight) || 0;
  return sb.getBoundingClientRect().right > bar.getBoundingClientRect().right - pad + 1;
}

function fitSegbar() {
  const sb = $("segbar");
  if (!sb) return;
  /* Full size, or its own row — never shrunk.
   *
   * This used to step the labels down 13 -> 12 -> 11px, which is the same
   * escalation shape as fitTickLabels and looked reasonable in a measurement.
   * On screen it is a row of five controls where one of them is quietly
   * smaller than everything beside it, and the owner's call is that the type
   * should hold its size: if the segments will not fit next to the search box
   * and the theme switch, the bar takes the layout it already has for narrow
   * widths, where the pill spans the full width on a line of its own.
   *
   * `.rowed` is applied to the bar rather than the pill because it is the
   * bar's arrangement that changes — the same thing the phone breakpoint
   * does, reached by measurement instead of by width. */
  const bar = $("bar");
  sb.classList.remove("tight", "tighter");
  /* Try the one-row shape and keep it only if everything really fits.
   *
   * The stylesheet stacks by default, so this is a promotion rather than a
   * rescue — if the measurement below is ever missed, what is left on screen
   * is the stacked shape rather than a squeezed one. That inversion is the
   * whole fix: four attempts at this control failed because the good shape
   * was the default and the rescue had to fire.
   *
   * Three things have to hold, and the title is one of them: the one-row
   * shape steals the title's width, and a title cut to "Carl's Doomsday
   * Scenario Dungeon Craw…" beside a boxed-in pill is exactly the screenshot
   * that was rejected. */
  if (!bar) return;
  /* Measure the one-row shape, then keep it only if it really fits.
   *
   * The stacked class comes off first so the measurement is of the wide shape
   * — asking whether the segments have room while they are already spread
   * across their own row would always answer yes.
   *
   * Three things have to hold, and the title is one of them: the wide shape
   * takes the title's width, and "Carl's Doomsday Scenario Dungeon Craw…"
   * beside a boxed-in pill is exactly the screenshot that was turned down. */
  bar.classList.remove("stacked");
  if (segbarSpills() || titleClipped() || toolsSpill()) bar.classList.add("stacked");
  /* The block is measured from a segment's width, so it is repainted here
     rather than left to the resize listener — the two cannot then get into the
     wrong order. Unconditionally, not only when a step changed: the segments
     also shrink between the steps, and a stale block was measured 43px wide of
     its segment at a width where no class had moved. */
  if (sb.querySelector(".seg-btn.on")) paintSeg($("drawerTitle").textContent);
}

// the pop-out resizes the window underneath us, and the scroll offset that
// centred the line at the old size is meaningless at the new one
window.addEventListener("resize", () => {
  if (compact) centreLyric();
  positionScrollRail();
  // whether the chapter numbers fit on one row is purely a question of
  // width, so it has to be re-asked whenever the window changes — on a
  // Fold that is every time the phone is opened or closed
  if (book) fitTickLabels();
  snapTicks();
  /* Before the indicator is re-measured: the segment widths are what it is
     measured from, and paintSeg()'s own resize listener is registered after
     this one. */
  fitSegbar();
});

/* The on-screen keyboard covering whatever it opens over.

   Android without windowSoftInputMode="adjustResize" just overlays the
   keyboard on the page rather than shrinking it — fixed since 1.0.10, but
   the web reader has no manifest to set. iOS Safari never resizes the
   layout viewport for a keyboard at all, on any setting; that is a
   permanent WebKit property, not a bug to work around once. visualViewport
   is the one signal both agree on: its height drops by roughly the
   keyboard's height wherever one has actually opened, so the body is
   resized to match it — the same effect adjustResize gets natively, done
   here for browsers that will not do it themselves.

   The note popover and the typed-timecode clock used to be repositioned
   from here too, computed against "how tall is the visible area right
   now." That depended on visualViewport actually shrinking when the
   keyboard opened, and on a real device (Google's keyboard specifically)
   it didn't hold — still reported covered, still off-centre. Both are
   pinned near the *top* of the screen now (see their own CSS), which needs
   no information about the keyboard at all, so there is nothing left for
   this function to recompute for them.

   120px is comfortably above a URL bar hiding on scroll (40-60px) and
   comfortably below any real keyboard (200px+), so an ordinary scroll does
   not trigger this. */
const vv = window.visualViewport;
function applyKeyboardInset() {
  if (!vv) return;
  const short = vv.height < window.innerHeight - 120;
  document.body.style.height = short ? `${vv.height}px` : "";
}
if (vv) {
  vv.addEventListener("resize", applyKeyboardInset);
  vv.addEventListener("scroll", applyKeyboardInset);
}

/* ------------------------------------------------------- scroll rail */
// The native scrollbar is only 16px, too thin to keep a finger on while
// dragging. This is a wider invisible strip laid over its edge; pointer
// capture keeps tracking the drag even once the finger wanders back toward
// the centre of the screen, which a bare native scrollbar won't do.
const scrollRail = $("scrollRail");
let railDragging = false, railStartY = 0, railStartScroll = 0;

function positionScrollRail() {
  if (compact || !book) { scrollRail.style.display = "none"; return; }
  const r = $("reader").getBoundingClientRect();
  scrollRail.style.display = "block";
  scrollRail.style.top = `${r.top}px`;
  scrollRail.style.height = `${r.height}px`;
}

scrollRail.addEventListener("pointerdown", e => {
  const reader = $("reader");
  const max = reader.scrollHeight - reader.clientHeight;
  if (max <= 0) return;
  railDragging = true;
  scrollRail.setPointerCapture(e.pointerId);
  railStartY = e.clientY;
  railStartScroll = reader.scrollTop;
  e.preventDefault();
});
scrollRail.addEventListener("pointermove", e => {
  if (!railDragging) return;
  const reader = $("reader");
  const max = reader.scrollHeight - reader.clientHeight;
  const rect = scrollRail.getBoundingClientRect();
  const scale = max / (rect.height || 1);
  const top = Math.max(0, Math.min(max, railStartScroll + (e.clientY - railStartY) * scale));
  // scrollTo(behavior:"instant"), never `scrollTop = ...`: .reader carries
  // scroll-behavior:smooth, which a plain scrollTop assignment inherits. Each
  // move then queued its own eased animation, so the page crawled along
  // behind the finger and only landed on the target after letting go — it
  // read as "the drag does nothing until I release". "instant" is also the
  // only value that overrides the stylesheet here; "auto" defers to it.
  reader.scrollTo({ top, behavior: "instant" });
  e.preventDefault();
});
const endRailDrag = () => { railDragging = false; };
scrollRail.addEventListener("pointerup", endRailDrag);
scrollRail.addEventListener("pointercancel", endRailDrag);

let lastSeenReturn = null;   // {bookId, idx, w, h, compact} at last frame
function frame() {
  if (book) lastSeenReturn = { bookId: book.id, idx: nowIdx,
    w: innerWidth, h: innerHeight, compact };
  if (pmMode !== "normal") return;   // reading/book: narration paused, the loop idles
  if (book && !audio.paused) {
    const t = audio.currentTime;
    // Driven by the playhead, never by the browse position: the lit chapter
    // number answers "where does this carry on from", not "what am I
    // looking at".
    updateTimeline(t);
    playUi();
    // The bar tracks the playhead only while following. Once you have
    // scrubbed or scrolled away it is yours until you snap back, or
    // playback would drag the thumb out from under your thumb.
    if (follow && !cpOpen) {
      browseT = t;
      setBar(t);
    }
    if (compact) {
      // Only while following — renderLyric() recentres the view on every
      // sentence change, which is exactly the drag-you-back behaviour the
      // reader avoids by keeping setNow() (word colour only) separate from
      // scrollToTime() (the thing that actually moves the page).
      if (follow) renderLyric(t);
    } else {
      const i = wordAt(t);
      if (i !== nowIdx) setNow(i);
    }
    checkSleep();
  }
}

/* The loop must not be killable.
 *
 * The reschedule used to be the last line of frame(), inside it — so anything
 * throwing in the body above skipped it and the loop was over for the rest of
 * the session. Audio is driven by the media pipeline rather than by this, so
 * it carried on playing while the words stopped moving and nothing said why.
 * Reported as: leave the app on Android for a while, come back, and the text
 * has stopped following while the voice keeps going.
 *
 * Asking for the next frame *before* running the body means a throw costs one
 * frame instead of every frame after it, and the catch keeps the console from
 * filling at 60 a second while still saying it once. */
let frameFailed = false;
/* When the loop last ran. Android stops handing a backgrounded WebView
   frames, which is expected and fine — the loop picks up again on return. It
   is only evidence of a *dead* loop if the page is visible and still nothing
   has ticked, which is what the resume check below asks. */
let lastFrameAt = 0;
/* One generation per loop, so a restart cannot leave two running: the old
   callback sees a newer generation and stops. Two loops would double every
   scroll and every class write in frame(). */
let frameGen = 0, frameRequest = null;
function queueFrame(gen) {
  // Capture this generation now, not the mutable frameGen when the callback runs.
  frameRequest = requestAnimationFrame(() => frameLoop(gen));
}
function restartFrameLoop(defer) {
  if (frameRequest !== null) cancelAnimationFrame(frameRequest);
  frameFailed = false;
  /* On the resume path, queue instead of running frame() synchronously
     inside the return task: the first paint after coming back should not
     wait behind highlight/timeline work. */
  if (defer) queueFrame(++frameGen);
  else frameLoop(++frameGen);   // update immediately, even if the old RAF was lost
}
function frameLoop(gen) {
  if (gen !== frameGen) return;
  queueFrame(gen);
  lastFrameAt = performance.now();
  try {
    frame();
  } catch (e) {
    if (!frameFailed) {
      frameFailed = true;
      console.error("[spine] the highlight loop threw; it keeps running", e);
    }
  }
}
queueFrame(frameGen);

/* Audio can keep running (or regain focus) without an Activity resume. Its
   media clock is independent of RAF, so it can revive a stalled display loop.
   Do not call play(), seek, or re-enable follow here: an interruption must not
   steal audio focus or pull someone away from where they chose to browse. */
function recoverPlaybackFrame() {
  if (!book || document.hidden || audio.paused) return;
  if (performance.now() - lastFrameAt > 1000) restartFrameLoop(true);
}
audio.addEventListener("timeupdate", recoverPlaybackFrame);
audio.addEventListener("playing", recoverPlaybackFrame);

/* ------------------------------------------------------------ timeline */

const TIMELINE_SCOPE_KEY = "spine.timelineScope";
let timelineScope = "book";
try {
  if (localStorage.getItem(TIMELINE_SCOPE_KEY) === "chapter") timelineScope = "chapter";
} catch {}
let timelineBook = null;
let timelineRange = {start: 0, end: 0, chapter: false};

function timelineRangeAt(t) {
  const duration = Math.max(0, Number(book?.duration) || 0);
  if (timelineScope !== "chapter" || !duration) return {start: 0, end: duration, chapter: false};
  let start = 0, end = duration;
  for (const entry of book.chapters) {
    const mark = Number(entry.t);
    if (!Number.isFinite(mark) || mark <= 0 || mark >= duration) continue;
    if (mark <= t) start = Math.max(start, mark);
    else end = Math.min(end, mark);
  }
  return {start, end, chapter: true};
}

function withinChapter(t, range) {
  return t >= range.start &&
    (t < range.end || (t === range.end && range.end === Number(book.duration)));
}

function inTimeline(t) {
  return !timelineRange.chapter || withinChapter(t, timelineRange);
}

function refreshTimelineRange(t, recalculate = false) {
  const previous = timelineRange;
  if (!recalculate && timelineBook === book && (!previous.chapter || withinChapter(t, previous))) return false;
  const next = timelineRangeAt(t);
  if (timelineBook === book && previous.start === next.start &&
      previous.end === next.end && previous.chapter === next.chapter) return false;
  timelineBook = book;
  timelineRange = next;
  const seek = $("seek");
  // The slider still reads and writes absolute book positions.
  seek.min = next.start;
  seek.max = next.chapter ? next.end : Math.max(1, Math.floor(next.end));
  seek.step = next.chapter ? "any" : "1";
  seek.setAttribute("aria-label", next.chapter ? "Browse the current chapter" : "Browse the book");
  const timeline = $("timeline");
  const endClock = timelineClock(next.end - next.start);
  timeline.classList.toggle("chapter-timeline", next.chapter);
  if (next.chapter) timeline.style.setProperty("--chapter-clock-width", `${endClock.length}ch`);
  $("clockEnd").textContent = endClock;
  setBar(browseT);
  updateBookmarkUi();
  updateTheirMark();
  $("placePicker").hidden = true;
  drawPlacePins();
  return true;
}

function trackPct(t) {
  const {start, end} = timelineRange;
  return end > start ? Math.max(0, Math.min(100, (t - start) / (end - start) * 100)) : 0;
}

function timelineElapsed(t) {
  return timelineRange.chapter
    ? Math.max(0, Math.min(t, timelineRange.end) - timelineRange.start)
    : t;
}

function timelineClock(elapsed) {
  const time = clock(elapsed);
  return timelineRange.chapter && timelineRange.end - timelineRange.start < 3600
    ? time.slice(2).replace(/^0/, "")
    : time;
}

function timelineChapterName(start) {
  const chapters = book.chapters;
  const index = chapters.findIndex(entry => Number(entry.t) === start);
  if (index < 0) return chapters.length ? "Start" : "";
  const name = chapters[index].name;
  if (/^(start|end)$/i.test(name)) return name;
  const namedNumber = /^chapter\s+(\d+)/i.exec(name);
  const number = namedNumber?.[1] ?? chapters.slice(0, index + 1)
    .filter(entry => !/^(start|end)$/i.test(entry.name)).length;
  return `Chapter ${number}`;
}

const chapterAt = t => {
  let ci = 0;
  book.chapters.forEach((c, k) => { if (c.t <= t + 0.01) ci = k; });
  return ci;
};

const tickLabel = name => {
  const m = /^chapter\s+(\d+)/i.exec(name);
  return m ? m[1] : name.slice(0, 2).toUpperCase();
};

// individually hidden marks, kept by timestamp (stable across re-sorts) —
// a per-book, session-only declutter, not saved.
let hiddenChapters = new Set();
let hiddenNotes = new Set();

function drawTicks(t = pendingStart ?? audio.currentTime) {
  refreshTimelineRange(t, true);
  const chapterName = $("timelineChapterName");
  chapterName.textContent = timelineRange.chapter ? timelineChapterName(timelineRange.start) : "";
  chapterName.hidden = !chapterName.textContent;
  const box = $("ticks");

  // Only the marks that actually get a tick, so the every-other-one
  // stagger below counts what's on screen rather than what's in the list —
  // "Start"/"End" and anything hidden would otherwise throw the alternation
  // out of step and put two labels side by side at the same height.
  const shown = book.chapters.filter(c =>
    !/^(start|end)$/i.test(c.name) && !hiddenChapters.has(c.t) && inTimeline(c.t));

  const chapterHtml = shown.map((c, i) => {
    const pct = trackPct(c.t);
    return `<div class="tick${i % 2 ? " alt" : ""}" style="left:${pct}%" data-pct="${pct}" data-seek="${c.t}">
              ${timelineRange.chapter ? "" : `<span class="tick-n">${tickLabel(c.name)}</span>`}</div>
            <div class="tick-label" data-pct="${pct}">${esc(c.name)}</div>`;
  }).join("");

  const noteHtml = book.notes.map((n, k) => {
    if (hiddenNotes.has(n.s) || !inTimeline(n.s)) return "";
    const pct = trackPct(n.s);
    return `<div class="tick note" style="left:${pct}%" data-pct="${pct}" data-seek="${n.s}" data-note-k="${k}"></div>
            <div class="tick-label" data-pct="${pct}">${esc(n.text)}</div>`;
  }).join("");

  box.innerHTML = chapterHtml + noteHtml;
  fitTickLabels();
  snapTicks();
  fitTickLabelsSoon();
  paintActiveChapter(t);
  /* Clicking a mark takes the page to it. Browse, not seek: the timeline is
     the instrument for looking around, and jumping to a chapter to see what
     is in it should not cost you the place you were listening from. Tap a
     word once you are there to actually play from it. */
  box.querySelectorAll(".tick").forEach(el => el.onclick = () => {
    stopFollowing();
    browseTo(parseFloat(el.dataset.seek), "instant");
    if (el.dataset.noteK !== undefined)
      openNotePop({ kind: "edit", idx: +el.dataset.noteK });
  });
}

/* Do any two numbers on the same row actually touch? Grouped by row so a
   staggered layout is judged one row at a time. */
function labelsCollide(pad) {
  const rows = new Map();
  for (const el of $("ticks").querySelectorAll(".tick:not(.note) .tick-n")) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const key = Math.round(r.top);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(r);
  }
  for (const list of rows.values()) {
    list.sort((a, b) => a.left - b.left);
    for (let i = 1; i < list.length; i++)
      if (list[i].left < list[i - 1].right + pad) return true;
  }
  return false;
}

/* Measure, don't guess. The first version compared track width against a
   chapter count with a hand-picked threshold, which staggered a desktop bar
   that had plenty of room — the numbers only need about 14px each, not the
   38px that was assumed. Label width depends on the font, the window and
   whether the labels are "7" or "PR", so the only honest test is to lay them
   out flat and look. Escalate a step at a time: flat, then every other one
   dropped to a second row, then hide the chapter marks entirely. */

/* 6px, not a hairline: two numbers that merely fail to overlap still read as
   one smudged number. Real chapters are not evenly spaced — they bunch — so
   this has to hold for the tightest pair on the bar, not the average. */
const TICK_GAP = 6;
// One size down, tried before giving up entirely. A narrow phone folded to
// its cover screen has a fraction of the track width an unfolded one does —
// two clock readouts and the thumb inset already claim a fixed chunk of it,
// so a busy book can run out of room for stagger alone well before it runs
// out of room altogether. Measured on a 344px-wide cover screen with 20
// chapters: normal size staggered still collides; dropping to 7px/4px gap
// does not, on either row. Smaller numbers beat no numbers.
const TICK_GAP_TIGHT = 4;

/* Hide only the numbers that actually run into the one before them, keeping
   every mark and as many numbers as genuinely fit.

   The escalation above is all-or-nothing, and that is the wrong shape for a
   real book: chapters are not evenly spaced, so two short ones back to back
   put their numbers on top of each other while the other twenty have room to
   spare — and one such pair was enough to drop every number in the book.
   Walking each row left to right and dropping only what overlaps costs one
   pass over labels already measured. */

/* ---- ticks land on whole pixels ----------------------------------------
 *
 * Reported as the chapter lines being different widths. They are not: every
 * one is declared 1px and measures 1px. What differs is where they start —
 * a percentage of the track gives positions like 349.5, 376.359, 404.813, and
 * a 1px box at a fractional x is antialiased across two device pixels. Half
 * of them come out crisp and half come out as two half-lit pixels, which the
 * eye reads as a thick line next to a thin one.
 *
 * So the left edge is snapped to a whole pixel. The usual translateX(-50%)
 * has to go with it — on a 1px box that is another half pixel, which would
 * put every line straight back where it started — so the half width is taken
 * off the number instead, and only the vertical part of the transform stays.
 *
 * Re-run whenever the track's width changes, since the pixel a percentage
 * lands on changes with it.
 */
function snapTicks() {
  const box = $("ticks");
  if (!box) return;
  const r = box.getBoundingClientRect();
  const w = box.clientWidth;
  if (!w) return;
  /* The container's own left edge is fractional — the track's half-thumb
     inset lands on something like x.78 — so rounding *within* it just moves
     every line to the same fraction of a pixel rather than onto one. Rounding
     the sum puts them on real device pixels, which is the difference between
     uniformly soft and actually crisp. */
  const originFrac = r.left - Math.floor(r.left);
  const snap = (want, half) => `${Math.round(want - half + originFrac) - originFrac}px`;
  /* Every read first, then every write.
   *
   * This used to write `style.left` and then read the *next* element's
   * `offsetWidth`, alternately, which asks the browser to lay the document
   * out again between each pair — and the document here is the whole book.
   * Measured on the real 162,313-word Waybound, from a fresh set of ticks:
   * **115ms interleaved against 2.4ms batched**, and it runs on every
   * drawTicks, so it was most of the 140ms that opening a book, adding a
   * chapter or resizing the window spent in the timeline.
   *
   * Nothing about the geometry changed — the same numbers come out. The only
   * difference is that the reads all happen while the layout is still clean. */
  const marks = [...box.querySelectorAll(".tick")].map(el => ({
    el, pct: parseFloat(el.dataset.pct), half: el.offsetWidth / 2,
  }));
  for (const t of marks) {
    if (!Number.isFinite(t.pct)) continue;
    t.el.style.left = snap(t.pct / 100 * w, t.half);
  }
  /* The hover label sits above the tick it names.
     It used to be centred on the whole track — left:50% of .ticks — so the
     name appeared in the middle of the bar however far along the mark was,
     which reads as belonging to nothing. Clamped to the track's own width at
     each end, or the first and last chapters' names hang off the edge. */
  const labels = [...box.querySelectorAll(".tick-label")].map(el => ({
    el, pct: parseFloat(el.dataset.pct), half: el.offsetWidth / 2,
  }));
  for (const lab of labels) {
    if (!Number.isFinite(lab.pct)) continue;
    const want = Math.min(Math.max(lab.pct / 100 * w, lab.half), w - lab.half);
    lab.el.style.left = snap(want, lab.half);
  }
  document.querySelector(".timeline")?.classList.add("snapped");
}

function fitTickLabels() {
  const tl = $("timeline");
  /* Refuse to answer rather than answer wrongly.
     The whole method is "lay the labels out and see whether any two touch",
     and in a hidden timeline every label is 0 wide at the same place — so
     nothing collides, the escalation is stripped, and coming back showed all
     of a book's chapter numbers on a track with room for none of them.
     Measured leaving the pop-out at 375px: `stagger tight nonums` became a
     bare `timeline` and 0 visible numbers became 21. A fit computed against
     display:none is not a fit. */
  const rail = $("track");
  if (!rail || rail.getBoundingClientRect().width < 1) return;
  tl.classList.remove("stagger", "tight", "nonums");

  if (labelsCollide(TICK_GAP)) {
    tl.classList.add("stagger");
    if (labelsCollide(TICK_GAP)) {
      tl.classList.add("tight");
      // Still colliding at the smallest size: drop every number and keep
      // every mark.
      //
      // Two decisions, both the owner's and both learned the hard way. The
      // marks never go — the old .dense hid the whole tick, and the mark is
      // the navigation while the number is only a convenience. And the
      // numbers go all together: an intermediate version dropped just the
      // two that overlapped, which is tidier arithmetic and reads as a bug,
      // because a row of numbers with gaps in it looks broken rather than
      // deliberate. On a phone held upright this is the ordinary state, and
      // a bare row of marks is what it looked like before and should again.
      if (labelsCollide(TICK_GAP_TIGHT)) tl.classList.add("nonums");
    }
  }
  // The chapter numbers are absolutely positioned above the track, so they
  // add no height of their own — the transport has to make room for them or
  // they end up flush against the reader's last line (measured: the topmost
  // label sat on exactly the same pixel as the transport's top edge). CSS
  // can't look upwards from .timeline, so mirror the state onto the bar.
  // Keyed off a label actually surviving, since thinning can in principle
  // leave a row with only one.
  const anyLabel = [...$("ticks").querySelectorAll(".tick:not(.note) .tick-n")]
    .some(n => n.getBoundingClientRect().width > 0);
  const tp = $("transport");
  tp.classList.toggle("has-ticks", anyLabel);
  tp.classList.toggle("two-rows", tl.classList.contains("stagger"));
}

/* Measuring straight after innerHTML can read a pre-font layout: the tick
   labels are set in a system mono that may resolve a frame late, so the first
   measurement can use the fallback's narrower metrics and conclude everything
   fits — then the real face arrives and the numbers overlap. Re-check on the
   next frame and again once fonts report ready. */
function fitTickLabelsSoon() {
  requestAnimationFrame(() => { if (book) fitTickLabels(); snapTicks(); });
  if (document.fonts && document.fonts.ready)
    document.fonts.ready.then(() => { if (book) fitTickLabels(); snapTicks(); });
}

let mediaChapter = -1;

function paintActiveChapter(t) {
  const start = timelineRange.chapter ? timelineRange.start : book.chapters[chapterAt(t)]?.t;
  document.querySelectorAll(".tick:not(.note)").forEach(el =>
    el.classList.toggle("on", start != null && Number(el.dataset.seek) === Number(start)));
}

function updateTimeline(t) {
  if (refreshTimelineRange(t)) drawTicks(t);
  else paintActiveChapter(t);
  // the lock screen shows the chapter, so it has to follow along — but only
  // on an actual change, not sixty times a second
  const ci = chapterAt(audio.currentTime);
  if (ci !== mediaChapter) {
    mediaChapter = ci;
    pushMediaState();
  }
}

/* --------------------------------------------- chapter picker (press-hold)

   Chapter ticks on a phone are a few pixels wide, and a busy book hides them
   altogether (.dense). So: hold a finger still on the scrub track and a reel
   of chapter numbers comes up over the page — drag left toward chapter one,
   right toward the end, lift to go there, with a tick under the thumb at
   every chapter. It is a way to move through a book without looking at it.

   Two things this has to share with the native range input underneath:

   - Before the hold arms, the slider stays live. A hold is not the only
     thing a finger on the track might mean, and a small deliberate scrub
     has to keep scrubbing while the timer runs.
   - Once it arms, the slider must stop dead, or two things fight over the
     same finger. Touch gives the element that got pointerdown an implicit
     pointer capture, so taking capture here is what ends the browser's own
     drag of the thumb; pointer-events:none on top of that is belt and
     braces. Listening on #track rather than #seek is what makes that
     possible — the events still reach us after the slider goes deaf. */

const CP_HOLD_MS = 1000;   // a deliberate hold, but not a wait
const CP_SLOP = 12;        // px of drift allowed before it counts as a scrub
const CP_EDGE = 44;        // hold this near a screen edge and it keeps stepping
const CP_EDGE_MS = 340;    // first step: slow enough to stop on the one you want
const CP_EDGE_MIN_MS = 130;// ...winding up to this if you keep holding
const CP_EDGE_STEP = 35;   // taken off the wait each time

let cpOpen = false;
let cpPending = false;     // finger down, hold timer running, not armed yet
let cpPrevBrowse = 0;      // where we were looking before the reel opened
let cpIdx = 0;             // chapter under the centre of the reel
let cpBase = 0;            // chapter the finger started from
let cpOriginX = 0, cpOriginY = 0;
let cpStep = 48;           // px of travel per chapter
let cpPointer = null;
let cpArmTimer = null, cpEdgeTimer = null, cpEdgeDir = 0;

/* Two letters for anything that isn't a numbered chapter — the same rule the
   timeline ticks use, so "PR" means Prologue in both places. Three would
   overflow the cell now that the lit one is drawn at 59px. The full name is
   spelled out under the reel regardless. */
const cpLabel = name => tickLabel(name);

function cpCancelArm() { clearTimeout(cpArmTimer); cpArmTimer = null; cpPending = false; }

function openChapterPick() {
  // one chapter is not something you can spin through
  if (!book || book.chapters.length < 2) return;
  cpOpen = true;
  cpPending = false;
  cpPrevBrowse = browseT;
  cpStopEdge();
  // Start from the chapter you are looking at, not the one playing — if you
  // have already browsed elsewhere, spinning should carry on from there.
  cpIdx = cpBase = chapterAt(browseT);
  stopFollowing();
  document.body.classList.add("picking");

  try { $("track").setPointerCapture(cpPointer); } catch (e) { /* gone already */ }
  $("seek").style.pointerEvents = "none";

  const reel = $("cpReel");
  reel.innerHTML = book.chapters
    .map(c => `<div class="cp-item">${esc(cpLabel(c.name))}</div>`).join("");

  /* Cover the whole book in about one thumb-throw where that's comfortable,
     but never let a detent get so tight that tremor trips it, nor so wide
     that a short book needs a swipe across the screen for one chapter. */
  const usable = Math.max(120, window.innerWidth - 48);
  cpStep = Math.min(64, Math.max(24, usable / (book.chapters.length - 1)));

  // Place the reel with transitions off, or it slides in from wherever it
  // was left last time instead of simply being there.
  reel.style.transition = "none";
  renderChapterPick();
  void reel.offsetHeight;              // flush, so the next move animates
  reel.style.transition = "";

  $("chapterPick").classList.add("show");
  haptic("arm");
}

function renderChapterPick() {
  const reel = $("cpReel"), items = reel.children;
  if (!items.length) return;
  /* Sizes step down from the middle — small, medium, big, medium, small.
     CSS cannot say "two cells from the lit one", so the rings are labelled
     here and the sizes live in the stylesheet. Only five elements change
     class per detent, whatever the book's length. */
  for (const el of items) el.classList.remove("on", "n1", "n2");
  items[cpIdx].classList.add("on");
  for (const d of [-2, -1, 1, 2]) {
    items[cpIdx + d]?.classList.add(Math.abs(d) === 1 ? "n1" : "n2");
  }
  // The reel is centred on the screen, so shifting it by how far the chosen
  // cell sits from the reel's own middle puts that cell under the centre.
  // Measured, not assumed: the cell width is set in CSS and is the same
  // number as the finger travel per detent.
  const w = items[0].offsetWidth || 74;
  const off = (items.length / 2 - cpIdx - 0.5) * w;
  reel.style.transform = `translate(-50%,-50%) translateX(${off}px)`;
  const c = book.chapters[cpIdx];
  $("cpName").textContent = `${c.name} · ${clock(c.t)}`;
}

function cpSetIdx(i) {
  i = Math.max(0, Math.min(book.chapters.length - 1, i));
  if (i === cpIdx) return;
  cpIdx = i;
  renderChapterPick();
  haptic("tick");
  // The page behind the reel moves to the chapter under the centre, so the
  // numbers are never the only thing you have to go on. Browse only — the
  // playhead stays exactly where it was.
  browseTo(book.chapters[i].t, "instant");
}

function cpMoveTo(x) {
  cpSetIdx(cpBase + Math.round((x - cpOriginX) / cpStep));

  /* Run your finger to either edge and it keeps counting on its own, slowly
     at first and winding up the longer you hold — so one detent at a time is
     easy to stop on, and forty of them do not need forty seconds. Without
     this a book with more chapters than fit in one thumb-throw cannot be
     crossed end to end without lifting off, and "drag left toward chapter
     one" should mean chapter one even from chapter forty. */
  const dir = x < CP_EDGE ? -1 : x > window.innerWidth - CP_EDGE ? 1 : 0;
  // only restart on a change of direction: a finger resting against the edge
  // still jitters, and restarting the ramp on every twitch keeps it slow
  if (dir !== cpEdgeDir) {
    cpStopEdge();
    cpEdgeDir = dir;
    if (dir) cpEdgeStep(dir, CP_EDGE_MS);
  }
}

function cpStopEdge() { clearTimeout(cpEdgeTimer); cpEdgeTimer = null; cpEdgeDir = 0; }

function cpEdgeStep(dir, wait) {
  cpEdgeTimer = setTimeout(() => {
    const before = cpIdx;
    cpSetIdx(cpIdx + dir);
    cpBase += cpIdx - before;   // keep finger position and index in step, so
                                // the next move doesn't undo the stepping
    if (cpIdx === before) return cpStopEdge();   // ran out of book
    cpEdgeStep(dir, Math.max(CP_EDGE_MIN_MS, wait - CP_EDGE_STEP));
  }, wait);
}

function endChapterPick(commit) {
  cpCancelArm();
  cpStopEdge();
  if (cpPointer !== null) {
    try { $("track").releasePointerCapture(cpPointer); } catch (e) {}
    cpPointer = null;
  }
  if (!cpOpen) return;
  cpOpen = false;
  $("seek").style.pointerEvents = "";
  $("chapterPick").classList.remove("show");
  document.body.classList.remove("picking");
  // Letting go leaves you reading that chapter; it does not start playing
  // it. Tap a word to move the playhead. Abandoning puts back whatever you
  // were looking at before the reel opened.
  if (!commit) browseTo(cpPrevBrowse, "instant");
}

(() => {
  const track = $("track");

  track.addEventListener("pointerdown", e => {
    scrubChapter = -1;
    // A mouse held still on a slider means nothing; this is a touch gesture.
    if (!book || cpOpen || e.pointerType === "mouse") return;
    cpPointer = e.pointerId;
    cpOriginX = e.clientX; cpOriginY = e.clientY;
    cpCancelArm();
    cpPending = true;
    cpArmTimer = setTimeout(openChapterPick, CP_HOLD_MS);
  });

  track.addEventListener("pointermove", e => {
    if (cpPointer === null || e.pointerId !== cpPointer) return;
    if (!cpOpen) {
      // Still deciding. Distance from where the finger landed, not from the
      // last event: a slow drift would never trip a per-event threshold.
      if (Math.hypot(e.clientX - cpOriginX, e.clientY - cpOriginY) > CP_SLOP)
        cpCancelArm();
      return;
    }
    cpMoveTo(e.clientX);
    e.preventDefault();
  });

  track.addEventListener("pointerup", () => endChapterPick(true));
  track.addEventListener("pointercancel", () => endChapterPick(false));
})();

/* ------------------------------------------------------------ transport */

/* The bar browses. Only a deliberate jump moves the playhead.

   Dragging the scrub bar used to seek, which made "glance at what is
   coming" and "give up my place" the same gesture. Now the bar, the reader
   and the chapter picker move a *browse* position, and audio.currentTime
   moves only when you tap a word or press a transport control. The small
   mark on the track is where playback really is; the big thumb is where you
   are looking. They sit on top of each other until you go wandering. */

const clampT = t => Math.max(0, Math.min(book.duration - 0.1, t || 0));

/** A deliberate jump: the playhead really moves, and the view comes along. */
function playFrom(t) {
  if (!book) return;
  if (pmMode !== "normal") { pmJumpToTime(t); return; }   // a drawer/search jump moves the reading anchor, not the playhead
  t = clampT(t);
  audio.currentTime = t;
  follow = true;
  lastWordTop = -1;
  showJump(false);
  browseTo(t, "instant");   // NB "instant": "auto" would defer to
                            // .reader{scroll-behavior:smooth} and animate.
  updateTimeline(t);
  setNow(wordAt(t));
  if (compact) renderLyric(t, true);
  playUi();
  savePosition();
}

/** Look somewhere else without disturbing playback. */
function browseTo(t, behavior) {
  if (!book) return;
  browseT = clampT(t);
  setBar(browseT);
  scrollToTime(browseT, behavior || "instant");
}

/** Stop following the playhead — the view is the reader's now. */
function stopFollowing() {
  if (!follow) return;
  follow = false;
  showJump(true);
}

/** The readouts tied to the playhead rather than to where you are looking. */
function playUi(t = pendingStart ?? audio.currentTime) {
  if (!book) return;
  if (!editingClock) $("clockNow").textContent = timelineClock(timelineElapsed(t));
  positionPlayMark(t);
}

/* The squircle is ours to draw now, so it has to be told where to sit.
   The input still owns the gesture and its value is still the truth — this
   only reads it. Guarded the same way positionPlayMark() is: this runs on
   every frame while playing, and 0.01% is a fifth of a pixel on a 2000px
   track. */
let lastThumbPct = -1;
function paintThumb() {
  const el = $("seek"), th = $("seekThumb");
  if (!el || !th) return;
  const lo = +el.min || 0, hi = +el.max || 1;
  const v = Math.min(Math.max(+el.value || 0, lo), hi);
  const pct = hi > lo ? (v - lo) / (hi - lo) * 100 : 0;
  if (Math.abs(pct - lastThumbPct) < 0.01) return;
  lastThumbPct = pct;
  th.style.left = `${pct}%`;
}

function setBar(t) {
  const el = $("seek"), v = String(timelineRange.chapter ? t : Math.floor(t));
  if (el.value !== v) el.value = v;
  paintThumb();
}

/* The play mark moves every frame while playing, so it is worth not
   writing a style for sub-pixel changes nobody can see. */
let lastMarkPct = -1;
function positionPlayMark(t) {
  const el = $("playMark");
  if (!el || !book || !book.duration) return;
  const pct = trackPct(t);
  if (Math.abs(pct - lastMarkPct) < 0.02) return;
  lastMarkPct = pct;
  el.style.left = `${pct}%`;
}

/* ------------------------------------------------- system media controls */

/* Drives the native media notification — the lock screen, the Now Bar and
   the home-screen media card — through SpineNative (see PlaybackService.kt).

   The standard navigator.mediaSession API was tried first and does nothing
   in a WebView: it accepts every call, and `dumpsys media_session` still
   reported "have 0 sessions" with audio confirmed playing. Chrome builds
   that notification in the browser process, which a WebView has no
   equivalent of, so the session has to be created on the Android side.

   The page stays the single source of truth for the playhead: these push
   state out, and SpineMedia below takes commands back in. */
window.SpineMedia = {
  play: () => startPlaying(),
  pause: () => stopPlaying(),
  nextChapter: () => $("nextCh").click(),
  prevChapter: () => $("prevCh").click(),
  forward: () => playFrom(audio.currentTime + 30),
  back: () => playFrom(audio.currentTime - 30),
  seekTo: ms => playFrom((+ms || 0) / 1000),
};

let lastMediaPushKey = "";
function pushMediaState(event) {
  const n = window.SpineNative;
  if (!n || !n.updateMedia || !book) return;
  const pushKey = [book.id, Math.round(audio.currentTime * 1000),
    !audio.paused, audio.playbackRate].join("|");
  if (event?.type !== "seeked" && pushKey === lastMediaPushKey) return;
  lastMediaPushKey = pushKey;
  const ch = book.chapters[chapterAt(audio.currentTime)];
  try {
    n.updateMedia(
      book.title || "Spine",
      ch ? ch.name : "",
      Math.round(audio.currentTime * 1000),
      Math.round((book.duration || 0) * 1000),
      !audio.paused,
      audio.playbackRate
    );
  } catch (e) {
    // an older build of the app without the bridge — the page still works
  }
}

audio.addEventListener("play", pushMediaState);
audio.addEventListener("pause", pushMediaState);
audio.addEventListener("ratechange", pushMediaState);
audio.addEventListener("seeked", pushMediaState);

/* Tap the elapsed clock to type a timecode — h:mm:ss, m:ss or plain
   seconds. Edited in place, the same way chapter names and the title are. */
/* Editing in place put the field right where the transport bar sits, at
   the bottom of the screen — exactly what an on-screen keyboard covers
   first. .clock-editing pins it near the top instead (see its CSS); a
   prior version computed a centred position from visualViewport here,
   which needed the keyboard to actually shrink that value to hold, and on
   a real device it didn't. Top-anchoring needs nothing computed. */
$("clockNow").onclick = () => {
  if (!book || editingClock) return;
  editingClock = true;
  const el = $("clockNow");
  el.contentEditable = "true";
  el.classList.add("clock-editing");
  el.focus();
  document.getSelection().selectAllChildren(el);
};
/* Digits fill in from the right, so 34322 reads 3:43:22 as you type it.
   Nobody wants to reach for a colon on a phone keyboard, and a bare number
   was ambiguous anyway — 130 could reasonably mean either 130 seconds or
   1:30, and now it visibly means the second one before you commit to it.

   Typing the colons yourself still works and lands in exactly the same
   place, because they are stripped and re-inserted: "1:02:03" and "10203"
   both come back as "1:02:03". One and two digits are also unchanged — 90
   stays "90", which the fold below still reads as 90 seconds, so the plain
   seconds entry that was here before still behaves the way it always did. */
function fillTimecode(text) {
  const d = String(text || "").replace(/\D/g, "").slice(-6);
  if (!d) return "";
  const parts = [d.slice(0, -4), d.slice(-4, -2), d.slice(-2)].filter(p => p !== "");
  return parts.join(":");
}

$("clockNow").addEventListener("input", () => {
  if (!editingClock) return;
  const el = $("clockNow");
  const want = fillTimecode(el.textContent);
  if (want === el.textContent) return;
  el.textContent = want;
  // Back to the end. Digits only ever arrive at the end, so this is where
  // the caret already was — it just does not survive rewriting the node.
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
});

function commitClock(cancel) {
  if (!editingClock) return;          // committed already, or never started
  const el = $("clockNow");
  editingClock = false;
  el.contentEditable = "false";
  el.classList.remove("clock-editing");
  if (cancel) return playUi();
  const parts = el.textContent.trim().split(":").map(x => parseInt(x, 10));
  if (parts.length && parts.length <= 3 && parts.every(n => Number.isFinite(n))) {
    const elapsed = parts.reduce((total, n) => total * 60 + n, 0);
    const {start, end, chapter} = timelineRange;
    playFrom(chapter ? start + Math.max(0, Math.min(elapsed, end - start)) : elapsed);
  } else {
    toast("Use h:mm:ss");
    playUi();
  }
}
// commit from Enter directly rather than leaning on blur to fire — a
// soft keyboard dismissing doesn't always take focus with it
$("clockNow").onkeydown = e => {
  if (e.key === "Enter") { e.preventDefault(); commitClock(false); e.target.blur(); }
  else if (e.key === "Escape") { commitClock(true); e.target.blur(); }
};
$("clockNow").onblur = () => commitClock(false);

/* Play is the one button that gets a haptic. The rest don't: a tick under
   every tap stops meaning anything, and this is the press you make without
   looking. */
/* What the reader asked for, which is not the same as what the element is
   doing. Assigning audio.src runs the media load algorithm, which sets
   audio.paused to true and rejects any pending play() — and fires NO pause
   event. So the element cannot answer "did they want this playing?" across a
   reload, and a button that reads audio.paused goes on showing the pause
   glyph over a silent book. Measured on the web reader: press play into a
   restarted service worker's 503 and the press is eaten whole, which is the
   "I have to unpause twice". */
let wantPlaying = false;
/* True from the moment a recovery reassigns audio.src until the new
   source is ready. Reassigning src fires a pause, and by then the UA has
   already cleared audio.error — so 'are we mid-reload?' cannot be
   inferred from the element and has to be stated. Measured: without
   this, onpause clears the intent and the resume never happens. */
let reloading = false;

function syncPlayButton() {
  // innerHTML, not textContent: these are drawings now, not characters.
  $("playPause").innerHTML = wantPlaying ? PAUSE_ICON : PLAY_ICON;
}

function startPlaying() {
  if (pmMode !== "normal") pmExitToNormal();   // pressing play (media keys) leaves reading first
  wantPlaying = true;
  syncPlayButton();
  const p = audio.play();
  /* play() rejects, and unhandled it reaches nothing but the console.
     AbortError is our own reload (or a pause) taking the source out from
     under it — expected, and already has a plan. Anything else means the
     press did not take, so the button must stop claiming otherwise. */
  if (p && p.catch) p.catch(err => {
    /* AbortError: our own reload took the source out from under it.
       NotSupportedError: the source failed to load — which the audio error
       handler is already recovering from, and which clears the intent itself
       if it runs out of retries. Clearing here instead would throw the press
       away before the recovery could carry it, which is the whole bug.
       Anything else — an autoplay refusal, say — genuinely did not take. */
    if (err.name === "AbortError" || err.name === "NotSupportedError") return;
    wantPlaying = false;
    syncPlayButton();
  });
}

function stopPlaying() {
  wantPlaying = false;
  syncPlayButton();
  audio.pause();
  syncPlaybackPosition();
}

$("playPause").onclick = () => {
  haptic("press");
  /* Reads the intent, not audio.paused: a press while a play() is still in
     flight is "stop", not a second play() stacked on the first. */
  wantPlaying ? stopPlaying() : startPlaying();
};
audio.onplay = () => {
  wantPlaying = true;
  syncPlayButton();
  /* Play does not drag the view back. It is a request to hear this, not a
     request to stop reading whatever you had scrolled off to — and with the
     bar browsing rather than seeking, being somewhere else is an ordinary
     place to be. If you were still following, the page keeps up with the
     voice exactly as before; if you were not, the snap pill is already up
     and waiting. Either way playback carries on from the playhead, which
     scrolling never moved. */
  if (follow) {
    lastWordTop = -1;
    scrollToTime(audio.currentTime, "instant");
  }
  startSaving();
};
audio.onpause = () => {
  /* Not while a reload is in flight: that pause is ours, and letting it
     erase the intent is exactly how the resume goes silent. */
  if (!reloading && !audio.error) { wantPlaying = false; syncPlayButton(); }
  playUi(); stopSaving(); savePosition();
};
/* Two things can go wrong here that are not the file's fault, so the reader
   works through them before accusing it of anything.

   One: a service worker is allowed to be stopped whenever the browser feels
   like it, and comes back holding no audio — it answers 503 and the element
   errors. Hand the book over again and ask for the same URL.

   Two: the media element may never reach the service worker at all. That is
   a browser-by-browser question with a long and unhappy history in WebKit,
   and it cannot be settled by probing, because a page fetch takes a
   different route than a media load. So the second attempt asks for the
   blob directly, which needs no worker. Only if that fails too is there
   really something wrong with the audio. */
let audioRetry = 0;
audio.addEventListener("loadeddata", () => { audioRetry = 0; });
audio.onerror = () => {
  if (!book || !SpineLocal.hasAudio(book.id)) return;  // the missing-audio path speaks
  const again = mode => {
    if (bookAudio?.split) return false;
    const src = SpineLocal.audioUrl(book.id, mode);
    if (!src) return false;              // never "" — see loadBook
    audioRetry++;
    // A failed load resets the element, so the place to come back to is the
    // last one saved rather than whatever currentTime reads now.
    const at = audio.currentTime || book.position || 0;
    /* Assigning src runs the load algorithm, which sets paused = true and
       rejects the pending play() without firing pause — nothing here would
       ever see playback stop. Carry the intent across the reload; without it
       the press that met the 503 is eaten and you press play a second
       time. */
    const resume = wantPlaying;
    reloading = true;      // before src: the pause it fires is ours
    audio.src = src;
    seekWhenReady(at, resume);
    return true;
  };
  if (audioRetry === 0 && SpineLocal.reoffer && SpineLocal.reoffer(book.id) && again()) return;
  if (audioRetry <= 1 && again("direct")) return;
  reloading = false;
  wantPlaying = false;
  syncPlayButton();
  toast("This file will not play. It may be a format the player cannot decode.");
};

$("back30").onclick = () => playFrom(audio.currentTime - 30);
$("fwd30").onclick = () => playFrom(audio.currentTime + 30);
/* Chapter steps count from what you are *looking* at, not from where the
   voice is. While following they are the same thing, so nothing changes in
   the ordinary case — but once you have read ahead they are not, and
   counting from the playhead made these buttons yank the page backwards:
   reading in chapter 4 with the voice still in chapter 1, "next chapter"
   went to chapter 2. Measured exactly that — scrollTop 3119 back to 583.
   It reads as the text refusing to leave the playhead.

   They still commit: playFrom() moves the real playhead, the scrub mark and
   the lock-screen state to wherever you land, so this is navigation rather
   than browsing. Stepping the view without the audio is what scrolling and
   the scrub bar are already for. */
$("prevCh").onclick = () => {
  const ci = chapterAt(browseT);
  const back = browseT - book.chapters[ci].t < 3 ? ci - 1 : ci;
  playFrom(book.chapters[Math.max(0, back)].t);
};
$("nextCh").onclick = () => {
  const next = book.chapters[chapterAt(browseT) + 1];
  playFrom(next ? next.t : book.duration - 1);
};
/* One tick per chapter the thumb passes, so the bar can be read by feel
   with a thumb sitting on top of it instead of by eye. -1 means "no
   reading yet" — the first move of a drag must not tick. */
let scrubChapter = -1;
$("seek").oninput = e => {
  paintThumb();                 // during the drag, not only after it
  if (!book) return;
  /* A finger resting on the track is waiting for the chapter reel, not
     scrubbing. Put the thumb back where it was and ignore the drift —
     otherwise the few pixels a still finger wanders are worth twenty
     minutes of book, and the page lurches away right before the reel
     opens. Once the hold is cancelled or armed, this stops applying. */
  if (cpPending || cpOpen) { setBar(browseT); return; }

  const t = +e.target.value;
  stopFollowing();
  browseTo(t, "instant");
  const ci = chapterAt(t);
  if (scrubChapter >= 0 && ci !== scrubChapter) haptic("tick");
  scrubChapter = ci;
};
$("seek").onchange = () => { scrubChapter = -1; };

/* The label moves on every tap; the audio pipeline hears one change once you
   stop tapping. Cycling eight speeds with a finger meant eight rate changes
   in half a second, each one a re-buffer, and each one firing ratechange at
   the sleep timer and the lock screen too. Nothing downstream benefits from
   seeing the speeds you passed through on the way. */
let speedApply = null;
$("speed").onclick = () => {
  speedIdx = (speedIdx + 1) % SPEEDS.length;
  $("speedValue").textContent = `${SPEEDS[speedIdx]}×`;
  clearTimeout(speedApply);
  speedApply = setTimeout(() => { audio.playbackRate = SPEEDS[speedIdx]; }, 180);
};

/* ------------------------------------------------------------ sleep timer */

/* Cycles like the speed button rather than opening a menu — it's the same
   kind of control and the tray has no room for a popover.
   Counted against audio.currentTime, not wall-clock: a timer set for twenty
   minutes should mean twenty minutes of *book*. A setTimeout would keep
   running while paused and cut the night short, and would drift against
   playback speed — at 1.5x, twenty minutes of listening is only about
   thirteen minutes of clock. "End of chapter" is the one people actually
   reach for, so it sits at the front. */
const SLEEP_OPTIONS = [
  { label: "Timer", mins: 0 },        // off
  { label: "Chapter", mins: -1 },     // stop at the next chapter mark
  { label: "10m", mins: 10 },
  { label: "20m", mins: 20 },
  { label: "30m", mins: 30 },
  { label: "45m", mins: 45 },
  { label: "1h", mins: 60 },
];
let sleepIdx = 0;
let sleepUntil = null;      // book time (seconds) at which to stop

function sleepLabel() {
  const opt = SLEEP_OPTIONS[sleepIdx];
  if (!sleepUntil) return opt.label;
  const left = Math.max(0, sleepUntil - audio.currentTime);
  if (left >= 3600) return `${Math.ceil(left / 3600)}h`;
  if (left >= 60) return `${Math.ceil(left / 60)}m`;
  return `${Math.ceil(left)}s`;
}

function setSleep(i) {
  sleepIdx = i % SLEEP_OPTIONS.length;
  const opt = SLEEP_OPTIONS[sleepIdx];
  let noChapterLeft = false;
  if (!book || opt.mins === 0) {
    sleepUntil = null;
  } else if (opt.mins === -1) {
    const next = book.chapters
      .map(c => c.t)
      .filter(t => t > audio.currentTime + 1)
      .sort((a, b) => a - b)[0];
    noChapterLeft = next === undefined;
    sleepUntil = noChapterLeft ? book.duration : next;
  } else {
    sleepUntil = audio.currentTime + opt.mins * 60;
  }
  $("sleep").classList.toggle("on", !!sleepUntil);
  $("sleepValue").textContent = sleepLabel();
  pushSleepDeadline();
  if (!sleepUntil) return;
  // Say which it actually is. Falling back to the end of the book without
  // mentioning it looks like the timer was ignored — the button jumps
  // straight to a countdown of hours when you asked for one chapter.
  toast(opt.mins !== -1 ? `Stopping in ${opt.label}`
        : noChapterLeft ? "No chapter after this one — stopping at the end of the book"
        : "Stopping at the next chapter");
}

$("sleep").onclick = () => setSleep(sleepIdx + 1);

/* checkSleep() used to run only inside the requestAnimationFrame loop, which
   is exactly the wrong place: the browser stops that loop when the window is
   hidden — on a phone, the moment the screen goes off — so the timer that is
   supposed to stop playback while you fall asleep never fired. timeupdate is
   driven by the audio pipeline instead of the render loop, so it keeps
   arriving while the screen is dark and playback continues. The interval is a
   second line of defence for anything that throttles timeupdate too. */
audio.addEventListener("timeupdate", () => checkSleep());
setInterval(() => { if (!audio.paused) checkSleep(); }, 1000);

/* And a third: hand the deadline to the foreground service, which Android
   keeps alive for the whole of playback even when it has frozen this page
   entirely. Wall-clock, so playback speed has to be divided out — twenty
   minutes of book at 1.5x is a thirteen-minute wait. Re-sent on anything that
   changes the arithmetic. */
function pushSleepDeadline() {
  const n = window.SpineNative;
  if (!n || !n.setSleepTimer) return;
  if (sleepUntil === null || audio.paused) { try { n.setSleepTimer(-1); } catch (e) {} return; }
  const left = Math.max(0, (sleepUntil - audio.currentTime) / (audio.playbackRate || 1));
  try { n.setSleepTimer(Math.round(left * 1000)); } catch (e) {}
}
["play", "pause", "ratechange", "seeked"].forEach(ev =>
  audio.addEventListener(ev, pushSleepDeadline));

/* Called from the playback loop. Fading out beats cutting off mid-word —
   the whole point is that you're falling asleep to it. */
function checkSleep() {
  if (sleepUntil === null || audio.paused) return;
  const left = sleepUntil - audio.currentTime;
  if (left > 0) {
    const want = sleepLabel();
    if ($("sleepValue").textContent !== want) $("sleepValue").textContent = want;
    audio.volume = left < 8 ? Math.max(0.05, left / 8) : 1;
    return;
  }
  audio.pause();
  audio.volume = 1;
  sleepUntil = null;
  sleepIdx = 0;
  $("sleep").classList.remove("on");
  $("sleepValue").textContent = SLEEP_OPTIONS[0].label;
  pushSleepDeadline();          // cancel the native backstop too
  toast("Sleep timer finished.");
}


// no window to resize on a phone — this is a plain layout toggle, unlike
// the desktop's pop-out (which also asks pywebview to shrink the window)
$("page").onclick = e => {
  const w = e.target.closest(".w");
  if (!w) return;
  if (w.dataset.note !== undefined) {
    openNotePop({ kind: "edit", idx: +w.dataset.note });
    return;
  }
  playFrom(parseFloat(w.dataset.s));
};

/* Reading away from the playhead used to time out after 3.5 s and snap you
   back. That fought anyone deliberately reading ahead, and now that the bar
   browses rather than seeks, wandering off is a normal thing to be doing
   rather than an accident. Following resumes when you ask for it — the pill
   below is always there to ask with. */
function cpOpenSafe() { return cpOpen; }

/* What time is the reader currently looking at? Read by hit-testing the
   point scrollToTime() aims for, so scrolling back to a spot reports the
   time that would have put it there. A hit test is O(1); binary-searching
   91k word spans by offsetTop on every scroll event is not. */
function timeAtViewTop() {
  const reader = $("reader");
  const r = reader.getBoundingClientRect();
  const y = r.top + r.height * READ_ANCHOR;
  const x = r.left + r.width * 0.5;
  const timeOf = node => {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const w = el && el.closest && el.closest(".w[data-s]");
    return w ? parseFloat(w.dataset.s) : null;
  };
  /* caretRangeFromPoint snaps to the nearest text, which matters because the
     aim point lands in the gap between two paragraphs about as often as it
     lands on a word — elementFromPoint just returns .page there and tells
     you nothing. */
  if (document.caretRangeFromPoint) {
    const t = timeOf(document.caretRangeFromPoint(x, y)?.startContainer);
    if (t !== null) return t;
  }
  // and if even that misses, walk down the page a line at a time
  for (let dy = 0; dy <= 72; dy += 12) {
    for (const fx of [0.5, 0.3, 0.7]) {
      const t = timeOf(document.elementFromPoint(r.left + r.width * fx, y + dy));
      if (t !== null) return t;
    }
  }
  return null;
}

/* Scrolling is looking, and the thumb is where you are looking — so the bar
   has to come with the page. Coalesced onto a frame: scroll fires far more
   often than there are frames to draw, and each pass costs a hit test. */
let barSyncQueued = false;
function syncBarToView() {
  if (barSyncQueued || !book) return;
  barSyncQueued = true;
  /* A beat, not a frame. content-visibility:auto means the paragraphs you
     just scrolled onto are not laid out yet in the same frame as the scroll,
     and a hit test against unlaid-out content finds nothing — which read as
     "the thumb ignores scrolling" until it was measured. The delay doubles
     as the throttle: scroll fires far more often than this needs to run. */
  setTimeout(() => {
    barSyncQueued = false;
    if (!book || follow || cpOpenSafe()) return;
    const t = timeAtViewTop();
    if (t === null) return;
    browseT = clampT(t);
    setBar(browseT);   // never scrollToTime here: that would
         // scroll the page we are reading the position from
  }, 50);
}

/* "The user is scrolling" has to actually mean the user.

   A scroll event on its own is not evidence of one. Coming back to a
   backgrounded Android WebView fires one — from the scroll position being
   restored, or from the window-inset listener re-padding the content — and
   so do rotating the phone and unfolding the Fold. Every one of those used
   to switch following off, and the result reads as the book losing sync:
   frame() goes on lighting the correct word, but setNow() returns before
   the scroll when follow is false, so the highlight is right and the page
   simply never moves. Reported as having to pause and resume to get the
   text back to the voice.

   autoScrollUntil already covers the scrolls this app causes itself. This
   covers the ones nobody caused at all. A real gesture leaves a mark within
   a few hundred milliseconds of the scroll it produces; a fling keeps firing
   touchmove until the finger leaves, and the coast afterwards only has to be
   inside the window for the first event, since following is already off by
   then. A mouse merely crossing the window is not a gesture, which is why
   pointermove only counts with a button held. */
const USER_SCROLL_GRACE = 1200;
let lastUserInput = 0;
const markUserInput = e => {
  if (e.type === "pointermove" && !e.buttons) return;
  lastUserInput = performance.now();
  readerJumpUntil = 0;   // a real gesture takes over from the jump
};
for (const ev of ["pointerdown", "pointermove", "wheel", "keydown", "touchstart", "touchmove"])
  addEventListener(ev, markUserInput, { passive: true, capture: true });

$("reader").addEventListener("scroll", () => {
  // A page that is not on screen cannot have been scrolled by anyone. The
  // reading view collapses it to height:0, which scrolls it; belt and braces
  // alongside the toggle's own autoScrollUntil, and it states the reason.
  if (compact) return;
  const now = performance.now();
  if (now < autoScrollUntil) return;
  if (now - lastUserInput > USER_SCROLL_GRACE) return;
  stopFollowing();
  syncBarToView();
}, { passive: true });

/* Shown whenever the view has drifted off the playhead, playing or paused.
   Paused matters: with the bar browsing, "look somewhere, then get back"
   is the whole gesture, and there would otherwise be no way back. */
/* The pill sits a fixed gap above the transport, whatever height that is.
   It was pinned at a hard-coded offset, which was about right on a desktop
   bar and overlapped the phone's taller one — and stayed put when the phone's
   tray slid up, so the two collided. Measured instead: a ResizeObserver keeps
   it glued through the tray's animation without a timer, and there is no
   number to get wrong on a layout nobody has thought about yet. */
function positionJump() {
  const tp = $("transport"), pill = $("jumpNow");
  if (!tp || !pill) return;
  const h = tp.hidden ? 0 : tp.getBoundingClientRect().height;
  /* With no transport under it — reading mode — 18px is 18px from the
     physical bottom edge, which on a phone is inside the gesture strip (and
     on an iPhone the home indicator): the system takes the press before the
     page ever sees it, and the button reads as slow or dead rather than as
     out of reach. The transport carries --safe-b itself, so the inset is
     only added when there is no transport there to carry it. calc() rather
     than a measured number, so this also holds where the inset is
     env()-derived and JS cannot read it. */
  pill.style.bottom = h ? `${Math.round(h + 18)}px`
                        : "calc(18px + var(--safe-b))";
}
if (window.ResizeObserver) new ResizeObserver(positionJump).observe($("transport"));
window.addEventListener("resize", positionJump);
// ResizeObserver only reports during the rendering steps, which a page
// that is not being drawn does not always run — so the moments the bar
// actually changes height say so explicitly too.
$("transport").addEventListener("transitionend", positionJump);
positionJump();

function showJump(on) {
  const el = $("jumpNow");
  if (!el) return;
  el.classList.toggle("show", !!(on && book));
}

function snapToPlayhead(behavior) {
  if (!book) return;
  follow = true;
  lastWordTop = -1;
  showJump(false);
  browseT = audio.currentTime;
  setBar(browseT);
  if (compact) { renderLyric(audio.currentTime, true); return; }
  /* Realize the target paragraph before measuring it. The return pill is a
     jump, not a tour of the intervening paragraphs. Fullscreen's taller
     viewport skipped the far-jump correction that cancelled the old smooth
     animation in normal mode. Line-by-line following stays smooth. */
  setNow(wordAt(audio.currentTime), true);
  scrollToTime(audio.currentTime, behavior || "instant");
}
/* On Android, the synthetic mouse/focus work after a touch click can
   re-enter the text under this disappearing button. With the transport hidden,
   the phone trace showed thousands of content-visibility paragraphs being laid
   out in one 7.7-second task AFTER our click handler finished. Do not let a
   pointer tap take focus; keep click activation and keyboard focus intact. */
function wirePlayheadSnap() {
  const button = $("jumpNow");
  button.addEventListener("pointerdown", e => {
    if (e.isPrimary && e.button === 0) e.preventDefault();
  });
  button.onclick = () => snapToPlayhead();
}
wirePlayheadSnap();

/* Snap to the voice whenever the page comes back into view.

   Reported twice: leave the Android app, come back, and the text is no
   longer with the audio. The scroll-detector fix stopped `follow` being
   switched off by a phantom scroll, but that only keeps following *armed* —
   the page still does not move until the playhead crosses into the next
   word, and setNow() only scrolls on a change. After a spell in the
   background the right word is already lit, far below the viewport, and
   nothing has changed for it to react to.

   So say it outright rather than infer it. Coming back is a moment where
   you want to be shown where you are, and so is opening a book, and so is
   switching between the reader and the pop-out. Instant, not smooth: after
   a gap the distance is screens, and animating it reads as the page
   crawling. */
/* Coming back to the app, the transport has to agree with the element again.
 *
 * Reported twice, most recently as: leave Spine playing, open Instagram, let
 * a video play, come back — and the app is stuck and not following. Two
 * separate things can be true by then and neither is visible:
 *
 * - **Another app took audio focus, so our element was paused by the
 *   platform.** Nothing in the page asked for that, so `wantPlaying` is
 *   still true and the button still shows the pause glyph over a book that
 *   is not playing. The same class of desync as assigning `audio.src`, which
 *   also pauses and fires no `pause` event — that one is documented at
 *   length; this is the other way in.
 * - **The highlight loop may not have survived.** A hidden WebView gets no
 *   frames, which is expected; a loop that is not ticking *while visible* is
 *   a dead loop, and the text then sits still while the voice carries on.
 *
 * So: kick the loop if it is not running, light the words from wherever the
 * element actually is, and make the button tell the truth. Resuming is
 * attempted once — if the platform refuses, the button says paused rather
 * than pretending. */
function reconcilePlayback() {
  if (!book) return;
  /* One line, into the log, every time the app comes back. With the page's
     console now reaching logcat this is what turns "it was stuck again" into
     a diagnosis: whether the element was paused, whether we thought it should
     be playing, how far in it was, and whether the media had even loaded. */
  try {
    console.log(`[resume] paused=${audio.paused} want=${wantPlaying}` +
      ` t=${audio.currentTime.toFixed(1)} ready=${audio.readyState}` +
      ` err=${audio.error ? audio.error.code : "none"}` +
      ` loopIdleMs=${Math.round(performance.now() - lastFrameAt)}`);
  } catch (e) { /* never let a log line break the recovery */ }
  if (performance.now() - lastFrameAt > 1000) restartFrameLoop(true);
  if (wantPlaying && audio.paused && !audio.error) {
    const p = audio.play();
    if (p && p.catch) p.catch(err => {
      if (err.name === "AbortError" || err.name === "NotSupportedError") return;
      wantPlaying = false;
      syncPlayButton();
    });
  }
  syncPlayButton();
  playUi();
  if (typeof pushMediaState === "function") pushMediaState();
}

let snapReturnTimer = null, lastSnapReturnAt = 0;
function scheduleSnapOnReturn() {
  /* visibilitychange, pageshow and SpineResumed can all fire for one
     return; the snap is the expensive part, so it runs once. */
  if (snapReturnTimer !== null) return;
  if (performance.now() - lastSnapReturnAt < 1000) return;
  snapReturnTimer = setTimeout(() => {
    snapReturnTimer = null;
    lastSnapReturnAt = performance.now();
    snapOnReturn();
  }, 60);
}

function snapOnReturn() {
  if (!book) return;
  const startedAt = performance.now();
  reconcilePlayback();
  if (pmMode !== "normal") {   // 1.1.70 rules: coalesced already; no re-snap, no forced layout while reading
    autoScrollUntil = performance.now() + 2000;
    return;
  }
  const wasFollowing = follow;
  follow = true;
  browseT = audio.currentTime;
  /* Skip the snap when nothing moved. Another app taking audio focus
     pauses the element, so on return the lit word is still the playhead
     word, follow was already on, and the viewport is the one we left.
     Snapping anyway paid ~1,000 class writes and forced layout over
     content-visibility paragraphs to scroll to where we already were —
     the measured multi-second stalls, and the "stopped responding"
     dialog on return. Any real change (word advanced while away,
     browsing, fold/rotate, compact toggle, different book) snaps as
     before. */
  const seen = lastSeenReturn;
  const unchanged = wasFollowing && !compact && nowIdx >= 0 && seen &&
    seen.bookId === book.id && seen.idx === nowIdx &&
    seen.w === innerWidth && seen.h === innerHeight && !seen.compact &&
    wordAt(audio.currentTime) === nowIdx;
  if (!unchanged) snapToPlayhead("instant");
  try {
    console.log(`[resume] snap=${unchanged ? "skipped" : "done"}` +
      ` ms=${Math.round(performance.now() - startedAt)}`);
  } catch (e) { /* never let a log line break the recovery */ }
  /* Longer than a scroll animation needs, because the scroll this has to
     survive is not ours and does not arrive on our schedule. Coming back to
     a backgrounded page restores the scroll position and re-runs the
     viewport listener, and either can fire well after the snap has
     finished — at which point the tap that brought the app forward is still
     fresh enough to look like a gesture. Reported as: leave the app playing,
     come back, and the text no longer follows the voice.

     After the snap, not before: browseTo() sets its own 900ms window, so
     widening it first only got it overwritten a line later. Measured — a
     scroll 900ms after the return still broke following until this moved. */
  autoScrollUntil = performance.now() + 2000;
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) scheduleSnapOnReturn();
});
addEventListener("pageshow", scheduleSnapOnReturn);
/* Android calls this from onResume; visibilitychange never fires there
   because the WebView is never paused. The cover-sync wrapper further
   down wraps this, so it must be assigned before that runs. */
window.SpineResumed = scheduleSnapOnReturn;


function selectDock(view) {
  const dock = $("transport");
  dock.dataset.view = view;
  const next = adjacentDockCard(dock, 1);
  const button = $("dockNext");
  button.title = button.ariaLabel = "Show " + next.getAttribute("aria-label").toLowerCase();
  $("volPop").hidden = true;
  $("volWrap").classList.remove("open");
  $("btnVol").setAttribute("aria-expanded", "false");
  $("placePicker").hidden = true;
  if (view === "timeline") { fitTickLabelsSoon(); drawPlacePins(); }
  positionJump();
}

function drawPlacePins() {
  const lane = $("placePins"), width = lane.clientWidth;
  if (!width || !book?.duration) return;
  const places = (syncInfo.places || []).filter(p => p.bid === book.id && inTimeline(p.pos)).sort((a,b) => a.pos-b.pos);
  const groups = [];
  for (const place of places) {
    const x = trackPct(place.pos) / 100 * width;
    const last = groups.at(-1);
    if (last && x - last.x < 44) last.places.push(place);
    else groups.push({x, places:[place]});
  }
  lane.replaceChildren();
  const picker = $("placePicker");
  for (const [i, group] of groups.entries()) {
    const positions = group.places.map(place => trackPct(place.pos) / 100 * width);
    const last = positions[positions.length - 1];
    const previous = groups[i - 1]?.places.at(-1);
    const left = Math.max(group.x - 20, previous ? (trackPct(previous.pos) / 100 * width + group.x) / 2 : 0);
    const right = Math.min(last + 20, groups[i + 1] ? (last + groups[i + 1].x) / 2 : width);
    const pin = document.createElement("button");
    pin.className = "place-pin";
    pin.style.left = left + "px";
    pin.style.width = Math.max(1, right - left) + "px";
    group.places.forEach((place, index) => {
      const line = document.createElement("i");
      line.className = place.mine ? "local" : "remote";
      line.style.left = (positions[index] - left) + "px";
      pin.append(line);
    });
    pin.title = group.places.map(p => p.by + " · " + clock(p.pos)).join("\n");
    pin.setAttribute("aria-label", pin.title);
    pin.onclick = () => {
      picker.replaceChildren();
      for (const p of group.places) {
        const go = document.createElement("button");
        go.textContent = p.by + " · " + clock(p.pos) + " · " + syncAgo(p.at) + " →";
        go.setAttribute("aria-label", "Go to " + go.textContent);
        go.onclick = () => { picker.hidden = true; playFrom(p.pos); };
        picker.append(go);
      }
      picker.hidden = false;
      picker.firstChild.focus();
    };
    lane.append(pin);
  }
}

function adjacentDockCard(dock, direction) {
  const cards = [...dock.querySelectorAll("[data-card]")];
  const index = cards.findIndex(card => card.dataset.card === dock.dataset.view);
  return cards[(index + direction + cards.length) % cards.length];
}

function wirePlayerDock() {
  const dock = $("transport");
  const advance = direction => selectDock(adjacentDockCard(dock, direction).dataset.card);
  $("dockNext").onclick = () => advance(1);
  let origin = null;
  let suppressTap = false;
  dock.addEventListener("touchstart", e => {
    suppressTap = false;
    origin = e.touches.length === 1 && !e.target.closest("#track,#volPop,input,#placePicker,[contenteditable=true]")
      ? e.touches[0] : null;
  }, {passive:true});
  dock.addEventListener("touchend", e => {
    if (!origin) return;
    const dx = e.changedTouches[0].clientX - origin.clientX;
    const dy = e.changedTouches[0].clientY - origin.clientY;
    origin = null;
    if (Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      suppressTap = true;
      advance(dx < 0 ? 1 : -1);
    }
  }, {passive:true});
  dock.addEventListener("click", e => {
    if (suppressTap && e.detail) {
      suppressTap = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  dock.addEventListener("touchcancel", () => { origin = null; });
  new ResizeObserver(drawPlacePins).observe($("placePins"));
  document.addEventListener("click", e => {
    if (!e.target.closest("#placePicker,#placePins")) $("placePicker").hidden = true;
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !$("placePicker").hidden) {
      $("placePicker").hidden = true;
      $("dockNext").focus();
    }
  });
}
wirePlayerDock();


/* ------------------------------------------------------------ position */

function startSaving() {
  stopSaving();
  saveTimer = setInterval(savePosition, 5000);
}
function stopSaving() { clearInterval(saveTimer); saveTimer = null; }
// Keep consecutive position saves in order even on a slow local backend.
let positionSaveQueue = Promise.resolve();
function savePosition() {
  if (!book) return positionSaveQueue;
  const id = book.id, t = audio.currentTime;
  book.position = t;
  positionSaveQueue = positionSaveQueue.then(() =>
    api(`/api/position/${id}`, { t })
  ).catch(() => ({ error: "Could not save the listening position." }));
  return positionSaveQueue;
}

// Playback never waits for the network. This publishes the actual playhead,
// not the scrolled-to text, and does not invoke manual sync's jump-to-device UI.
async function syncPlaybackPosition() {
  if (!book || pendingStart !== null || audio.error) return;
  try {
    const saved = await savePosition();
    if (saved && saved.error) return;
    // A quick pause can beat the initial status request when the app opens.
    if (!syncInfo.code) await refreshSync();
    await quietSync();
  } catch (e) { /* keep playback usable offline; the next pause tries again */ }
}
window.addEventListener("beforeunload", savePosition);

/* Tap sets the bookmark here; hold half a second and you go to it. One
   button for both because they are the same thought — "the place I want to
   come back to" — and the tray has no room for a second one. */
const BM_HOLD_MS = 500;
let bmHoldTimer = null, bmJumped = false;

/* A bookmark and a note are points in time. On the timeline they are marks;
   in the text they were nothing at all — so a note that happened to cover no
   word left no trace on the page, and the bookmark was invisible while
   reading. Both get a thin caret sitting between the words where they fall.

   Rebuilt rather than moved, because the page is rebuilt whenever the book
   is, and there are only ever a handful of these. */
/* Half the width of a space, in the reading face at its current size.

   The caret is inserted between two word spans, and each span carries its
   own leading space — so its origin is the left edge of the gap, not the
   middle of it, and the bar lands hard against the word before. Nudging it
   by half a space centres it. Measured rather than guessed at: the figure
   depends on the typeface and the size, both of which change between the
   desktop, the phone and the pop-out. */
function halfSpaceNudge(page) {
  const probe = t => {
    const s = document.createElement("span");
    s.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    s.textContent = t;
    page.appendChild(s);
    const w = s.getBoundingClientRect().width;
    s.remove();
    return w;
  };
  // "a a" minus "aa" — a lone space in a hidden span is not reliable
  const space = probe("a a") - probe("aa");
  return space > 0 ? space / 2 - 1 : 0;   // less half the 2px bar
}

function placeCarets() {
  document.querySelectorAll("#page .caret").forEach(el => el.remove());
  if (!book || !pw.el.length) return;
  const page = $("page");
  page.style.setProperty("--caret-nudge", `${halfSpaceNudge(page).toFixed(2)}px`);

  const drop = (t, cls, label) => {
    const i = wordAt(t);
    const el = pw.el[Math.max(0, i)];
    if (!el || !el.parentElement) return;
    const c = document.createElement("span");
    c.className = "caret " + cls;   // the bar itself is drawn in CSS
    c.title = label;
    el.after(c);
  };

  if (book.bookmark != null) drop(book.bookmark, "bm", `Bookmark · ${clock(book.bookmark)}`);

  /* Exactly the notes that light no word, decided by the same test
     renderBook uses — the two drifting apart is what put a bar on top of a
     highlight. A note over a phrase is already visible as the phrase. */
  (book.notes || []).forEach(n => {
    if (!(n.e > n.s)) drop(n.s, "nt", n.text || "Note");
  });
}

function updateBookmarkUi() {
  const btn = $("btnBookmark"), mark = $("bookMark");
  const at = book && book.bookmark != null ? book.bookmark : null;
  btn.classList.toggle("set", at !== null);
  btn.title = at !== null
    ? `Bookmarked at ${clock(at)} — hold to go there, tap to move it here`
    : "Save a bookmark to resume from later";
  if (!mark) return;
  mark.hidden = at === null || !inTimeline(at);
  if (!mark.hidden && book.duration) mark.style.left = `${trackPct(at)}%`;
}

$("btnBookmark").addEventListener("pointerdown", () => {
  bmJumped = false;
  clearTimeout(bmHoldTimer);
  if (!book || book.bookmark == null) return;
  bmHoldTimer = setTimeout(() => {
    bmJumped = true;                       // so the click that follows is not a set
    haptic("arm");
    playFrom(book.bookmark);
    toast(`Went to your bookmark at ${clock(book.bookmark)}`);
  }, BM_HOLD_MS);
});
["pointerup", "pointercancel", "pointerleave"].forEach(ev =>
  $("btnBookmark").addEventListener(ev, () => clearTimeout(bmHoldTimer)));

$("btnBookmark").onclick = async () => {
  if (bmJumped) { bmJumped = false; return; }   // that press was a jump
  if (!book) return;
  const t = audio.currentTime;
  const r = await api(`/api/bookmark/${book.id}`, { t });
  book.bookmark = r.bookmark;
  updateBookmarkUi();
  placeCarets();
  toast(`Bookmarked at ${clock(t)}`);
};

/* ------------------------------------------------------------ marks */

$("btnMark").onclick = async () => {
  if (!book) return;
  const t = audio.currentTime;
  book.chapters = [...book.chapters, { t, name: "New mark", auto: false }];
  await saveChapters();
  openChapters(t);
  toast(`Marked at ${clock(t)}`);
};

async function saveChapters() {
  const r = await api(`/api/chapters/${book.id}`, { chapters: book.chapters });
  book.chapters = r.chapters;
  buildPages(); drawTicks(); updateSubtitle();
  renderBook(audio.currentTime);
}

/* ------------------------------------------------------------------ notes */

/* Pinned near the top of the screen in CSS (see .note-pop) rather than
   positioned from here. A prior version centred it against whatever
   visualViewport reported as visible, which needed the keyboard to
   actually shrink that value to work — on a real device (Google's
   keyboard) it didn't, and the popover came back still covered, still
   off-centre. Top-anchoring needs no keyboard information at all, so
   there's nothing left to compute per-open. */
function openNotePop(mode) {
  notePopMode = mode;
  const pop = $("notePop"), text = $("notePopText");
  text.value = mode.kind === "edit" ? book.notes[mode.idx].text : "";
  $("notePopDelete").hidden = mode.kind !== "edit";
  pop.hidden = false;
  text.focus();
}
function closeNotePop() { $("notePop").hidden = true; notePopMode = null; }

$("notePopCancel").onclick = closeNotePop;
$("notePopSave").onclick = async () => {
  const txt = $("notePopText").value.trim();
  if (!txt) return closeNotePop();
  const notes = [...book.notes];
  if (notePopMode.kind === "edit") notes[notePopMode.idx] = { ...notes[notePopMode.idx], text: txt };
  else notes.push({ s: notePopMode.s, e: notePopMode.e, text: txt });
  await saveNotes(notes);
  closeNotePop();
};
$("notePopDelete").onclick = async () => {
  const notes = book.notes.filter((_, k) => k !== notePopMode.idx);
  await saveNotes(notes);
  closeNotePop();
};

async function saveNotes(notes) {
  const r = await api(`/api/notes/${book.id}`, { notes });
  book.notes = r.notes;
  renderBook();
  drawTicks();
  markTheirs();
}

function noteFromCurrentSelection() {
  if (compact || !$("notePop").hidden) return;
  const picked = selectedWordRange();
  if (!picked) return;
  window.getSelection()?.removeAllRanges();
  openNotePop({ kind: "new", ...picked });
}

$("page").addEventListener("mouseup", noteFromCurrentSelection);

/* A mouse reports mouseup at the exact moment a selection finishes, but a
   touch does not: dragging the little handles that adjust a touch
   selection fires selectionchange with no mouseup, no touchend and no
   pointerup at all on some combination of iOS Safari and Android Chrome —
   documented independently by multiple people trying to solve exactly
   this, not a guess. selectionchange is the one event both agree on, so
   this is the actual mobile equivalent of the listener above, not
   decoration alongside it — without it, selecting a phrase by touch and
   letting go does nothing until you separately remember the note button.

   Debounced because selectionchange fires on every pixel of the drag, and
   gated on a finger still being down so it cannot fire the popover open
   while a handle is mid-drag under the thumb — it only acts once the
   selection has actually stopped changing. */
let selDebounce = null, selPointerDown = false;
$("page").addEventListener("pointerdown", () => { selPointerDown = true; }, { passive: true });
addEventListener("pointerup", () => {
  selPointerDown = false;
  clearTimeout(selDebounce);
  noteFromCurrentSelection();
}, { passive: true });
document.addEventListener("selectionchange", () => {
  if (compact) return;
  clearTimeout(selDebounce);
  selDebounce = setTimeout(() => { if (!selPointerDown) noteFromCurrentSelection(); }, 300);
});

/* Note what you selected, or note where you are.

   Selecting words and then reaching for the button is the obvious way to
   make a note about a phrase, and it used to be ignored — the button always
   took the whole sentence being spoken, so a note meant to sit on one word
   lit up a paragraph. A selection wins; failing that it marks the word
   actually being read, not the sentence around it. */
$("btnNoteHere").onclick = () => {
  if (!book) return;
  const picked = selectedWordRange();
  if (picked) return openNotePop({ kind: "new", ...picked });
  const w = pw.el[nowIdx];
  const s = w ? parseFloat(w.dataset.s) : audio.currentTime;
  const e = w ? parseFloat(w.dataset.e) : audio.currentTime;
  openNotePop({ kind: "new", s, e });
};

/* The words the reader has selected, as a time range — or null. Shared by
   the button and the popover that appears on releasing a selection. */
function selectedWordRange() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const page = $("page");
  if (!page.contains(range.commonAncestorContainer)) return null;

  // A selection dragged through text puts its ends inside word spans, and
  // this is all it takes.
  const edge = n => n && (n.nodeType === 1 ? n : n.parentElement)?.closest?.(".w[data-s]");
  let first = edge(range.startContainer);
  let last = edge(range.endContainer);

  /* But a double-click, a triple-click, or select-all put the boundary
     *between* elements instead, where there is no word to find — and the
     note then silently fell back to whatever was playing. Ask the range
     which words it actually touches.

     Scoped to the paragraphs it crosses, not the page: the whole book is
     91k word spans in one element, and asking each of them would be a
     visible pause on a selection. */
  if (!first || !last) {
    const segs = [...page.children].filter(sg => range.intersectsNode(sg));
    const words = segs.flatMap(sg => [...sg.querySelectorAll(".w[data-s]")])
                      .filter(w => range.intersectsNode(w));
    if (!words.length) return null;
    first = first || words[0];
    last = last || words[words.length - 1];
  }

  const s = parseFloat(first.dataset.s), e = parseFloat(last.dataset.e);
  return e > s ? { s, e } : null;
}

/* ------------------------------------------------------------ drawers */

const drawer = $("drawer"), scrim = $("scrim");
function openDrawer(title) {
  /* Pressing the segment you are already on closes it. The drawer no longer
     dims the page, so it can sit open while you read — which makes "press it
     again to put it away" the obvious gesture, and there is nothing else to
     hit now the scrim has gone. */
  if (drawer.classList.contains("open") && $("drawerTitle").textContent === title) {
    closeDrawer();
    return false;
  }
  measureBar();           // the drawer's top is read from it, now
  $("drawerTitle").textContent = title;
  paintSeg(title);
  $("drawerBody").classList.remove("lib");
  document.querySelectorAll(".status-menu").forEach(m => m.remove());
  drawer.classList.add("open");
  /* No scrim. It dimmed the page and — the part that actually mattered —
     took every pointer event over it, so with the drawer open the segments
     that opened it were dead: you could not move from Chapters to Notes
     without shutting it first. The panel floats instead, and closing on a
     click outside is done by asking where the click landed. */
  return true;
}

/* Outside the panel closes it — but the bar does not count as outside.
   Pressing another segment has to switch drawers rather than shut the one you
   are in, which was the whole reason for taking the scrim away. Also skipped
   while a drag is carrying a book about, since a drop lands wherever it
   lands. */
document.addEventListener("pointerdown", e => {
  if (!drawer.classList.contains("open")) return;
  if (e.target.closest(".drawer, .bar, .status-menu, .note-pop, #dropveil")) return;
  closeDrawer();
}, true);

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && drawer.classList.contains("open")) closeDrawer();
});
function closeDrawer() {
  drawer.classList.remove("open");
  scrim.classList.remove("open");   // nothing opens it now; belt and braces
  paintSeg(null);          // nowhere selected once the drawer is shut
}
$("drawerClose").onclick = closeDrawer;
scrim.onclick = closeDrawer;

/* One overflow menu for every drawer row, in the status-menu's clothes:
   fixed against its button so drawer scrolling cannot strand it, flipped
   above when there is no room below, dismissed by the next click anywhere
   else. An item with armLabel is destructive: the first press arms it
   ("Sure? Delete", red), the second does it — the same two-press rule as
   removing a book. keepOpen items (a progress label to watch) stay up. */
function openRowMenu(anchor, items) {
  closeStatusMenu();
  const menu = document.createElement("div");
  menu.className = "status-menu row-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = items.map((it, i) =>
    `<button class="status-opt${it.danger ? " danger" : ""}" data-i="${i}"
             role="menuitem">${esc(it.label)}</button>`).join("");
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.getBoundingClientRect().width;
  const mh = menu.getBoundingClientRect().height;
  menu.style.left = `${Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8))}px`;
  menu.style.top = (r.bottom + mh + 8 < innerHeight)
    ? `${Math.max(8, r.bottom + 4)}px` : `${Math.max(8, r.top - mh - 4)}px`;
  menu.onclick = e => e.stopPropagation();
  menu.querySelectorAll("[data-i]").forEach(btn => btn.onclick = e => {
    e.stopPropagation();
    const it = items[+btn.dataset.i];
    if (it.armLabel && !btn.dataset.armed) {
      btn.dataset.armed = "1";
      btn.textContent = it.armLabel;
      btn.classList.add("armed");
      return;
    }
    if (!it.keepOpen) closeStatusMenu();
    it.onClick(btn);
  });
  setTimeout(() => document.addEventListener("click", closeStatusMenu,
    { once: true }), 0);
  return menu;
}

function openStatusMenu(anchor, id) {
  closeStatusMenu();
  const cur = (libraryItems.find(b => b.id === id) || {}).status || "";
  const menu = document.createElement("div");
  menu.className = "status-menu";
  menu.innerHTML = STATUSES.map(([v, label]) =>
    `<button class="status-opt${v === cur ? " on" : ""}${v ? " s-" + v : ""}" data-v="${v}">${label}</button>`
  ).join("");
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const h = menu.getBoundingClientRect().height;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.getBoundingClientRect().width - 8))}px`;
  menu.style.top = (r.bottom + h + 8 < innerHeight) ? `${r.bottom + 4}px` : `${r.top - h - 4}px`;
  menu.querySelectorAll("[data-v]").forEach(opt => opt.onclick = async ev => {
    ev.stopPropagation();
    const want = opt.dataset.v;
    closeStatusMenu();
    if (want === cur) return;
    const res = await api(`/api/status/${id}`, { status: want });
    const item = libraryItems.find(b => b.id === id);
    if (item) item.status = res.status;
    renderLibrary();
  });
  setTimeout(() => document.addEventListener("click", closeStatusMenu,
    { once: true }), 0);
}

$("btnChapters").onclick = () => openChapters();

/* 1.1.71: one container, title + start time, nothing else. The current
   chapter is the pill — blue dot, semibold title, blue start time, one
   slim progress line — and is scrolled into view on open. Rename, the
   timeline eye and delete live behind the row's quiet "···" (also on
   right-click / long-press), so touch is never stranded behind hover.
   Own marks are plain rows: red now means destructive only. */
function openChapters(focusT, opts = {}) {
  if (!book) return toast("Import a book first.");
  const body = $("drawerBody");
  const rerender = opts.rerender && drawer.classList.contains("open")
    && $("drawerTitle").textContent === "Chapters";
  if (!rerender && !openDrawer("Chapters")) return;
  const keepScroll = opts.scrollTop;

  const t = pendingStart ?? audio.currentTime;
  const cur = book.chapters.length && t >= book.chapters[0].t - 0.01
    ? chapterAt(t) : -1;

  if (!book.chapters.length) {
    body.innerHTML = `<div class="card"><p class="hint-card">No chapters yet.
      Use <b>Mark here</b> in the player to add your own.</p></div>`;
    return;
  }

  body.innerHTML = `<div class="card chapters-card">` +
    book.chapters.map((c, k) => {
      const on = k === cur;
      let progress = "";
      if (on) {
        const end = book.chapters[k + 1]?.t ?? book.duration ?? c.t;
        const pct = end > c.t
          ? Math.max(0, Math.min(100, (t - c.t) / (end - c.t) * 100)) : 0;
        progress = `<div class="ch-progress"><i style="width:${pct.toFixed(1)}%"></i></div>`;
      }
      return `
      <div class="row ch-row${on ? " on" : ""}${c.auto ? "" : " mine"}" data-k="${k}">
        ${on ? `<span class="now-dot" aria-hidden="true"></span>` : ""}
        <div class="row-main">
          <span class="row-n" data-k="${k}">${esc(c.name)}</span>${progress}
        </div>
        <span class="ch-time">${clock(c.t)}</span>
        <button class="row-more" data-ch-more="${k}" aria-haspopup="menu"
                aria-label="Chapter actions">···</button>
      </div>`;
    }).join("") + `</div>`;

  const startRename = n => {
    n.contentEditable = "true";
    n.focus();
    document.getSelection().selectAllChildren(n);
  };

  body.querySelectorAll(".ch-row").forEach(row => {
    const k = +row.dataset.k;
    row.onclick = e => {
      if (e.target.closest("button, [contenteditable='true']")) return;
      playFrom(book.chapters[k].t);
    };
    row.oncontextmenu = e => {
      if (e.target.closest("[contenteditable='true']")) return;
      e.preventDefault();
      openChapterMenu(row, k);
    };
  });

  function openChapterMenu(anchor, k) {
    const c = book.chapters[k];
    if (!c) return;
    const onTimeline = !/^(start|end)$/i.test(c.name);
    const items = [
      { label: "Rename", onClick: () => {
          const n = body.querySelector(`.row-n[data-k="${k}"]`);
          if (n) startRename(n);
        } },
    ];
    if (onTimeline) items.push({
      label: hiddenChapters.has(c.t) ? "Show on timeline" : "Hide on timeline",
      onClick: () => {
        if (hiddenChapters.has(c.t)) hiddenChapters.delete(c.t);
        else hiddenChapters.add(c.t);
        drawTicks();
      },
    });
    items.push({
      label: "Delete chapter", danger: true, armLabel: "Sure? Delete",
      onClick: async () => {
        book.chapters.splice(k, 1);
        await saveChapters();
        openChapters(undefined, { rerender: true, scrollTop: body.scrollTop });
      },
    });
    openRowMenu(anchor, items);
  }

  body.querySelectorAll("[data-ch-more]").forEach(b => b.onclick = e => {
    e.stopPropagation();
    openChapterMenu(b, +b.dataset.chMore);
  });

  body.querySelectorAll(".row-n").forEach(n => {
    n.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); n.blur(); } };
    n.onblur = async () => {
      if (n.contentEditable !== "true") return;
      n.contentEditable = "false";
      const name = n.textContent.trim();
      if (name && name !== book.chapters[+n.dataset.k].name) {
        book.chapters[+n.dataset.k].name = name;
        await saveChapters();
      }
      openChapters(undefined, { rerender: true, scrollTop: body.scrollTop });
    };
  });

  if (keepScroll !== undefined) {
    body.scrollTop = keepScroll;
  } else if (cur >= 0) {
    const row = body.querySelector(`.ch-row[data-k="${cur}"]`);
    if (row) requestAnimationFrame(() =>
      row.scrollIntoView({ block: "center" }));
  }

  if (focusT !== undefined) {
    const k = book.chapters.findIndex(c => Math.abs(c.t - focusT) < 0.5);
    const n = body.querySelector(`.row-n[data-k="${k}"]`);
    if (n) startRename(n);
  }
}

$("btnNotes").onclick = () => openNotes();

/* 1.1.71: quote + time in one container, the same row shape as Chapters.
   Tap jumps there; the eye and delete live behind "···" (and right-click /
   long-press), delete armed on the second press. */
function openNotes(opts = {}) {
  if (!book) return toast("Import a book first.");
  const body = $("drawerBody");
  const rerender = opts.rerender && drawer.classList.contains("open")
    && $("drawerTitle").textContent === "Notes";
  if (!rerender && !openDrawer("Notes")) return;
  if (!book.notes.length) {
    body.innerHTML = `<div class="card"><p class="hint-card">Nothing marked
      yet. Select text in the reader — or use the notebook button in reading
      mode — to add one.</p></div>`;
    return;
  }
  body.innerHTML = `<div class="card">` + book.notes.map((n, k) => `
    <div class="row note-row" data-k="${k}">
      <div class="row-main"><span class="row-n note-title">${esc(n.text)}</span></div>
      <span class="ch-time">${clock(n.s)}</span>
      <button class="row-more" data-note-more="${k}" aria-haspopup="menu"
              aria-label="Note actions">···</button>
    </div>`).join("") + `</div>`;

  function openNoteMenu(anchor, k) {
    const n = book.notes[k];
    if (!n) return;
    openRowMenu(anchor, [
      { label: hiddenNotes.has(n.s) ? "Show on timeline" : "Hide on timeline",
        onClick: () => {
          if (hiddenNotes.has(n.s)) hiddenNotes.delete(n.s);
          else hiddenNotes.add(n.s);
          drawTicks();
        } },
      { label: "Delete note", danger: true, armLabel: "Sure? Delete",
        onClick: async () => {
          const notes = book.notes.filter((_, i) => i !== k);
          await saveNotes(notes);
          openNotes({ rerender: true, scrollTop: body.scrollTop });
        } },
    ]);
  }

  body.querySelectorAll(".note-row").forEach(row => {
    const k = +row.dataset.k;
    row.onclick = e => {
      if (e.target.closest("button")) return;
      playFrom(book.notes[k].s);
      closeDrawer();
    };
    row.oncontextmenu = e => {
      e.preventDefault();
      openNoteMenu(row, k);
    };
  });
  body.querySelectorAll("[data-note-more]").forEach(b => b.onclick = e => {
    e.stopPropagation();
    openNoteMenu(b, +b.dataset.noteMore);
  });
  if (opts.scrollTop !== undefined) body.scrollTop = opts.scrollTop;
}

/* ---------------------------------------------------------------- library */

/* Series that are folded shut. Kept in localStorage rather than in the book
   files: it is a per-device viewing preference, not a fact about the book, and
   it has no business travelling inside a phone bundle. */
const SERIES_SHUT = "spine.shutSeries";
const shutSeries = () => new Set(JSON.parse(localStorage.getItem(SERIES_SHUT) || "[]"));
const setShut = set => localStorage.setItem(SERIES_SHUT, JSON.stringify([...set]));

/* How the shelf is sorted, and — when it is sorted by hand — the order it was
   put in. Both live in localStorage for the same reason the folded-shut set
   above does: this is how you like looking at your own shelf on this device.
   Deliberately not in the book files, so nothing new travels in a bundle and
   this device's arrangement stays this device's. */
const LIB_SORT = "spine.libSort";
const LIB_ORDER = "spine.bookOrder";
const libSort = () => localStorage.getItem(LIB_SORT) || "recent";
/* The sort control is a segmented track now, not a <select>: painting
   it is toggling .on, wherever the change came from (a press, or a
   drag switching the shelf to by-hand). */
function paintLibSort() {
  document.querySelectorAll("#libSort [data-sort]").forEach(b => {
    const on = b.dataset.sort === libSort();
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", on);
  });
}
const setLibSort = m => localStorage.setItem(LIB_SORT, m);
const libOrder = () => {
  try {
    const ids = JSON.parse(localStorage.getItem(LIB_ORDER) || "[]");
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
  } catch (e) { return []; }
};
const setLibOrder = ids => localStorage.setItem(LIB_ORDER, JSON.stringify(ids));

/* /api/library already arrives most-recently-played first, so "recent" is
   simply the order it came in and needs no work. */
function sortLibrary(items) {
  const mode = libSort();
  if (mode === "title")
    // numeric so "Book 2" sorts before "Book 10" rather than after it
    return [...items].sort((a, b) => (a.title || "").localeCompare(
      b.title || "", undefined, { numeric: true, sensitivity: "base" }));
  if (mode === "manual") {
    const at = new Map(libOrder().map((id, i) => [id, i]));
    return [...items].sort((a, b) =>
      (at.get(a.id) ?? at.size) - (at.get(b.id) ?? at.size));
  }
  return items;
}

let libraryItems = [];
let libraryQuery = "";
let dragBookId = null;       // the book a *mouse* is dragging, if any

/* A book being carried by a finger. Declared here, above renderLibrary, so
   the guard that drops a carried row when the list re-renders has real
   bindings to read. See "picking a book up with a finger" below. */
let rdRow = null;            // the row being carried, once the hold has armed
let rdArm = null;            // the row a finger is resting on, before it arms
let rdPointer = null;
let rdTimer = null, rdRaf = 0;
let rdX = 0, rdY = 0;                              // last finger position
let rdFromX = 0, rdFromY = 0, rdFromScroll = 0;    // where the gesture began
let rdMinDy = 0, rdMaxDy = 0;                      // how far it may be carried
let rdTarget = null;         // where it would land right now
let rdMark = "";             // ...as a string, so a tick only fires on a change
let rdEndedAt = 0;           // a lift must not also read as a tap on the row
let rdWasDraggable = false;

/* Where you are with a book. "Start" used to live in this slot; clicking the
   row already starts from the beginning of what you have not heard, so the
   button was spending a thumb's width saying something the row already said.

   Unlabelled reads "Status" in the same grey as its neighbours — a book you
   have not filed is the ordinary case and should not shout. Completed is the
   only one that gets a colour, because it is the only one you scan a shelf
   looking for. */
const STATUSES = [
  ["reading",   "Reading"],
  ["paused",    "Paused"],
  ["completed", "Completed"],
  ["dropped",   "Dropped"],
  ["",          "No status"],
];
const statusLabel = s => (STATUSES.find(x => x[0] === s) || ["", "Status"])[1];

const closeStatusMenu = () =>
  document.querySelectorAll(".status-menu").forEach(m => m.remove());

/* The cover thumb: real art when the cover sync has some (filled in after
   render, see fillLibCovers), a neutral mark until then — the book number
   when the title carries one, else its first letter. No coloured
   gradients; monochrome until the art itself arrives. */
const coverMark = b => {
  const m = /(?:book|vol\.?|#)\s*(\d{1,3})\b/i.exec(b.title || "");
  if (m) return m[1].padStart(2, "0");
  const letter = /[A-Za-z0-9]/.exec((b.title || "").replace(/^(the|a|an)\s+/i, ""));
  return letter ? letter[0].toUpperCase() : "·";
};

/* One quiet line: time left, Finished, or Not started. Position-of-duration
   and chapter counts are gone — they said the same thing twice. */
function libQuietLine(b) {
  if (b.missing) return "Audio missing";
  const dur = +b.duration || 0, pos = +b.position || 0;
  if (b.status === "completed" || (dur && dur - pos <= 10 && pos > 30))
    return "Finished";
  if (pos <= 30) return "Not started";
  const left = Math.max(0, dur - pos);
  if (left >= 3600) return `${Math.floor(left / 3600)}h ${Math.floor(left % 3600 / 60)}m left`;
  return `${Math.max(1, Math.ceil(left / 60))} min left`;
}

const libInProgress = b => !b.missing && b.status !== "completed"
  && +b.duration > 0 && +b.position > 30 && +b.duration - +b.position > 10;

function libRowHtml(b) {
  const on = book && book.id === b.id;
  const pct = libInProgress(b)
    ? Math.max(1.5, Math.min(100, b.position / b.duration * 100)) : 0;
  return `
      <div class="row lib-row book${on ? " on" : ""}" data-open="${b.id}">
        <span class="grip" title="Drag to reorder" aria-hidden="true"
              ><span></span><span></span><span></span
              ><span></span><span></span><span></span></span>
        <span class="cover" data-cover="${b.id}" aria-hidden="true"
              ><span class="cover-ph">${esc(coverMark(b))}</span
              ><img alt="" hidden></span>
        <div class="row-main">
          <span class="row-n">${esc(b.title)}</span>
          <span class="row-sub lib-quiet">${libQuietLine(b)}</span>
          ${pct ? `<div class="lib-progress"><i style="width:${pct.toFixed(1)}%"></i></div>` : ""}
        </div>
        <button class="book-more" data-more="${b.id}" aria-haspopup="menu"
                aria-label="More actions for this book"
                title="More actions">···</button>
        <!-- Two presses: this one arms ("Sure?", red), the next removes.
             The overflow carries everything else the row used to spell out
             in chips — status, last time, bookmark, send, series. -->
        <button class="row-drop icon-btn" data-del-book="${b.id}"
                title="Remove from the library"
                aria-label="Remove from the library">${MINUS_ICON}</button>
      </div>`;
}

/* Real cover art, read once per book per session and cached; the cache is
   dropped for a book whose cover changes (see SpineCoverChanged). */
const libCoverCache = new Map();
function fillLibCovers() {
  document.querySelectorAll("#libList [data-cover]").forEach(el => {
    const id = el.dataset.cover;
    const show = data => {
      if (!data || !el.isConnected) return;
      const img = el.querySelector("img");
      img.src = "data:image/jpeg;base64," + data;
      img.hidden = false;
      el.querySelector(".cover-ph").hidden = true;
    };
    if (libCoverCache.has(id)) return show(libCoverCache.get(id));
    if (typeof readBookCover !== "function") return;
    readBookCover(id).then(cover => {
      libCoverCache.set(id, cover?.data || "");
      show(cover?.data || "");
    }).catch(() => libCoverCache.set(id, ""));
  });
}

function shelfGroups(items) {
  const groups = [];
  const bySeries = new Map();
  for (const b of items) {
    if (!b.series) { groups.push({ solo: b }); continue; }
    let g = bySeries.get(b.series);
    if (!g) { g = { series: b.series, books: [] }; bySeries.set(b.series, g); groups.push(g); }
    g.books.push(b);
  }
  return groups;
}

function rememberUnplacedBooks() {
  const saved = libOrder();
  const known = new Set(saved);
  const added = libraryItems.filter(b => !known.has(b.id)).map(b => b.id);
  if (added.length) setLibOrder([...saved, ...added]);
}

function renderLibrary() {
  cancelLibraryClick();
  closeStatusMenu();
  // A re-render replaces the very row a finger is holding. Let go of it first.
  if (rdRow || rdArm) rdReset();
  const q = libraryQuery.trim().toLowerCase();
  const match = b => !q || (b.title || "").toLowerCase().includes(q)
                        || (b.series || "").toLowerCase().includes(q);
  /* Sorted before grouping, deliberately: the groups are built by walking
     this list in order, so a series ends up sitting wherever its first book
     landed and the whole thing follows from one sort. */
  if (libSort() === "manual") rememberUnplacedBooks();
  const items = sortLibrary(libraryItems).filter(match);

  if (!libraryItems.length) {
    $("libList").innerHTML = `<div class="card"><p class="hint-card">Nothing here yet. Use the Import button (top right) to bring in a Phone bundle exported from Spine on your computer.</p></div>`;
    return;
  }
  if (!items.length) {
    $("libList").innerHTML = `<div class="card"><p class="hint-card">Nothing matches “${esc(libraryQuery)}”.</p></div>`;
    return;
  }

  const groups = shelfGroups(items);

  const shut = shutSeries();
  // A search should show what it found rather than make you open folders.
  const forceOpen = !!q;

  /* Each series is a labelled container; solo books collect under one
     Shelf card, sitting where the first solo book landed. The label is
     just the name — no book/started counts. */
  const shelf = groups.filter(g => g.solo).map(g => g.solo);
  let shelfDone = false;
  $("libList").innerHTML = groups.map(g => {
    if (g.solo) {
      if (shelfDone) return "";
      shelfDone = true;
      return `
      <div class="group">
        <p class="group-label">Shelf</p>
        <div class="card shelf-books">${shelf.map(libRowHtml).join("")}</div>
      </div>`;
    }
    const open = forceOpen || !shut.has(g.series);
    return `
      <div class="group series">
        <button class="group-label series-head${open ? " open" : ""}" data-toggle="${esc(g.series)}"
                aria-expanded="${open}">
          <span class="series-caret">${open ? "▾" : "▸"}</span>
          <span class="series-name">${esc(g.series)}</span>
        </button>
        <div class="card series-books" data-sname="${esc(g.series)}"${open ? "" : " hidden"}>${g.books.map(libRowHtml).join("")}</div>
      </div>`;
  }).join("");

  wireLibrary();
  fillLibCovers();
}

/* The suggestion list a series <input> offers, rebuilt from whatever
   series already exist in the library rather than kept as its own list —
   there's nothing here to fall out of sync with, since it's a name every
   book already carries a copy of. Created once and refreshed in place. */
function refreshSeriesOptions() {
  let list = document.getElementById("seriesOptions");
  if (!list) {
    list = document.createElement("datalist");
    list.id = "seriesOptions";
    document.body.appendChild(list);
  }
  const names = [...new Set(libraryItems.map(b => b.series).filter(Boolean))].sort();
  list.innerHTML = names.map(n => `<option value="${esc(n)}">`).join("");
}

/* ------------------------------------------------- dragging books about

   Two things at once, because they are the same gesture: dropping a book
   between two others reorders the shelf, and dropping it onto a series
   header — or among that series' own books — puts it in that series without
   going near the text field.

   Membership only ever gets *added* this way. Dragging a book out of a
   series and into open space does not clear its series: it stays where it
   belongs and its group moves instead, since a grouped book cannot be shown
   outside its own group. Clearing is what the text field is for, and a drag
   that silently un-filed a book would be a bad way to find that out. */

const clearDropMarks = () => {
  const list = $("libList");
  if (!list) return;          // the drawer has moved on to Chapters or Notes
  list.querySelectorAll(".drop-above,.drop-below,.drop-into")
      .forEach(el => el.classList.remove("drop-above", "drop-below", "drop-into"));
};

/* Where the shelf currently *looks* like it is, as ids. Taken from the whole
   library rather than what is on screen, so a first drag while sorted by
   recency captures that order for everything and only then applies the move
   — and so a drag while a search is filtering the list does not throw away
   the position of everything the filter is hiding. */
function moveBook(id, targetId, after) {
  const visibleOrder = shelfGroups(sortLibrary(libraryItems)).flatMap(g => g.books || [g.solo]);
  const ids = visibleOrder.map(b => b.id).filter(x => x !== id);
  let at = targetId ? ids.indexOf(targetId) : -1;
  if (at < 0) at = ids.length; else if (after) at += 1;
  ids.splice(at, 0, id);
  setLibOrder(ids);
}

/* Commit a drop: the new position, and the series it was dropped into if it
   was dropped into one. Switches the sort to by-hand, because a shelf that
   silently re-sorted itself out from under a drag would make the drag look
   broken. */
let shelfWrites = Promise.resolve();
function dropBook(id, { targetId = null, after = false, series } = {}) {
  shelfWrites = shelfWrites.then(async () => {
    const item = libraryItems.find(b => b.id === id);
    if (!item || targetId === id) return;
    const wasSorted = libSort();
    if (series !== undefined && (item.series || "") !== series) {
      const result = await api("/api/series/" + id, { series });
      if (typeof result?.series !== "string") throw new Error(result?.error || "Could not save the series.");
    }
    // Compute the insertion from the shelf as it looked before changing membership.
    moveBook(id, targetId, after);
    if (series !== undefined) {
      const current = libraryItems.find(b => b.id === id);
      if (current) current.series = series;
    }
    setLibSort("manual");
    if ($("libList")) {
      paintLibSort();
      renderLibrary();
    }
    if (wasSorted !== "manual") toast("Sorted by your order now.");
  }).catch(error => toast(error.message || "Could not save the shelf order."));
  return shelfWrites;
}

/* --- the mouse path: HTML5 drag-and-drop, for a laptop with a pointer --- */
function wireLibraryDrag() {
  const body = $("libList");

  body.querySelectorAll(".lib-row").forEach(row => {
    row.draggable = true;
    row.ondragstart = e => {
      /* Never start a drag out of a field being typed in — the title and the
         series field are both edited in place inside this row. */
      if (e.target.closest("input, [contenteditable='true']")) { e.preventDefault(); return; }
      cancelLibraryClick();
      dragBookId = row.dataset.open;
      /* A named type, never "Files". The window-level veil that catches a
         .spinebook dragged in from the desktop keys off "Files" being
         present, and rearranging a shelf must not raise it. */
      e.dataTransfer.setData("application/x-spine-book", dragBookId);
      e.dataTransfer.effectAllowed = "move";
      row.classList.add("dragging");
    };
    row.ondragend = () => { dragBookId = null; clearDropMarks(); row.classList.remove("dragging"); };

    row.ondragover = e => {
      if (!dragBookId || row.dataset.open === dragBookId) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const below = e.clientY > r.top + r.height / 2;
      clearDropMarks();
      row.classList.add(below ? "drop-below" : "drop-above");
    };
    row.ondrop = e => {
      if (!dragBookId) return;
      e.preventDefault();
      e.stopPropagation();
      if (row.dataset.open === dragBookId) return;
      const r = row.getBoundingClientRect();
      const below = e.clientY > r.top + r.height / 2;
      const id = dragBookId;
      dragBookId = null;
      // dropped among a series' own books, so it joins that series
      const inSeries = row.closest(".series-books");
      dropBook(id, {
        targetId: row.dataset.open, after: below,
        series: inSeries ? inSeries.dataset.sname : "",
      });
    };
  });

  // the header itself: joins the series and goes to the top of it
  body.querySelectorAll(".series-head").forEach(head => {
    head.ondragover = e => {
      if (!dragBookId) return;
      e.preventDefault();
      clearDropMarks();
      head.classList.add("drop-into");
    };
    head.ondrop = e => {
      if (!dragBookId) return;
      e.preventDefault();
      e.stopPropagation();
      const id = dragBookId;
      dragBookId = null;
      const name = head.dataset.toggle;
      const first = sortLibrary(libraryItems).find(b => b.series === name);
      dropBook(id, { targetId: first ? first.id : null, after: false, series: name });
    };
  });

  // past the last row: drop at the end
  body.ondragover = e => { if (dragBookId) e.preventDefault(); };
  body.ondrop = e => {
    if (!dragBookId) return;
    e.preventDefault();
    const id = dragBookId;
    dragBookId = null;
    dropBook(id, { targetId: null, series: "" });
  };
}

/* ------------------------------------------ picking a book up with a finger

   HTML5 drag-and-drop is a mouse gesture. A finger produces no dragstart at
   all, so the shelf above simply is not draggable on a phone. This is the
   same two jobs as one thumb gesture, built the way the chapter picker is:
   press and hold, feel it arm, drag, lift to drop.

   It sits alongside the mouse path rather than replacing it — the same file
   serves a phone and a touchscreen laptop — and the two never meet, because
   this one returns on the first line for a mouse. Everything it commits goes
   through moveBook/dropBook, so there is one idea of what the order is.

   Half a second rather than the chapter picker's full one: on the scrub track
   a *short* hold is a legitimate scrub, so the timer there has to outlast it.
   A press on a library row that is not a tap has no other meaning, and a
   second per book is a long time when you are arranging a shelf. */

const RD_HOLD_MS = 500;   // past a tap, short of a wait
const RD_SLOP = 12;       // px of tremor tolerated before it counts as a scroll
const RD_EDGE = 72;       // this near the top or bottom of the list and it scrolls
const RD_EDGE_PX = 10;    // ...by this much a frame

function rdPlace() {
  if (!rdRow) return;
  /* The scroll delta is in here so the row stays under a still finger while
     the list auto-scrolls beneath it. */
  let dy = (rdY - rdFromY) + ($("drawerBody").scrollTop - rdFromScroll);
  /* Clamped to the list's own bounds, and this is not tidiness. A transformed
     box counts toward a scroller's scrollable overflow, so a row carried past
     the last one makes the drawer scrollable further than the shelf actually
     goes — measured at 2,922px of invented space and 2,903px of scrolling
     into nothing — and the instant the row comes back the browser clamps
     scrollTop and the whole list jumps (384px, measured). With the clamp: no
     extra overflow at all, scrolling stops at the true end, no jump. */
  dy = Math.max(rdMinDy, Math.min(rdMaxDy, dy));
  rdRow.style.transform = `translateY(${dy}px)`;
}

function rdAim() {
  if (!rdRow) return;
  /* .lifting carries pointer-events:none, which is what lets this see the row
     underneath the finger rather than the one being carried. */
  const el = document.elementFromPoint(rdX, rdY);
  const list = $("libList");
  let key = "";
  clearDropMarks();
  rdTarget = null;
  if (el && list && list.contains(el)) {
    const head = el.closest(".series-head");
    const row = el.closest(".lib-row");
    if (head) {
      head.classList.add("drop-into");
      rdTarget = { head: head.dataset.toggle };
      key = "into:" + head.dataset.toggle;
    } else if (row && row !== rdRow) {
      const r = row.getBoundingClientRect();
      const below = rdY > r.top + r.height / 2;
      row.classList.add(below ? "drop-below" : "drop-above");
      const grp = row.closest(".series-books");
      rdTarget = { id: row.dataset.open, after: below, series: grp ? grp.dataset.sname : "" };
      key = row.dataset.open + (below ? "|b" : "|a");
    }
  }
  // one tick per slot crossed, and none for staying put — same as the picker
  if (key !== rdMark) { rdMark = key; if (key) haptic("tick"); }
}

/* Hold near either end of the drawer and it keeps scrolling on its own. Not
   optional, for the same reason the chapter picker's edge repeat is not: a
   shelf of any length does not fit in one thumb-throw, and "carry this book
   to the top" has to mean the top from anywhere.

   scrollTop is assigned directly, which is safe here and would not be on
   .reader — .drawer-body carries no scroll-behavior:smooth. */
function rdEdgeScroll() {
  rdRaf = 0;
  if (!rdRow) return;
  const sc = $("drawerBody"), r = sc.getBoundingClientRect();
  const dir = rdY < r.top + RD_EDGE ? -1 : rdY > r.bottom - RD_EDGE ? 1 : 0;
  if (dir) {
    const was = sc.scrollTop;
    sc.scrollTop = was + dir * RD_EDGE_PX;
    if (sc.scrollTop !== was) { rdPlace(); rdAim(); }
  }
  rdRaf = requestAnimationFrame(rdEdgeScroll);
}

function rdReset() {
  clearTimeout(rdTimer); rdTimer = null;
  cancelAnimationFrame(rdRaf); rdRaf = 0;
  if (rdArm) { rdArm.draggable = rdWasDraggable; rdArm = null; }
  if (rdRow) {
    try { rdRow.releasePointerCapture(rdPointer); } catch (e) { /* finger gone */ }
    rdRow.classList.remove("lifting");
    rdRow.style.transform = "";
    rdRow.draggable = rdWasDraggable;
    rdRow = null;
    rdEndedAt = performance.now();
  }
  rdPointer = null; rdTarget = null; rdMark = "";
  clearDropMarks();
}

function rdLift() {
  cancelLibraryClick();
  const row = rdArm;
  rdTimer = null; rdArm = null;
  if (!row || !row.isConnected) return;
  rdRow = row;
  rdTarget = null; rdMark = "";
  rdFromScroll = $("drawerBody").scrollTop;
  /* Measured before the transform exists, and valid for the whole gesture:
     dy already carries the scroll delta, so these stay true however far the
     list scrolls underneath. */
  const r = row.getBoundingClientRect(), lb = $("libList").getBoundingClientRect();
  rdMinDy = lb.top - r.top;
  rdMaxDy = lb.bottom - r.bottom;
  row.classList.add("lifting");
  /* Touch gives the element that got pointerdown an implicit capture; taking
     it explicitly keeps the moves coming to this row whatever the finger
     passes over, exactly as the chapter picker takes it on #track. */
  try { row.setPointerCapture(rdPointer); } catch (e) { /* finger gone */ }
  haptic("arm");
  rdPlace();
}

function rdDrop() {
  const t = rdTarget, id = rdRow && rdRow.dataset.open;
  rdReset();
  if (!t || !id) return;            // released over nothing: nothing moves
  if (t.head !== undefined) {
    const first = sortLibrary(libraryItems).find(b => b.series === t.head);
    return dropBook(id, { targetId: first ? first.id : null, after: false, series: t.head });
  }
  dropBook(id, { targetId: t.id, after: t.after, series: t.series });
}

function wireLibraryTouchDrag() {
  $("libList").querySelectorAll(".lib-row").forEach(row => {
    row.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse") return;      // a mouse has its own drag
      if (e.isPrimary === false || (e.button !== undefined && e.button !== 0)) return;
      if (rdRow || rdArm) return;                 // one finger at a time
      /* Hold anywhere, including action buttons. After a lift, the drawer
         swallows the click so dropping never opens, sends, or deletes a book.
         An active text editor still belongs to typing. */
      if (e.target.closest("input, textarea, select, [contenteditable='true']")) return;
      /* ...and not while anything in the list is mid-edit. Committing that
         edit re-renders the list out from under the gesture. */
      if ($("libList").querySelector("[contenteditable='true'], .series-btn.editing")) return;
      rdArm = row; rdPointer = e.pointerId;
      rdX = rdFromX = e.clientX; rdY = rdFromY = e.clientY;
      /* Windows Chrome will start its own HTML5 drag from a long press on a
         draggable element, which would fight this one for the same finger.
         Off for the length of this gesture only; a mouse never reaches here. */
      rdWasDraggable = row.draggable;
      row.draggable = false;
      rdTimer = setTimeout(rdLift, RD_HOLD_MS);
    });

    row.addEventListener("pointermove", e => {
      if (e.pointerId !== rdPointer) return;
      rdX = e.clientX; rdY = e.clientY;
      if (!rdRow) {
        // still waiting to arm: real movement means this was a scroll
        if (Math.hypot(rdX - rdFromX, rdY - rdFromY) > RD_SLOP) rdReset();
        return;
      }
      rdPlace();
      rdAim();
      if (!rdRaf) rdRaf = requestAnimationFrame(rdEdgeScroll);
    });

    row.addEventListener("pointerup", e => {
      if (e.pointerId !== rdPointer) return;
      if (rdRow) rdDrop(); else rdReset();
    });
    /* The system took the gesture — a call, a notification, or the browser
       deciding this was a scroll after all. Put it back untouched. */
    row.addEventListener("pointercancel", e => {
      if (e.pointerId !== rdPointer) return;
      rdReset();
    });
  });
}

/* A second tap anywhere on the row body edits its title. Delay opening
   until that tap can arrive; named action buttons keep their own actions. */
let libraryClickTimer = null;
function cancelLibraryClick() {
  clearTimeout(libraryClickTimer);
  libraryClickTimer = null;
}
function renameLibraryBook(row) {
  cancelLibraryClick();
  const el = row.querySelector(".row-n");
  if (!el || el.isContentEditable) return;
  const id = row.dataset.open, cur = el.textContent.trim();
  el.contentEditable = "true";
  el.focus();
  document.getSelection().selectAllChildren(el);
  let done = false;
  const commit = async save => {
    if (done) return;
    done = true;
    el.contentEditable = "false";
    const name = el.textContent.trim().slice(0, 200);
    if (!save || !name || name === cur) { el.textContent = cur; return; }
    try {
      const r = await api('/api/title/' + id, { title: name });
      if (!r.title) throw new Error(r.error || "The title was not saved.");
      const item = libraryItems.find(b => b.id === id);
      if (item) item.title = r.title;
      if (book && book.id === id) $("title").textContent = r.title;
      renderLibrary();
    } catch (e) { el.textContent = cur; toast("Could not rename this book. Try again."); }
  };
  el.onblur = () => commit(true);
  el.onkeydown = e => {
    if (e.key === "Enter") { e.preventDefault(); el.blur(); }
    if (e.key === "Escape") { e.preventDefault(); el.onblur = null; commit(false); }
  };
}
function wireLibraryRowActions() {
  $("libList").querySelectorAll(".lib-row").forEach(row => {
    let lastTap = -Infinity;
    const isControl = target => target.closest("button, input, textarea, select, a, [contenteditable='true']");
    row.addEventListener("pointerdown", cancelLibraryClick);
    row.onclick = e => {
      if (isControl(e.target)) return;
      e.stopPropagation();
      if (rdRow || performance.now() - rdEndedAt < 400) return;
      cancelLibraryClick();
      const now = performance.now();
      if (now - lastTap < 400) {
        lastTap = -Infinity;
        renameLibraryBook(row);
        return;
      }
      lastTap = now;
      libraryClickTimer = setTimeout(() => {
        libraryClickTimer = null;
        if (row.isConnected && !rdRow && !rdArm) loadBook(row.dataset.open);
      }, 400);
    };
    row.ondblclick = e => {
      if (isControl(e.target)) return;
      e.preventDefault(); e.stopPropagation();
      renameLibraryBook(row);
    };
    row.addEventListener("contextmenu", e => {
      if (e.target.closest("input, textarea, [contenteditable='true']")) return;
      e.preventDefault();
      openBookMenu(row, row.querySelector("[data-more]") || row);
    });
  });
}

/* The book overflow: everything the old chip row said, behind "···" —
   plus Rename and Series, which used to hide behind a double-tap and a
   button that no longer renders. Send only where sending exists (the
   phone), Keep only where a kept copy is a thing (the web reader). */
function openBookMenu(row, anchor) {
  const id = row.dataset.open;
  const b = libraryItems.find(x => x.id === id) || {};
  const items = [
    { label: b.status ? `Status · ${statusLabel(b.status)}` : "Status",
      onClick: () => openStatusMenu(anchor, id) },
    { label: "Last time", onClick: () => loadBook(id, "last") },
  ];
  if (b.bookmark != null) items.push({
    label: `Bookmark · ${clock(b.bookmark)}`,
    onClick: () => loadBook(id, "bookmark"),
  });
  if (typeof openSendPanel === "function" && !b.missing) items.push({
    label: "Send", onClick: () => openSendPanel(id),
  });
  if ("kept" in b && typeof SpineLocal !== "undefined") items.push({
    label: b.kept ? "Remove offline copy" : "Keep offline",
    keepOpen: true,
    onClick: async btn => {
      if (b.kept) {
        await SpineLocal.dropCopy(id);
        b.kept = false;
        btn.textContent = "Keep offline";
        return toast("Copy removed. The book and your place are still here.");
      }
      const blob = SpineLocal.heldAudio(id);
      if (!blob) return toast("Open the book first, then keep a copy of it.");
      const room = await SpineLocal.spaceLeft();
      if (room && room.quota && blob.size > room.quota - room.used)
        return toast("Not enough room on this device for a copy.");
      btn.disabled = true;
      try {
        await SpineLocal.askPersist();
        await SpineLocal.keepCopy(id, blob, f => {
          btn.textContent = `Keeping ${Math.round(f * 100)}%`;
        });
        b.kept = true;
        btn.textContent = "Remove offline copy";
        toast("Kept — this book will open on its own next time.");
      } catch (err) {
        btn.textContent = "Keep offline";
        toast("Could not keep a copy: " + ((err && err.message) || "out of room"));
      }
      btn.disabled = false;
    },
  });
  items.push(
    { label: b.series ? `Series · ${b.series}` : "Add to series…",
      onClick: () => editSeriesInRow(row, id) },
    { label: "Rename", onClick: () => renameLibraryBook(row) },
  );
  openRowMenu(anchor, items);
}

/* Series, typed in place inside the row (the editor the old series button
   opened, anchored to the row now that the button lives in the overflow).
   Typing a new name makes a new series; clearing it takes the book out. */
function editSeriesInRow(row, id) {
  if (!row.isConnected || row.querySelector(".series-edit")) return;
  refreshSeriesOptions();
  const cur = (libraryItems.find(b => b.id === id) || {}).series || "";
  const input = document.createElement("input");
  input.className = "series-btn editing series-edit";
  input.setAttribute("list", "seriesOptions");
  input.maxLength = 120;
  input.value = cur;
  input.placeholder = "Series name";
  input.setAttribute("aria-label", "Series name");
  row.querySelector(".row-main").appendChild(input);
  input.focus();
  input.select();
  input.onclick = ev => ev.stopPropagation();
  let done = false;   // change fires on a datalist pick *and* again on blur
  const commit = async save => {
    if (done) return;
    done = true;
    const name = input.value.trim().slice(0, 120);
    if (!save || name === cur) return renderLibrary();
    const r = await api(`/api/series/${id}`, { series: name });
    const item = libraryItems.find(b => b.id === id);
    if (item) item.series = r.series;
    renderLibrary();
  };
  input.onchange = () => commit(true);
  input.onblur = () => commit(true);
  input.onkeydown = ev => {
    if (ev.key === "Enter") { ev.preventDefault(); input.blur(); }
    if (ev.key === "Escape") {
      ev.preventDefault();
      input.onblur = input.onchange = null;
      commit(false);
    }
  };
}

function wireLibrary() {
  const body = $("libList");

  wireLibraryDrag();
  wireLibraryTouchDrag();

  body.querySelectorAll("[data-toggle]").forEach(h => h.onclick = e => {
    e.stopPropagation();
    const name = h.dataset.toggle;
    const set = shutSeries();
    if (set.has(name)) set.delete(name); else set.add(name);
    setShut(set);
    renderLibrary();
  });

  body.querySelectorAll("[data-open-at]").forEach(btn =>
    btn.onclick = e => {
      e.stopPropagation();
      const i = btn.dataset.openAt.indexOf("|");
      loadBook(btn.dataset.openAt.slice(0, i), btn.dataset.openAt.slice(i + 1));
    });
  wireLibraryRowActions();



  /* Keeping a copy. Offered per book rather than done for you: it is
     hundreds of megabytes, and it is the reader's disk. On Safari there are
     no file handles to remember, so this is the only way a book opens on a
     second visit without being handed the file again. */
  body.querySelectorAll("[data-keep]").forEach(btn => btn.onclick = async e => {
    e.stopPropagation();
    const id = btn.dataset.keep;
    if (btn.classList.contains("on")) {
      await SpineLocal.dropCopy(id);
      btn.classList.remove("on");
      btn.textContent = "Keep offline";
      return toast("Copy removed. The book and your place are still here.");
    }
    const blob = SpineLocal.heldAudio(id);
    if (!blob) return toast("Open the book first, then keep a copy of it.");

    const room = await SpineLocal.spaceLeft();
    if (room && room.quota && blob.size > room.quota - room.used)
      return toast("Not enough room on this device for a copy.");

    btn.disabled = true;
    try {
      await SpineLocal.askPersist();
      await SpineLocal.keepCopy(id, blob, f => {
        btn.textContent = `Keeping ${Math.round(f * 100)}%`;
      });
      btn.classList.add("on");
      btn.textContent = "Kept";
      toast("Kept — this book will open on its own next time.");
    } catch (err) {
      btn.textContent = "Keep offline";
      toast("Could not keep a copy: " + ((err && err.message) || "out of room"));
    }
    btn.disabled = false;
  });

  /* No dialog and no separate list of series to maintain by hand. It is
     still a plain text field (typing a new name still makes a new series,
     clearing it still takes the book out), but it is an <input> with a
     native <datalist> of every series already in the library, so putting
     a second book into a series you already made means picking it rather
     than retyping it and risking a typo that quietly splits it into two. */
  refreshSeriesOptions();
  /* A little menu under the button rather than a cycling click: four states
     is too many to cycle through to reach the one you want, and cycling
     hides what the options even are. Built and thrown away per open, and
     positioned fixed against the button so the drawer's own scrolling
     cannot leave it stranded halfway up the list. */
  body.querySelectorAll("[data-more]").forEach(btn => btn.onclick = e => {
    e.stopPropagation();          // the row itself opens the book
    openBookMenu(btn.closest(".lib-row"), btn);
  });
  /* Any status button still rendered anywhere keeps its menu. */
  body.querySelectorAll("[data-status]").forEach(btn => btn.onclick = e => {
    e.stopPropagation();
    openStatusMenu(btn, btn.dataset.status);
  });

  body.querySelectorAll("[data-series]").forEach(btn => btn.onclick = async e => {
    e.stopPropagation();
    const id = btn.dataset.series;
    const cur = (libraryItems.find(b => b.id === id) || {}).series || "";
    const input = document.createElement("input");
    input.className = "row-go series-btn editing";
    input.setAttribute("list", "seriesOptions");
    input.maxLength = 120;
    input.value = cur;
    /* The button stays in the row, holding its own space, and is only made
       invisible — the editor floats over it (see .series-btn.editing).
       Replacing it outright removed its width from a right-aligned row, so
       every other button slid sideways to take up the slack. */
    btn.classList.add("editing-src");
    btn.after(input);
    /* Over the button it replaces, wherever that button happens to sit.
       The editor used to be pinned to the row's right edge, which was only
       ever right because the series button was the last thing before the
       trash; the row is left-aligned now and the trash is the only thing
       out there. offsetLeft is measured against .lib-actions, which is
       position:relative for exactly this. */
    input.style.left = btn.offsetLeft + "px";
    input.focus();
    input.select();
    /* The row's own click opens the book. The button this replaced carried
       the stopPropagation itself, so editing was safe; a fresh <input> has
       no handler, and without this, clicking the field — or its datalist
       arrow — loads the book and shuts the drawer mid-edit. */
    input.onclick = ev => ev.stopPropagation();
    let done = false;   // change fires on a datalist pick *and* again on blur
    const commit = async save => {
      if (done) return;
      done = true;
      const name = input.value.trim().slice(0, 120);
      if (!save || name === cur) return renderLibrary();
      const r = await api(`/api/series/${id}`, { series: name });
      const item = libraryItems.find(b => b.id === id);
      if (item) item.series = r.series;
      renderLibrary();
    };
    // picking from the dropdown is a finished answer, and it fires change
    // rather than blur — without this the pick just sits there looking unsaved
    input.onchange = () => commit(true);
    input.onblur = () => commit(true);
    input.onkeydown = ev => {
      if (ev.key === "Enter") { ev.preventDefault(); input.blur(); }
      if (ev.key === "Escape") {
        ev.preventDefault();
        input.onblur = input.onchange = null;
        commit(false);
      }
    };
  });

  /* One press removes. The two-step "Sure?" was the owner's own call to
     drop — the arming state read as the button not having worked, and the
     button is small, out of the way and only on hover on a desktop.

     Worth knowing what that trades: forget() globs <id>.* and there is no
     undo, so a stray press costs a transcript and whatever GPU hours made
     it. An undo would need forget() to move the files aside rather than
     delete them, which is a backend change and therefore an installer. */
  /* Two presses: the first arms ("Sure?", red — the only red on the
     row), the second removes, and an armed button left alone disarms
     itself. forget() has no undo, so the confirm earns its press. */
  body.querySelectorAll("[data-del-book]").forEach(btn => {
    let disarm = null;
    btn.onclick = async e => {
      e.stopPropagation();
      const id = btn.dataset.delBook;
      if (!btn.classList.contains("danger")) {
        btn.classList.add("danger");
        btn.closest(".lib-row")?.classList.add("armed-remove");
        btn.textContent = "Sure?";
        btn.title = "Tap again to remove";
        clearTimeout(disarm);
        disarm = setTimeout(() => {
          btn.classList.remove("danger");
          btn.closest(".lib-row")?.classList.remove("armed-remove");
          btn.innerHTML = MINUS_ICON;
          btn.title = "Remove from the library";
        }, 3500);
        return;
      }
      clearTimeout(disarm);
      /* Check the answer. This used to be fire-and-forget, so a removal that
         failed took the row off the list and left the book on disk — and the
         only sign was the next time that audio was opened, when it came
         straight back without transcribing. */
      const gone = await api(`/api/forget/${id}`, {});
      if (gone && gone.error) return toast(gone.error);   // the row stays; nothing was removed
      if (book && book.id === id) {      // it was the open one — clear the view
        book = null;
        updateBookCover();
        audio.pause();
        bookAudio?.clear();
        audio.removeAttribute("src");
        audio.load();
        $("page").innerHTML = "";
        $("blank").hidden = false;
        $("transport").hidden = true;
        $("title").textContent = "Spine";
        $("subtitle").textContent = "Nothing open";
      }
      toast("Removed from the library.");
      libraryItems = libraryItems.filter(x => x.id !== id);
      renderLibrary();
    };
  });
}

/* Two listeners on the drawer rather than on the rows, because both have to
   survive the list being re-rendered, and because a non-passive touchmove on
   anything bigger than this would tax scrolling everywhere — the reader in
   particular. #drawerBody outlives every render; only its contents change. */
$("drawerBody").addEventListener("touchmove", e => {
  /* What actually stops the list scrolling under a carried book. touch-action
     cannot: the browser fixes a gesture's scroll behaviour when the finger
     lands, long before the hold arms, and changing it mid-gesture does
     nothing. This works because the finger was still while the timer ran, so
     no scroll has begun and this move is still cancellable. */
  if (rdRow) e.preventDefault();
}, { passive: false });

$("drawerBody").addEventListener("click", e => {
  /* Arm the grab, think better of it, and lift straight up: the touch never
     moved, so the browser fires a click, and the row's own click opens the
     book. Everything else about that gesture was correctly a no-op. */
  if (performance.now() - rdEndedAt < 400) { e.stopPropagation(); e.preventDefault(); }
}, true);

/* Ask for a newer build by hand, from the library foot or Settings.
   The label it was pressed on carries the busy state. */
async function checkForUpdates(labelEl, restore) {
  if (!labelEl || labelEl.dataset.busy) return;
  labelEl.dataset.busy = "1";
  labelEl.textContent = "Checking…";
  let a = null, u = null;
  try { a = await api("/api/about"); } catch (e) { /* older build */ }
  try { u = await api("/api/update/check", {}); } catch (e) { /* older build */ }
  labelEl.textContent = restore;
  delete labelEl.dataset.busy;
  if (!u || u.state === "offline") return toast("Could not reach the update server.");
  if (u.state !== "available")
    return toast(a?.version ? `Spine ${a.version} is the latest.` : "Spine is up to date.");
  offerUpdate(u);
}

$("btnLibrary").onclick = async () => {
  if (!openDrawer("Library")) return;
  // openDrawer only shows the panel — it doesn't touch drawerBody, so without
  // this the previous drawer's content (Chapters, Notes, or a stale Library
  // list) stays on screen for the length of this fetch.
  $("drawerBody").innerHTML = `<p class="hint">Loading…</p>`;
  libraryItems = await api("/api/library");
  $("drawerBody").innerHTML =
    `<label class="lib-find">
       <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" aria-hidden="true">
         <circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
       <input id="libFind" type="search" placeholder="Search library"
              aria-label="Search titles and series" autocomplete="off"></label>
     <div class="lib-sort mini-seg" id="libSort" role="group" aria-label="Sort library">
       <button data-sort="recent">Recent</button>
       <button data-sort="title">Title</button>
       <button data-sort="manual">My order</button>
     </div>
     <div id="libList"></div>`;
  const find = $("libFind");
  find.value = libraryQuery;
  find.oninput = () => { libraryQuery = find.value; renderLibrary(); };
  paintLibSort();
  $("libSort").querySelectorAll("[data-sort]").forEach(btn => btn.onclick = () => {
    const mode = btn.dataset.sort;
    if (mode === "manual" && !libOrder().length)
      setLibOrder(sortLibrary(libraryItems).map(b => b.id));
    setLibSort(mode);
    paintLibSort();
    renderLibrary();
  });
  renderLibrary();

  /* Which build this is, and where it lives. A dev copy and an installed one
     are indistinguishable once open, and launching the wrong one is an easy
     way to spend an afternoon wondering why a fix did not take. */
  try {
    const a = await api("/api/about");
    $("drawerBody").classList.add("lib");
    const foot = document.createElement("p");
    foot.className = "lib-foot";
    /* Two spans, because the line does two jobs: it says which build this is,
       and it is the only way to ask for a newer one. It used to be one muted
       mono line at half opacity — "reference, not a feature" — and nothing in
       it suggested that clicking did anything, which is exactly how it was
       reported. The action says what it does now. */
    foot.innerHTML =
      `<span class="lib-ver"></span><span class="lib-check">Check for updates</span>`;
    foot.querySelector(".lib-ver").textContent = `Spine ${a.version} · ${a.kind}`;
    const check = foot.querySelector(".lib-check");
    foot.title = a.path;
    /* Ask again by hand. The startup read polls for a while now, but a release
       that lands while the app is open still needs a way in, and the one after
       that too. */
    foot.onclick = () => checkForUpdates(check, "Check for updates");
    $("drawerBody").appendChild(foot);
  } catch (e) { /* older build without the endpoint — no footer, no harm */ }
};


/* ------------------------------------------------------------ find */

let findTimer = null;
$("find").oninput = e => {
  clearTimeout(findTimer);
  const q = e.target.value.trim();
  if (q.length < 2) return;
  findTimer = setTimeout(() => runFind(q), 220);
};

function runFind(q) {
  if (!book) return;
  const needle = q.toLowerCase();
  const chapterHits = book.chapters
    .map((c, k) => ({ c, k }))
    .filter(x => x.c.name.toLowerCase().includes(needle))
    .slice(0, 40);
  const textHits = [];
  for (const s of book.segments) {
    const i = s.t.toLowerCase().indexOf(needle);
    if (i < 0) continue;
    textHits.push({ t: s.s, snip: s.t, at: i });
    if (textHits.length >= 150) break;
  }

  openDrawer(`Found ${chapterHits.length + textHits.length}`);
  const mark = (text, at) =>
    esc(text.slice(0, at)) + "<mark>" + esc(text.substr(at, q.length)) +
    "</mark>" + esc(text.slice(at + q.length));

  $("drawerBody").innerHTML =
    (chapterHits.length
      ? `<p class="hint">Chapters</p>` + chapterHits.map(x => `
          <div class="row hit-row" data-t="${x.c.t}">
            <span class="row-t">${clock(x.c.t)}</span>
            <span class="row-n">${esc(x.c.name)}</span>
          </div>`).join("")
      : "") +
    (textHits.length
      ? `<p class="hint">In the text</p>` + textHits.map(h => `
          <div class="row hit-row" data-t="${h.t}">
            <span class="row-t">${clock(h.t)}</span>
            <span class="row-n">${mark(h.snip, h.at)}</span>
          </div>`).join("")
      : `<p class="hint">No match for "${esc(q)}".</p>`);

  $("drawerBody").querySelectorAll("[data-t]").forEach(r =>
    r.onclick = () => { playFrom(parseFloat(r.dataset.t)); closeDrawer(); });
}

/* ------------------------------------------------------------ title */

$("title").ondblclick = () => {
  if (!book) return;
  const h = $("title");
  h.contentEditable = "true"; h.focus();
  document.getSelection().selectAllChildren(h);
};
$("title").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } };
/* Renaming changes the title's width, so the bar has to be re-fitted for the
   same reason loadBook does it. */
$("title").onblur = async e => {
  if (cancellingTitle) return;     // three clicks backing out of the rename
  e.target.contentEditable = "false";
  const t = e.target.textContent.trim();
  if (book && t && t !== book.title) {
    const r = await api(`/api/title/${book.id}`, { title: t });
    book.title = r.title;
  }
  e.target.textContent = book ? book.title : "Spine";
};

/* ------------------------------------------------------------ keys */

document.addEventListener("keydown", e => {
  const typing = /INPUT|TEXTAREA/.test(e.target.tagName) ||
    e.target.isContentEditable;
  if (e.key === "Escape") { closeDrawer(); $("notePop").hidden = true; e.target.blur?.(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === "f") {
    e.preventDefault(); $("find").focus(); return;
  }
  if (typing || !book || e.target.closest("#dockNext,#placePicker,.place-pins")) return;

  if (e.key === " ") { e.preventDefault(); $("playPause").click(); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); $("back30").click(); }
  else if (e.key === "ArrowRight") { e.preventDefault(); $("fwd30").click(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); $("prevCh").click(); }
  else if (e.key === "ArrowDown") { e.preventDefault(); $("nextCh").click(); }
  else if (e.key.toLowerCase() === "m") $("btnMark").click();
  else if (e.key.toLowerCase() === "s") $("speed").click();
});

/* pick up where the last session ended */
(async () => {
  try {
    const items = await api("/api/library");
    const last = Array.isArray(items) ? items.find(b => !b.missing) : null;
    if (last) {
      await loadBook(last.id);
    } else {
      $("blank").hidden = false;
    }
  } catch (e) {
    $("blank").hidden = false;
  }
})();

/* ------------------------------------------------------------ updates */

/* Two paths, the same as the desktop.

   A small one: the interface is served out of filesDir once patched, so new
   files there and a reload is the whole update. ~34 KB, no prompt, nothing
   to confirm.

   A big one: anything Kotlin changed, so the APK itself has to be replaced.
   Android cannot do that quietly — that is a platform rule, not an obstacle
   to route around. The most this can do is fetch the APK and open the
   system installer, which asks you itself. Android relaunches the app once
   you confirm, so there is no restart step to build on that side. */
(async () => {
  /* Ask until there is an answer, not once and never again.
   *
   * The check runs on the other side in a daemon thread, over the network,
   * with a twelve second timeout — so at 2.5s it is routinely still in
   * flight and the state is the "idle" it started as. Reading once meant
   * that whole session went by with no banner, however long the app then
   * stayed open.
   *
   * Caught on a real install rather than reasoned about: the backend was
   * reporting state "available" and version 1.0.42 while the page showed
   * nothing at all, on a machine that had been sitting on 1.0.40 for a day
   * being told it was up to date. Reported exactly that way — "it won't
   * update" — and it was never the updater, only this.
   *
   * Every settled state ends it. Only "idle" — the check has not finished —
   * is worth asking again about. */
  /* Not `&& !document.hidden`. That was here to avoid polling a window nobody
     is looking at, and it is re-tested every pass — so switching to another
     window while Spine starts, which is the ordinary thing to do while a book
     loads, ended the loop after one attempt and no update was ever offered for
     that whole run. Minimised at launch, it never ran at all. Reported as
     "the auto updater hasn't been working for a while: it won't ask me."
     Twelve requests to a loopback endpoint cost nothing; a missed release
     costs a release. */
  for (let i = 0; i < 12; i++) {
    await new Promise(r => setTimeout(r, i ? 2000 : 2500));
    let u;
    try { u = await api("/api/update"); } catch (e) { return; }
    if (!u) return;
    if (u.state === "available") {
      if (sessionStorage.getItem("spine.skipUpdate") === u.version) return;
      offerUpdate(u);
      return;
    }
    if (u.state && u.state !== "idle") return;   // current, or offline
  }
})();

/* And ask again when you come back to it.

   The backend checks once at startup and the poll above only covers the first
   half-minute, so an app left open for a day never learns about a release
   published in the meantime — the other half of "it won't find the latest
   update". Coming back to the window is the cheapest honest moment to re-ask,
   and it is rate-limited so that flicking between windows does not hammer
   GitHub. */
const RECHECK_AFTER = 6 * 60 * 60 * 1000;
let lastChecked = Date.now();
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || Date.now() - lastChecked < RECHECK_AFTER) return;
  lastChecked = Date.now();
  let u = null;
  try { u = await api("/api/update/check", {}); } catch (e) { return; }
  if (!u || u.state !== "available") return;
  if (sessionStorage.getItem("spine.skipUpdate") === u.version) return;
  offerUpdate(u);
});

/* Put the banner up for a release we know about. Split out so the automatic
   check and the "check now" tap on the version line show the same thing — a
   re-check that found something must not be silent just because it was asked
   for by hand. */
function offerUpdate(u) {
  const small = !!u.canPatch;
  $("updateTitle").textContent = `Spine ${u.version} is available`;
  /* notes is a STRING in every manifest ever published, and this said
     .join on it — a TypeError thrown three lines before the panel is
     unhidden, from a call the poll does not wrap in try. So the banner
     never appeared, for any release, on any build, and failed silently
     every time. Reported as "the updater has never worked". */
  $("updateNotes").textContent =
    Array.isArray(u.notes) ? u.notes.join(" · ") : (u.notes || "");
  $("updateGo").textContent = "Update";
  $("update").hidden = false;

  $("updateLater").onclick = () => {
    sessionStorage.setItem("spine.skipUpdate", u.version);
    $("update").hidden = true;
  };

  $("updateGo").onclick = async () => {
    const btn = $("updateGo");
    btn.disabled = true;
    btn.textContent = small ? "Updating…" : "Downloading…";
    const r = await api(small ? "/api/update/web" : "/api/update/apk", {});
    if (r.error) {
      btn.disabled = false;
      btn.textContent = "Update";
      return toast(r.error);
    }
    $("update").hidden = true;
    if (!r.reload) return toast("Follow the prompt to finish installing.");
    // Save where we were first: the reload throws the page away, and the
    // position auto-save only runs every five seconds.
    savePosition();
    btn.textContent = "Restarting…";
    setTimeout(() => location.reload(), 400);
  };
}


/* Makes this openable from a home screen and openable offline. Registered
   last so a browser without it still runs everything above.

   The shell is served cache-first, which is what lets it open with no
   network — and it means the page you are looking at goes on being the old
   one after a release, even once the new worker has quietly installed
   underneath it. Bumping VERSION in sw.js is only half the job: it gets the
   *next* load right and leaves this one stale. That is not a hypothetical,
   it is how the code box appeared to be missing from a site that was
   serving it correctly.

   So: when a new worker takes over, reload once. `controllerchange` fires
   exactly then, and the guard is because a reload that races the handover
   would fire it again. The very first load also fires it — the page starts
   uncontrolled and the fresh worker claims it — and there is nothing stale
   to replace in that case, so it is skipped. */
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  addEventListener("load", () => {
    const wasControlled = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!wasControlled || reloading) return;
      // Never pull the page out from under someone mid-book. A reload would
      // resume from the saved position, but it would still stop the voice
      // in the middle of a sentence for a cosmetic update — and the next
      // time they open it they get the new version regardless.
      if (typeof audio !== "undefined" && audio && !audio.paused) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

/* ---------------------------------------------------- syncing your place
 *
 * A dot in the bar's top-right: verdigris and slowly pulsing when what is
 * here has been sent, oxide and pulsing faster when it has not, red when the
 * record has gone from the service. Tapping it opens the panel; tapping
 * anywhere else closes it.
 *
 * Nothing happens on a timer. Pressing the dot is the whole mechanism, so
 * between presses the service hears nothing at all — see the sync section of
 * app.py for why that was the point.
 */
let syncInfo = { };
let placesRequest = null;
let placesError = "";
let statusRevision = 0;
function updateSyncIndicator() {
  const busy = !!placesRequest || syncBusy;
  const wrap = $("syncWrap");
  if (!wrap || !syncInfo.code) return;
  wrap.className = "sync " + (busy ? "busy" : syncInfo.lost ? "lost" : placesError || syncInfo.dirty ? "dirty" : "ok");
  $("syncLabel").textContent = busy ? "Updating…" : syncInfo.lost ? "Code lost" :
    placesError ? "Retry sync" : syncInfo.dirty ? "Unsynced" : "Synced";
  const when = $("syncPop")?.querySelector(".sync-when");
  if (when) when.innerHTML = syncWhenLine(syncInfo);
  const arrow = $("syncRefresh");
  if (arrow) {
    arrow.classList.toggle("spinning", busy);
    arrow.disabled = busy;
    arrow.setAttribute("aria-busy", String(busy));
    arrow.title = placesError || "Get the latest from your other devices";
  }
}
async function refreshBookPlaces() {
  const current = book?.id;
  $("placePicker").hidden = true;
  if (!syncInfo.code) await refreshSync();
  if (!syncInfo.code || syncInfo.lost || book?.id !== current) return;
  const pairing = syncInfo.code;
  if (placesRequest?.book === current && placesRequest?.pairing === pairing) return;
  const request = {book:current, pairing};
  placesRequest = request;
  placesError = "";
  updateSyncIndicator();
  try {
    const got = await syncApi("/api/sync/peek", {});
    if (placesRequest !== request || book?.id !== current || syncInfo.code !== pairing) return;
    if (!got || got.error || got.lost) {
      if (got?.lost) syncInfo.lost = true;
      throw new Error(got?.error || "Could not refresh saved places.");
    }
    statusRevision++;
    syncInfo.places = got.places || [];
    syncInfo.others = got.others || {};
    syncInfo.shared = got.shared ?? syncInfo.shared;
    noteTheirPlace(syncInfo.others);
    paintSync();
  } catch (error) {
    if (placesRequest === request && book?.id === current && syncInfo.code === pairing)
      placesError = "Could not update places. Tap to retry.";
  } finally {
    if (placesRequest === request) {
      placesRequest = null;
      updateSyncIndicator();
    }
  }
}


function syncWhen(t) {
  if (!t) return "never";
  const d = new Date(t * 1000), now = Date.now() / 1000;
  const mins = Math.round((now - t) / 60);
  const clock = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago, ${clock}`;
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? `today at ${clock}`
                 : `${d.toLocaleDateString()} at ${clock}`;
}

async function refreshSync() {
  const wrap = $("syncWrap");
  if (!wrap) return;
  /* A backend that has no /api/sync yet hides the dot rather than offering a
     button that errors. Android's LocalServer does not serve these routes
     yet; the moment it does, the dot appears with no other change. */
  try {
    const revision = statusRevision;
    const info = await syncApi("/api/sync");
    if (revision !== statusRevision) return;
    syncInfo = info;
    if (!syncInfo || syncInfo.error) throw new Error("no sync here");
  } catch (e) { wrap.hidden = true; return; }
  wrap.hidden = false;
  const state = !syncInfo.code ? "" : syncInfo.lost ? "lost"
              : syncInfo.dirty ? "dirty" : "ok";
  wrap.className = "sync" + (state ? " " + state : "");
  $("syncLabel").textContent = !syncInfo.code ? "Sync"
    : syncInfo.lost ? "Code lost" : syncInfo.dirty ? "Unsynced" : "Synced";
  drawPlacePins();
  updateSyncIndicator();
}

/* The two lines that change while the panel is open. Kept apart from the
   markup because they are written again on their own — re-rendering the
   whole panel after every sync flickers, and wipes whatever is half-typed
   in the name field. */
/* ------------------------------------------- where the other device is

   A sync tells us the reading each other device had when the record was
   read. Marking it in the text answers a question the panel cannot: not
   "when did it last sync" but "where had it got to" — the word itself,
   green, in the page you are reading.

   theirsAt is in seconds, and survives a re-render because renderBook()
   throws every span away: the mark is re-applied rather than remembered. */
const SAME_PLACE = 10;   // seconds; see noteTheirPlace
let theirsAt = null, theirsBy = "";

function theirSlot() {
  return book ? (book.syncSlot || book.id) : null;
}

/* Take the reading for the open book out of whatever a sync (or the dot's
   own state) reported, and mark it. */
function noteTheirPlace(others) {
  const slot = theirSlot();
  const e = slot && others ? others[slot] : null;
  theirsAt = e ? +(e.pos || 0) : null;
  theirsBy = e ? (e.by || "") : "";
  /* Two devices in the same place is the ordinary state after a sync, and
     there is nothing to point at then: a mark sitting under the playhead
     reads as clutter, and "Go there" offering the spot you are already on
     reads as broken. SAME_PLACE is generous on purpose — a few seconds of
     drift between two devices is agreement, not a difference worth a
     control. */
  if (theirsAt != null && book &&
      Math.abs(theirsAt - (+book.position || 0)) < SAME_PLACE) {
    theirsAt = null;
    theirsBy = "";
  }
  markTheirs();
}

/* Where the other device is, on the scrub track.

   The green word only helps if you happen to be looking at that part of the
   book. The track is the only view of the whole thing, so without this there
   was no way to see that they are somewhere else, let alone reach it. Left
   non-interactive like the other two marks — the sync panel's "Go there" is
   the control, and a 6px target would not be one. */
function updateTheirMark() {
  const m = $("theirMark");
  if (!m) return;
  const dur = book && book.duration;
  const show = theirsAt != null && !!dur && inTimeline(theirsAt);
  m.hidden = !show;
  if (show) m.style.left = `${trackPct(theirsAt)}%`;
}

function markTheirs() {
  updateTheirMark();
  document.querySelectorAll(".w.theirs").forEach(w => w.classList.remove("theirs"));
  if (theirsAt == null || !book || compact) return;
  const i = wordAt(theirsAt);
  const el = i >= 0 ? pw.el[i] : null;
  if (!el) return;
  el.classList.add("theirs");
  el.title = theirsBy ? `${theirsBy} is here` : "your other device is here";
}

function syncWhenLine(s) {
  if (s.busy || placesRequest || syncBusy) return "Updating places…";
  if (placesError) return placesError;
  if (s.lost) return "The record is gone from the service.";
  return `Last synced ${esc(syncWhen(s.last))}${s.lastBy ? " by " + esc(s.lastBy) : ""}.`;
}

function syncCountLine(s) {
  if (s.shared === undefined) return "";
  if (!s.shared)
    return "Nothing shared yet — press sync, or check the other device is on this same code.";
  const books = `${s.shared} book${s.shared === 1 ? "" : "s"}`;
  /* The sentence this replaces said "sharing N books with your other
     devices" whether or not any other device had ever written — and the
     owner's record held ten entries, every one of them this machine's, while
     the panel said exactly that for weeks. A record only this device has
     touched now says so, which is the difference between sync being broken
     and the two devices never having been paired at all. */
  return (s.places || []).some(p => !p.mine)
    ? `Sharing ${books} with your other devices.`
    : `Sharing ${books}. No other device has synced with this code yet.`;
}

/* How long ago, short enough to sit at the end of a row. syncWhen() is the
   long form and belongs on the one status line that has the width for it. */
function syncAgo(t) {
  if (!t) return "";
  const s = Math.max(0, Date.now() / 1000 - t);
  /* Terse on purpose. Written out — "2 min ago" — the row overflowed at the
     panel's 296px and the ellipsis ate the age, which is the part you are
     reading the row for: measured as "Dreadgod · Galaxy Z Fold 7 · 2 …". */
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  return new Date(t * 1000).toLocaleDateString();
}

/* Places: every sync leaves one, and you pick which to go to.
 *
 * This replaces a single "Go there" button that could only ever offer the
 * one reading the merge had settled on — so a place the merge declined to
 * adopt, which is exactly the interesting case, had nowhere to appear. The
 * open book's places come first because that is what you are looking at;
 * places in other books follow, and open that book when taken. */
const PLACE_ROWS = 5;

const REFRESH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M20 11a8 8 0 1 0-.9 4.5"/><path d="M20 5.5V11h-5.5"/></svg>`;

function placesHtml(s) {
  const all = s.places || [];
  if (!s.code) return "";
  /* The book you are on, and nothing else — the owner's call, and it is the
     right one: a place is somewhere to carry on reading, and rows for four
     other books are four things to read past. With no book open there is no
     "book you are on", so the recent ones across the library are shown
     instead and each row says which book it belongs to. */
  const rows = (book ? all.filter(p => p.bid === book.id) : all).slice(0, PLACE_ROWS);
  const head = `<div class="places-head">
      <span>${book ? "Places in this book" : "Recent places"}</span>
      <button class="place-refresh${placesRequest || syncBusy ? " spinning" : ""}" id="syncRefresh" ${placesRequest || syncBusy ? "disabled" : ""}
              title="Get the latest from your other devices">${REFRESH_ICON}</button>
    </div>`;
  /* The header stays even with nothing under it, because the refresh lives in
     it: a panel that can only be refreshed once it already has something to
     show is no use to the device that is waiting for the other one. */
  if (!rows.length)
    return `<div class="places-block">${head}
      <p class="places-none">${book ? "Nothing synced for this book yet."
                                    : "Nothing synced yet."}</p></div>`;
  return `<div class="places-block">${head}<div class="places">${rows.map(p => {
    /* The chapter, after the timecode. The desktop names it for every row
       because it holds the whole book; the phone and the web reader only hold
       the open one, so they name that themselves — which is the row you are
       looking at anyway, now that the list is this book only. */
    /* chapterAt() already exists and answers with an *index* — reuse it
       rather than writing a second one that answers with a name and shadows
       it. (It did, and the file stopped parsing, which is the good outcome.)
       It reads `book` directly, so it is only asked about the open book. */
    const ch = p.chapter || (book && p.bid === book.id && (book.chapters || []).length
      ? (book.chapters[chapterAt(p.pos)] || {}).name || "" : "");
    /* Two lines, because one could not hold it. Everything on a single row
       — time, title, device, age — overflowed at the panel's 296px and the
       ellipsis ate the age, which is the half you are reading the row for:
       measured as "Dreadgod · Galaxy Z Fold 7 · 2 …". The time and the age
       now take a line of their own, and only the line that can afford to be
       cut is the one that can be. */
    const sameBook = !!(book && p.bid === book.id);
    const who = [p.by || "somewhere", sameBook ? "" : p.title]
      .filter(Boolean).map(esc).join(" · ");
    /* A place in a book this device does not have is still worth showing —
       it is how you learn the other device is reading something you have not
       brought over — but it cannot be gone to, so it says so rather than
       offering a button that does nothing. */
    const gone = !p.bid;
    return `<button class="place${gone ? " gone" : ""}"${gone ? " disabled" : ""}
              data-bid="${esc(p.bid || "")}" data-pos="${p.pos}"
              title="${gone ? "This book is not on this device." : "Go to " + clock(p.pos)}">
        <span class="place-at">${clock(p.pos)}</span>
        <span class="place-ch">${ch ? "· " + esc(ch) : ""}</span>
        <span class="place-ago">${esc(syncAgo(p.at))}</span>
        <span class="place-by">${who}</span>
      </button>`;
  }).join("")}</div></div>`;
}

/* Which panel this is, rather than what it says: a code appearing or the
   record going missing changes the shape and needs a real redraw. Anything
   else is two lines of text. */
/* Whether there are places at all is a shape change — the block appears and
   disappears with it. Their *contents* are not: paintSync rewrites those in
   place, the same as the two status lines, so a sync that lands while the
   panel is open does not flicker the whole panel. */
const syncShape = s =>
  `${!!s.code}|${!!s.lost}|${(s.places || []).some(p => !p.mine)}`;
let syncDrawn = "";

function paintSync() {
  drawPlacePins();
  updateSyncIndicator();
  const pop = $("syncPop");
  if (!pop || pop.hidden) return;
  if (syncShape(syncInfo) !== syncDrawn) return openSyncPop();
  const w = pop.querySelector(".sync-when");
  if (w) w.innerHTML = syncWhenLine(syncInfo);
  const c = pop.querySelector(".sync-count");
  if (c) c.textContent = syncCountLine(syncInfo);
  const pl = pop.querySelector(".places-block");
  if (pl) pl.outerHTML = placesHtml(syncInfo) || "";
  updateSyncIndicator();
}

function syncPopHtml() {
  const s = syncInfo;
  if (!s.code) return `
    <p class="hint">Keep your place in step across your devices. One code,
      shared between them; nothing is sent until you press this.</p>
    <div class="sync-row two">
      <button class="btn" id="syncNew">Start a code</button>
      <button class="btn ghost" id="syncJoinBtn">I have one</button>
    </div>
    <div id="syncJoinBox" hidden>
      <input id="syncJoinCode" placeholder="6-character code"
             spellcheck="false" autocomplete="off">
      <div class="sync-row"><button class="btn" id="syncJoinGo">Join</button></div>
    </div>`;

  return `
    <!-- The label went into the field. "This device is called" sat above an
         empty box saying the same thing the placeholder can say, and it was
         the first line of the panel — so the panel opened with a sentence
         instead of the thing you came to use. -->
    <input id="syncDevice" value="${esc(s.device || rememberedName())}"
           placeholder="What to call this device"
           maxlength="40" spellcheck="false">
    <p class="sync-when">${syncWhenLine(s)}</p>
    ${s.lost ? "" : `<p class="sync-count">${syncCountLine(s)}</p>`}
    ${s.lost
      ? `<div class="sync-row"><button class="btn" id="syncRebuild">Start a new record</button></div>`
      : `<div class="sync-row two">
           <button class="btn" id="syncGo">Sync now</button>
           <button class="btn ghost" id="syncForget">Forget</button>
         </div>
         <!-- No "Another code". Forget already gets you out, and the empty
              state it drops you into is where joining belongs — so the third
              button earned nothing and broke the row: three of them needed
              272.4px in 272, which is why the last one sat on the panel's
              edge. Two fit, and can be big enough to hit. The box below stays,
              because pasting a code into the name field still opens it. -->
         <div id="syncJoinBox" hidden>
           <input id="syncJoinCode" placeholder="6-character code"
                  spellcheck="false" autocomplete="off">
           <div class="sync-row"><button class="btn" id="syncJoinGo">Join</button></div>
         </div>`}
    <!-- "Your code" and the code are one thing, so they sit tight together
         and the group they form keeps its distance from the buttons above. -->
    <!-- One "Go there" button could only ever offer the single reading the
         merge had settled on. The list offers every recent one, each naming
         the device that left it — which is also the only thing that has ever
         made "is my other device actually here?" answerable. -->
    ${placesHtml(s)}
    <!-- Six characters, and nothing else on show.
         The twenty-six character id is still what identifies the record and
         still what a device stores, but it is no longer displayed: it is not
         something anyone should be reading out or typing, and showing both
         only invited the question of which one to use. The short code lasts
         ten minutes, which is long enough to walk to another device and far
         too short to be worth guessing. -->
    <!-- The code and the time it has left are one line and carry no
         sentence. "Type this on the other device" explained a code sitting
         in a panel about keeping two devices in step, which is the one place
         it needed no explaining — and at 296px it wrapped, pushing the
         countdown onto a line of its own. -->
    <!-- The code is an invitation, so it is on show while nobody has accepted
         it and out of the way once somebody has. Two devices that have paired
         remember each other and never need it again — leaving it on screen,
         counting down and re-minting itself, is what made the pairing look
         like it kept resetting. -->
    ${(s.places || []).some(p => !p.mine)
      ? `<div class="pair-more"><button class="linky" id="syncPairMore">Add another device</button></div>`
      : ""}
    <div id="syncPairBox" hidden>
      <p class="pair-code">
        <span id="syncPairCode"></span><span class="pair-left" id="syncPairLeft"></span>
      </p>
    </div>
    <div id="syncPairs"></div>`;
}

/* The pairing code, counting itself down. Cleared when it runs out rather
   than left on screen: a code that has expired looks exactly like one that
   works, and the reader would type it and be told they got it wrong. */
/* One fetch, one place to put the answer. The backend hands back the same
   code until it expires, so opening the panel twice shows the same six
   characters rather than a new pair each time. */
function askPairCode() {
  syncApi("/api/sync/paircode", {}).then(r => {
    if (!r || r.error || !document.contains($("syncPairBox"))) return;
    showPairCode(r.code, r.ttl || 600);
  }).catch(() => {});
}

let pairTick = null;
function showPairCode(code, ttl) {
  const box = $("syncPairBox"), out = $("syncPairCode"), rest = $("syncPairLeft");
  if (!box || !code) return;
  out.textContent = code;
  box.hidden = false;
  /* It looks pressable, so it has to be pressable. The code carried
     .share-code's cursor and hover brightness and no handler at all, which
     is the same shape of bug as "I have one" never being wired: a control
     that renders is not a control that works. */
  out.onclick = async () => {
    try { await navigator.clipboard.writeText(code); toast("Code copied."); }
    catch { toast("Select the code and copy it."); }
  };
  let left = ttl;
  clearInterval(pairTick);
  const paint = () => {
    if (!document.contains(box)) return clearInterval(pairTick);
    if (left <= 0) {
      clearInterval(pairTick);
      box.hidden = true;
      return toast("That pairing code has expired. Make another.");
    }
    const m = Math.floor(left / 60), s = left % 60;
    rest.textContent = `— ${m}:${String(s).padStart(2, "0")} left`;
    left -= 1;
  };
  paint();
  pairTick = setInterval(paint, 1000);
}

function openSyncPop() {
  const pop = $("syncPop");
  pop.innerHTML = syncPopHtml();
  pop.hidden = false;
  syncDrawn = syncShape(syncInfo);

  $("syncNew")?.addEventListener("click", async () => {
    const r = await syncApi("/api/sync/new", {});
    if (r.error) return toast(r.error);
    await refreshSync(); openSyncPop();
  });

  // "I have one" had no listener at all, in any of the three copies, since
  // the empty state was written: the panel drew the button and clicking it
  // did nothing. So joining a code was impossible except by pasting it into
  // the device-name field and taking the offer that makes.
  /* Getting to their place had no deliberate control. A sync that pulled
     snapped you there, but when your own position is further on the merge
     correctly refuses to pull — so nothing moved, and the only way across
     was to find a single green word that could be hours off-screen. */
  /* Delegated, because paintSync rewrites these rows in place whenever a
     sync lands — a listener bound to each button would be pointing at
     detached nodes the moment that happened.
     
     Bound once, because #syncPop is *not* one of the nodes that gets
     rewritten: openSyncPop replaces its innerHTML but the panel element
     itself lives for the life of the page, so adding the listener on every
     open stacked them. Measured: three opens, one click, three jumps and
     three toasts. Every other handler here is on a child that innerHTML has
     just recreated, which is why this is the only one that needed it. */
  if (!pop.dataset.placesBound) {
    pop.dataset.placesBound = "1";
    pop.addEventListener("click", async e => {
      /* Read the record and repaint, writing nothing. Deliberately not Sync
         now: this asks where everyone else is without putting our own
         reading in front of theirs. It lives in here rather than in a
         listener of its own because #syncPop outlives its innerHTML — a
         second handler added per open is the stacking bug again. */
      const ref = e.target.closest("#syncRefresh");
      if (ref) { await refreshBookPlaces(); return; }
      const row = e.target.closest(".place");
      if (!row || row.disabled) return;
      const bid = row.dataset.bid, pos = Number(row.dataset.pos) || 0;
      closeSyncPop();
      if (book && book.id === bid) {
        playFrom(pos);
        toast(`Moved to ${clock(pos)}.`);
      } else {
        await loadBook(bid, pos);
        toast(`Opened at ${clock(pos)}.`);
      }
    });
  }

  /* The code is simply there when the panel is open — no button to press for
     it. It is fetched on open rather than kept, because it expires: a code
     left on screen from ten minutes ago is one that no longer works with
     nothing saying so, and the countdown is what makes that honest. */
  const paired = (syncInfo.places || []).some(p => !p.mine);
  if (syncInfo.code && !syncInfo.lost && !paired) askPairCode();

  /* Somebody has already joined, so the code is behind a word rather than on
     show. Same fetch, same ten minutes, same cached code. */
  $("syncPairMore")?.addEventListener("click", e => {
    e.target.closest(".pair-more").hidden = true;
    askPairCode();
  });

  $("syncJoinBtn")?.addEventListener("click", () => {
    $("syncJoinBox").hidden = false;
    $("syncJoinCode").focus();
  });

  $("syncJoinGo")?.addEventListener("click", async () => {
    const r = await syncApi("/api/sync/join", { code: $("syncJoinCode").value });
    if (r.error) return toast(r.error);
    await refreshSync(); openSyncPop();
    /* Say so. Joining turned the panel from an invitation into a status line
       and nothing else happened on screen, so a join that worked looked no
       different from one that had not. */
    const n = (syncInfo && syncInfo.shared) || 0;
    toast(n ? `Joined — ${n} book${n > 1 ? "s" : ""} shared with your other devices.`
            : "Joined. Press Sync now to send this device's places.");
  });
  $("syncDevice")?.addEventListener("change", e => {
    const v = e.target.value.trim();
    // A code pasted into the name box. It is the first field in the panel
    // and looks like where a code goes, so this happens — and saving it
    // silently leaves the device called "01KZ-NC90-…" and the code
    // untouched, with nothing on screen explaining either.
    if (v.replace(/[^0-9A-Za-z]/g, "").length === 26 && /^[0-9A-Za-z-]+$/.test(v)) {
      e.target.value = syncInfo.device || "";
      $("syncJoinBox").hidden = false;
      $("syncJoinCode").value = v;
      return toast("That looks like a sync code — press Join to use it.");
    }
    saveDeviceName(v);   // backend and this device's own memory
  });
  $("syncForget")?.addEventListener("click", async () => {
    await syncApi("/api/sync/forget", {});
    /* Forget deletes the whole state file, the chosen name with it. The name
       is this device's, not the record's, so it is put straight back. */
    const keep = rememberedName();
    if (keep) await syncApi("/api/sync/name", { name: keep });
    await refreshSync(); closeSyncPop();
  });
  $("syncRebuild")?.addEventListener("click", async () => {
    const r = await syncApi("/api/sync/rebuild", {});
    if (r.error) return toast(r.error);
    toast(`New code made, carrying ${r.carried} books.`);
    await refreshSync(); openSyncPop();
  });
  $("syncGo")?.addEventListener("click", runSync);
}

/* The sync itself, from the dot or from the button in the panel. Guarded by
   syncBusy: pressing the dot starts one, and pressing "Sync now" a moment
   later must not start a second against the same record — the two would
   race for the same ETag and one of them would be told to try again. */
let syncBusy = false;

async function runSync() {
  if (syncBusy) return;
  syncBusy = true;
  try {
    $("syncWrap").className = "sync busy";
    $("syncLabel").textContent = "Syncing";
    syncInfo.busy = true;
    paintSync();
    let r;
    await positionSaveQueue;
    try { r = await syncApi("/api/sync/now", {}); }
    catch (e) { r = { error: "Could not sync." }; }
    placesError = r && !r.error ? "" : "Could not sync. Tap to retry.";
    await refreshSync();
    paintSync();
    if (!r || r.error) return toast((r && r.error) || "Could not sync.");
    if (r.forgotten) return;   // Forget was pressed while this was in flight
    if (r.lost) return toast("The sync record has gone.");
    noteTheirPlace(r.others);
    /* A newer reading for the book on screen. Going to it is the whole point
       of having synced — leaving the page where it was means the position
       only takes effect the next time the book is opened, which is how this
       looked like it had not worked at all. Same as clicking that word. */
    if (book && (r.pulledIds || []).indexOf(book.id) >= 0) {
      if (theirsAt != null) playFrom(theirsAt);
      closeSyncPop();
      /* Name the place, not just the device: there was no way to tell a snap
         that happened from one that silently did not. */
      toast(theirsAt != null
        ? `Moved to ${clock(theirsAt)} — where ${theirsBy || "your other device"} left off.`
        : `Caught up to ${theirsBy || "your other device"}.`);
      return renderPairs(r.unmatched || []);
    }
    const n = (r.pulled || []).length;
    toast(n ? `Brought ${n} book${n > 1 ? "s" : ""} up to date.` : "Everything is in step.");
    renderPairs(r.unmatched || []);
  } finally {
    syncBusy = false;
    syncInfo.busy = false;
    paintSync();
    if (quietSync.pending) quietSync();
  }
}

/* Books the other device has that nothing here answers to. Suggested by
   duration, because two rips of one audiobook agree to within a second while
   a title is editable and shared across a series. */
function renderPairs(list) {
  const box = $("syncPairs");
  if (!box || !list.length) { if (box) box.innerHTML = ""; return; }
  box.innerHTML = `<div class="sync-pair">
    <p class="hint">On your other device, but not matched here</p>
    ${list.map((u, i) => `
      <p class="sync-when">${esc(u.name || "Untitled")}</p>
      <select data-slot="${esc(u.slot)}">
        <option value="">Not one of mine — ask again</option>
        <option value="__drop">Not one of mine — remove it</option>
        ${(u.suggest || []).map(s =>
          `<option value="${esc(s.id)}">${esc(s.title)}</option>`).join("")}
        ${libraryItems.filter(b => !(u.suggest || []).some(s => s.id === b.id))
          .map(b => `<option value="${esc(b.id)}">${esc(b.title)}</option>`).join("")}
      </select>`).join("")}
  </div>`;
  box.querySelectorAll("select").forEach(sel => sel.onchange = async () => {
    if (!sel.value) return;
    const row = sel.previousElementSibling;   // the name above it
    if (sel.value === "__drop") {
      const r = await syncApi("/api/sync/drop", { slot: sel.dataset.slot });
      if (r && r.error) return toast(r.error);
      if (row) row.remove();
      sel.remove();
      if (!box.querySelector("select")) box.innerHTML = "";
      return toast("Removed from the shared record.");
    }
    await syncApi("/api/sync/pair", { id: sel.value, slot: sel.dataset.slot });
    toast("Paired. It will follow from now on.");
  });
}

/* Committing the name on the way out is not belt and braces. The field
   saves on `change`, which fires on blur — and dismissing the panel removes
   the input from the document, so the blur never lands and the name you
   just typed is thrown away. Reported as not being able to choose a name at
   all. */
const closeSyncPop = () => {
  commitDeviceName();
  const p = $("syncPop"); if (p) p.hidden = true;
};

/* The chosen name outlives the record. Forget deletes sync.json, name and
   all, so getting out and back in used to cost you the name every time —
   and the whole point of choosing one is that it is yours. localStorage is
   the right home: it is per device, which is exactly what this is. */
const NAME_KEY = "spine.deviceName";
const rememberedName = () => { try { return localStorage.getItem(NAME_KEY) || ""; } catch (e) { return ""; } };

function saveDeviceName(v) {
  try { v ? localStorage.setItem(NAME_KEY, v) : localStorage.removeItem(NAME_KEY); } catch (e) {}
  syncApi("/api/sync/name", { name: v });
}

function commitDeviceName() {
  const el = $("syncDevice");
  if (!el || !document.contains(el)) return;
  const v = el.value.trim();
  if (v === (syncInfo.device || "")) return;   // nothing typed
  saveDeviceName(v);
}

/* One press: the panel opens on what is already known, and the sync it
   promises starts behind it.

   It used to await /api/sync before drawing anything — half a second on a
   real library — and then only open a panel, leaving the actual syncing to
   a second press on a button inside it. Both halves were reported: the
   press felt slow, and a code was made and never used because pressing the
   dot appeared to do nothing. */
$("syncDot").onclick = e => {
  e.stopPropagation();
  if (!$("syncPop").hidden) return closeSyncPop();
  openSyncPop();                     // instant, from what the dot already knows
  void refreshBookPlaces();
};
// anywhere else dismisses it, which is the whole of its dismiss behaviour
document.addEventListener("click", e => {
  if (!$("syncPop").hidden && !e.target.closest("#syncWrap")) closeSyncPop();
});
addEventListener("load", refreshSync);

/* Automatic cloud sync is Pause-only. Coalesce pauses during a transfer into
   a follow-up, including behind manual Sync now. Both share the busy guard. */

async function quietSync() {
  if (!syncInfo.code || syncInfo.lost) { quietSync.pending = false; return; }
  quietSync.pending = true;
  if (syncBusy) return;
  syncBusy = true;
  try {
    do {
      quietSync.pending = false;
      syncInfo.busy = true;
      $("syncWrap").className = "sync busy";
      $("syncLabel").textContent = "Syncing";
      paintSync();
      try {
        const saved = await positionSaveQueue;
        if (!saved || !saved.error) {
          const result = await syncApi("/api/sync/now", {});
          placesError = result && !result.error ? "" : "Could not sync. Tap to retry.";
        }
      } catch (e) { placesError = "Could not sync. Tap to retry."; }
      await refreshSync();
      paintSync();
    } while (quietSync.pending && syncInfo.code && !syncInfo.lost);
  } finally {
    quietSync.pending = false;
    syncInfo.busy = false;
    syncBusy = false;
    paintSync();
  }
}



/* ------------------------------------------- sync where the server has none
 *
 * The desktop answers /api/sync itself, and the web reader answers it in
 * shelf.js. Android does neither: its page talks to LocalServer, which has
 * no such route. So the page does it, and — this is the part that makes it
 * small — it needs no storage of its own. Everything it wants is already a
 * route the phone serves: /api/library carries every book's position,
 * duration and positionAt, /api/position writes one back, and
 * /api/syncslot remembers a pairing.
 *
 * Native was never necessary here, unlike sharing. A bundle is hundreds of
 * megabytes and has to be handled where the storage is; a sync record is a
 * few hundred bytes and jsonblob answers Access-Control-Allow-Origin:*, so
 * the page can fetch and PUT it directly.
 *
 * syncApi() prefers the backend and falls back to this. It decides once:
 * a server without the route makes api() throw, which is unambiguous, and
 * after that there is no point asking again.
 */
const SYNC_URL = "https://spine-sync.spine-app.workers.dev";
const SYNC_LS = "spine.sync";
const SYNC_B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SYNC_NEAR = 3.0;          // two rips of one book agree within a second

let syncBackend = null;         // null unknown, true theirs, false ours

async function syncApi(path, body) {
  if (syncBackend !== false) {
    try {
      const r = await api(path, body);
      if (r && typeof r === "object") { syncBackend = true; return r; }
    } catch (e) { /* no such route here */ }
    syncBackend = false;
  }
  return localSync(path, body);
}

const lsSync = () => { try { return JSON.parse(localStorage.getItem(SYNC_LS)) || {}; }
                       catch (e) { return {}; } };
const lsSave = s => localStorage.setItem(SYNC_LS, JSON.stringify(s));
const lsDevice = () => (lsSync().device || "").trim() || "This device";

/* Every recent reading in the record, flattened for the panel — this side's
   half of sync_places() in app.py, and it has to agree with it: both render
   through the same placesHtml(). An entry written before places existed
   carries exactly one reading and is read as a one-pin list, because the
   record is an interface and its writers are in the wild. */
function lsPlaces(mirror, slots, me) {
  const rows = [];
  for (const slot of Object.keys(mirror || {})) {
    const e = mirror[slot] || {}, b = slots[slot];
    const pins = Array.isArray(e.places) && e.places.length
      ? e.places : [{ pos: e.pos, at: e.at, by: e.by }];
    for (const p of pins)
      rows.push({ slot, bid: b ? b.id : null, title: (b && b.title) || e.name || "A book",
                  pos: +(p.pos || 0), at: +(p.at || 0), by: p.by || "",
                  mine: (p.by || "") === me });
  }
  rows.sort((a, c) => c.at - a.at);
  return rows;
}

// The Worker hands out 26 Crockford base32 characters already, so a code is
// just those grouped in fours. You type it once per device, by hand.
const lsCode = id => (id || "").match(/.{1,4}/g).join("-");

/* An id from jsonblob, which no longer holds anything. It issued 36-character
   UUIDs and we stored them with their dashes, where the Worker's ids are 26
   characters with none — so an install that synced before this change can be
   told plainly that its record is gone, and offered a new one, instead of
   being shown a network error nobody can act on. */
const lsLegacy = id => !!id && String(id).indexOf("-") >= 0;

function lsRecId(code) {
  const clean = (code || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (clean.length !== 26) throw new Error("That sync code is not the right length.");
  let out = "";
  for (const raw of clean) {
    const ch = { I: "1", L: "1", O: "0", U: "0" }[raw] || raw;
    if (SYNC_B32.indexOf(ch) < 0)
      throw new Error('"' + raw + '" is not part of a Spine code.');
    out += ch;
  }
  return out;
}

/* One request to the Worker. Every sync operation is one of these.
 *
 * What used to be here: a read that kept an ETag, a conditional PUT, a 412
 * "another device got there first" branch and a 429 backoff — all of it to
 * make a store that promised nothing behave, and all of it written out again
 * in app.py and in shelf.js. Three hand-mirrored copies of a concurrency
 * protocol, in three languages, that no single-device test could catch
 * drifting apart. That is the likeliest reason sync never worked between this
 * phone and the desktop.
 *
 * A Durable Object serialises requests to a record, so none of it is needed.
 * Which reading wins is decided there too — this file no longer has an
 * opinion, and so can no longer disagree with the desktop.
 */
async function wCall(path, body) {
  let r;
  try {
    r = await fetch(SYNC_URL + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body) });
  } catch (e) {
    throw new Error("Could not reach the sync service.");
  }
  if (r.status === 404 || r.status === 410) {
    const e = new Error("The sync record is gone from the service.");
    e.lost = true;
    throw e;
  }
  if (!r.ok) throw new Error("The sync service answered " + r.status + ".");
  return r.json();
}

async function localSync(path, body) {
  const s = lsSync();
  const rest = path.replace("/api/sync", "").replace(/^\//, "");
  const shelf = await api("/api/library");
  const slots = {};
  for (const b of shelf) slots[b.syncSlot || b.id] = b;

  if (!rest) {
    const dirty = shelf.some(b => (b.positionAt || 0) > (s.last || 0));
    return { code: s.id ? lsCode(s.id) : null, device: s.device || "",
             last: s.last || 0, lastBy: s.lastBy || "", lost: !!s.lost,
             dirty: !!s.id && dirty, books: shelf.length,
             others: s.others || {},
             // Built from the mirror, which is the record as this device last
             // saw it — so the list is there the moment the panel opens and
             // never waits on a sync to have something to show.
             places: lsPlaces(s.mirror, slots, lsDevice()),
             // from the mirror, so the phone can say it too — zero here on a
             // device that has pushed books is two devices on two codes
             shared: Object.keys(s.mirror || {}).length };
  }
  if (rest === "name") {
    const was = (s.device || "").trim();
    s.device = String(body.name || "").trim().slice(0, 40);
    lsSave(s);
    const now = lsDevice();
    // Entries keep the name that wrote them, which is right for another
    // device and wrong for this one under an old name — the panel then goes
    // on crediting a name you have just renamed away from. Cosmetic, so a
    // failure here never fails the rename itself.
    if (s.id && was && was !== now && !lsLegacy(s.id)) {
      try {
        const out = await wCall("/name", { id: s.id, from: was, to: now });
        s.mirror = (out.record || {}).books || {};
        if ((s.lastBy || "") === was) s.lastBy = now;
        lsSave(s);
      } catch (e) { /* renamed here, and the next sync relabels the rest */ }
    }
    return { device: now };
  }
  if (rest === "forget") { localStorage.removeItem(SYNC_LS); return { ok: true }; }
  if (rest === "new") {
    try {
      const out = await wCall("/new", { by: lsDevice(), books: {} });
      lsSave({ id: out.id, last: 0, device: s.device || "" });
      return { code: lsCode(out.id) };
    } catch (e) { return { error: e.message }; }
  }
  /* A short code for another device to type. Ten minutes, then gone — see
     the Worker. Only a device that already holds the long id can ask. */
  if (rest === "paircode") {
    if (!s.id) return { error: "There is no code on this device yet." };
    if (lsLegacy(s.id))
      return { error: "This device is on the old sync service. Press Forget and start a new code." };
    /* The same code until it expires. A new one on every open reads as the
       pairing resetting itself, and the devices in fact remember each other
       perfectly well — it was only the invitation flickering. */
    const held = s.pair || {};
    const left = Math.round((held.until || 0) - Date.now() / 1000);
    if (held.code && left > 20) return { code: held.code, ttl: left };
    try {
      const out = await wCall("/pair", { id: s.id });
      const ttl = out.ttl || 600;
      const cur = lsSync();
      if ((cur.id || "") === s.id) {
        cur.pair = { code: out.code, until: Math.round(Date.now() / 1000) + ttl };
        lsSave(cur);
      }
      return { code: out.code, ttl };
    } catch (e) { return { error: e.message || "Could not make a pairing code." }; }
  }
  /* Read and repaint, writing nothing — what the refresh beside the places
     asks for. Sync now would also push, and "where is everyone else" should
     not be the same gesture as "put my reading in front of theirs". */
  if (rest === "peek") {
    if (!s.id) return { error: "No sync code yet." };
    if (lsLegacy(s.id)) return { lost: true, error: "The sync record is gone from the service." };
    let rec;
    try { rec = await wCall("/read", { id: s.id }); }
    catch (e) { return e.lost ? { lost: true, error: "The sync record is gone from the service." }
                              : { error: e.message }; }
    const remote = (rec.record || {}).books || {};
    const who = lsDevice();
    const others = {};
    for (const k of Object.keys(remote))
      if ((remote[k].by || "") !== who)
        others[k] = { pos: +(remote[k].pos || 0), by: remote[k].by || "", at: remote[k].at || 0 };
    const cur = lsSync();
    if ((cur.id || "") === s.id) { cur.mirror = remote; cur.others = others; lsSave(cur); }
    return { ok: true, others, places: lsPlaces(remote, slots, who),
             shared: Object.keys(remote).length };
  }
  if (rest === "join") {
    try {
      /* Six characters is a pairing code and has to be exchanged for the real
         id before anything else; twenty-six already *is* the id and is
         accepted for ever, because every device paired before this holds one. */
      const typed = String(body.code || "").toUpperCase().replace(/[^0-9A-Z]/g, "")
        .replace(/[OU]/g, "0").replace(/[IL]/g, "1");
      const id = typed.length === 6
        ? (await wCall("/claim", { code: typed })).id
        : lsRecId(body.code);
      if (!id) throw new Error("That pairing code has expired or was typed wrong.");
      await wCall("/read", { id });            // prove it exists before keeping it
      lsSave({ id, last: 0, device: s.device || "" });
      return { code: lsCode(id) };
    } catch (e) {
      return { error: e.lost
        ? "There is nothing at that code any more. Make a new one on the device that has your positions, then join with that."
        : e.message };
    }
  }
  if (rest === "rebuild") {
    try {
      const out = await wCall("/new", { by: lsDevice(), books: s.mirror || {} });
      s.id = out.id; s.lost = false; lsSave(s);
      return { code: lsCode(s.id), carried: Object.keys(s.mirror || {}).length };
    } catch (e) { return { error: e.message }; }
  }
  if (rest === "drop") {
    if (!s.id || !body.slot) return { error: "Nothing to remove." };
    try {
      const out = await wCall("/drop", { id: s.id, slot: body.slot });
      s.mirror = (out.record || {}).books || {};
      lsSave(s);
      return { ok: true };
    } catch (e) {
      return { error: e.lost ? "The sync record is gone from the service." : e.message };
    }
  }
  if (rest === "pair") {
    await api("/api/syncslot/" + body.id, { slot: body.slot || "" });
    return { ok: true };
  }
  if (rest === "now") {
    if (!s.id) return { error: "No sync code yet." };
    const now = Math.floor(Date.now() / 1000);
    const who = lsDevice();
    const lost = () => {
      s.lost = true; lsSave(s);
      return { lost: true, carried: Object.keys(s.mirror || {}).length,
               error: "The sync record is gone from the service. Start a new one and this device's positions carry over — the other devices need the new code." };
    };
    if (lsLegacy(s.id)) return lost();

    // What this device has to say. Which reading wins is not decided here
    // any more; that is the Worker's, and having it in one place instead of
    // three is most of why sync was rebuilt.
    const mine = {}, retire = [];
    for (const slot of Object.keys(slots)) {
      const b = slots[slot];
      mine[slot] = { name: b.title || "", pos: +(b.position || 0),
                     dur: +(b.duration || 0), at: b.positionAt || 0 };
    }
    // A book paired to another device's slot leaves an orphan under its own
    // id, which would ask to be paired again at every sync, for ever.
    for (const b of shelf) if (b.syncSlot && b.syncSlot !== b.id) retire.push(b.id);

    let out;
    try { out = await wCall("/sync", { id: s.id, by: who, books: mine, retire }); }
    catch (e) { return e.lost ? lost() : { error: e.message }; }

    const remote = (out.record || {}).books || {};
    const pushed = (out.took || []).filter(k => slots[k]).map(k => slots[k].title || k);
    const pulled = [], pulledIds = [];
    for (const slot of Object.keys(slots)) {
      const b = slots[slot], theirs = remote[slot];
      if (theirs && (theirs.at || 0) > (b.positionAt || 0)) {
        await api("/api/position/" + b.id, { t: +(theirs.pos || 0) });
        pulled.push(b.title || slot);
        pulledIds.push(b.id);
      }
    }

    // Forgotten, or paired to another code, while this ran — the dot starts
    // a sync when it is pressed, so "press the dot, press Forget" is the
    // ordinary way to use the panel. Saving our copy of the state here put
    // the forgotten code straight back. Same guard as app.py's.
    if ((lsSync().id || "") !== s.id)
      return { ok: true, forgotten: true, pulled, pushed };

    const all = Object.keys(remote).map(k => remote[k]);
    s.last = Math.max.apply(null, [now].concat(all.map(e => e.at || 0)));
    s.mirror = remote;
    s.lost = false;
    s.lastBy = (all.slice().sort((a, c) => (c.at || 0) - (a.at || 0))[0] || {}).by || who;
    // Where each other device has got to, so the reader can mark it.
    s.others = {};
    for (const k of Object.keys(remote))
      if ((remote[k].by || "") !== who)
        s.others[k] = { pos: +(remote[k].pos || 0), by: remote[k].by || "", at: remote[k].at || 0 };
    lsSave(s);

    const free = shelf.filter(b => !b.syncSlot);
    const unmatched = Object.keys(remote).filter(k => !slots[k]).map(slot => {
      const e = remote[slot];
      return { slot, name: e.name || "", pos: e.pos || 0, dur: e.dur || 0,
               suggest: free
                 .filter(b => e.dur && Math.abs((b.duration || 0) - e.dur) <= SYNC_NEAR)
                 .slice(0, 4).map(b => ({ id: b.id, title: b.title, duration: b.duration })) };
    });
    return { ok: true, last: s.last, by: s.lastBy, pulled, pushed,
             pulledIds, others: s.others,
             places: lsPlaces(remote, slots, who), unmatched };
  }
  return { error: "No such sync route." };
}


/* Nothing native to tell: Android tints its own bars from the WebView, and a
   browser has no caption of ours to paint. */
const THEME_TELL = () => {};

/* ------------------------------------------------------------- theme
 *
 * index.html has already set data-theme before the first paint, from your
 * saved choice or from what the system asks for. This is only the switch and
 * the listener.
 *
 * The preference lives in localStorage, per device, on purpose — the same
 * reasoning as the folded-series set and the shelf order. Which way round you
 * like reading at 2am on a phone has nothing to do with a desktop, and it
 * must never travel inside a .spinebook.
 *
 * Absent from storage means "follow the system", and that stays live: change
 * Windows or Android to light while Spine is open and the page follows. Once
 * you press the button you have made a choice, and the system stops getting
 * a vote until you clear it.
 */
const THEME_KEY = "spine.theme";
const osTheme = () =>
  matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
const currentTheme = () =>
  document.documentElement.getAttribute("data-theme") || osTheme();

function applyTheme(t, tellBackend) {
  document.documentElement.setAttribute("data-theme", t);
  const b = $("btnTheme");
  if (b) b.title = t === "light" ? "Switch to dark" : "Switch to light";
  document.querySelectorAll("[data-theme-choice]").forEach(x => {
    const on = x.dataset.themeChoice === t;
    x.classList.toggle("on", on);
    x.setAttribute("aria-pressed", on);
  });
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content",
    getComputedStyle(document.documentElement).getPropertyValue("--field-2").trim());
  THEME_TELL(t, tellBackend);
}

/* Settings is the gear button's panel only — the lower transport bar is
   untouched and none of its controls are duplicated here. Appearance
   (theme, timeline) and Sync & updates, as grouped containers; the
   top-bar theme and sync buttons stay where they are and share these
   handlers. Button widths are matched: the segmented controls share one
   track with equal-width segments, the single Code/Check buttons share a
   smaller width, and one text size/weight serves them all — selected is
   shown by fill and colour only. */
$("btnSettings").onclick = () => {
  if (!openDrawer("Settings")) return;
  const seg = (attr, value, label, on) =>
    `<button data-${attr}="${value}" class="${on ? "on" : ""}"
             aria-pressed="${on}">${label}</button>`;
  $("drawerBody").innerHTML = `
    <div class="group">
      <p class="group-label">Appearance</p>
      <div class="card">
        <div class="row set-row">
          <div class="row-main"><span class="row-title">Theme</span></div>
          <div class="mini-seg" role="group" aria-label="Theme">
            ${seg("theme-choice", "dark", "Dark", currentTheme() === "dark")}
            ${seg("theme-choice", "light", "Light", currentTheme() === "light")}
          </div>
        </div>
        <div class="row set-row">
          <div class="row-main"><span class="row-title">Timeline</span></div>
          <div class="mini-seg" role="group" aria-label="Timeline">
            ${seg("timeline-choice", "book", "Full book", timelineScope === "book")}
            ${seg("timeline-choice", "chapter", "Chapter", timelineScope === "chapter")}
          </div>
        </div>
      </div>
    </div>
    <div class="group">
      <p class="group-label">Sync &amp; updates</p>
      <div class="card">
        <div class="row set-row">
          <div class="row-main"><span class="row-title">Sync</span></div>
          <button class="pill-btn" id="setSync">
            <span class="dot${syncInfo.code && !syncInfo.lost ? " on" : ""}"></span>Code
          </button>
        </div>
        <div class="row set-row">
          <div class="row-main"><span class="row-title">Updates</span></div>
          <button class="pill-btn accent" id="setCheck">Check</button>
        </div>
      </div>
    </div>
    <p class="drawer-foot"><span id="setVersion">Spine</span></p>`;

  const paintSeg = (attr, value) =>
    $("drawerBody").querySelectorAll(`[data-${attr}]`).forEach(b => {
      const on = b.dataset[attr.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] === value;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on);
    });

  $("drawerBody").querySelectorAll("[data-theme-choice]").forEach(b =>
    b.onclick = () => {
      const next = b.dataset.themeChoice;
      if (next === currentTheme()) return;
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
      applyTheme(next, true);
      paintSeg("theme-choice", next);
    });

  $("drawerBody").querySelectorAll("[data-timeline-choice]").forEach(b =>
    b.onclick = () => {
      const next = b.dataset.timelineChoice;
      if (next === timelineScope) return;
      timelineScope = next;
      try { localStorage.setItem(TIMELINE_SCOPE_KEY, timelineScope); } catch {}
      paintSeg("timeline-choice", next);
      if (!book) return;
      const t = pendingStart ?? audio.currentTime;
      drawTicks(t);
      playUi(t);
    });

  /* The same sync panel the top-bar dot opens — Code is where the code
     lives, so this just takes you there. */
  $("setSync").onclick = () => {
    if ($("syncPop").hidden) $("syncDot").click();
  };
  if (typeof refreshSync === "function")
    refreshSync().then(() => {
      const dot = $("setSync")?.querySelector(".dot");
      if (dot) dot.classList.toggle("on", !!syncInfo.code && !syncInfo.lost);
    }).catch(() => {});

  $("setCheck").onclick = () => checkForUpdates($("setCheck"), "Check");

  api("/api/about").then(a => {
    const v = $("setVersion");
    if (v && a?.version) {
      v.textContent = `Spine ${a.version}`;
      v.title = a.path || "";
    }
  }).catch(() => {});
};

$("btnTheme").onclick = () => {
  const next = currentTheme() === "light" ? "dark" : "light";
  try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
  applyTheme(next, true);
};

matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
  let chosen = null;
  try { chosen = localStorage.getItem(THEME_KEY); } catch (e) {}
  if (!chosen) applyTheme(osTheme(), true);
});

applyTheme(currentTheme(), true);

/* ------------------------------------------------- the segmented bar
 *
 * Which of the five places you are in. openDrawer() already knows the title
 * it is opening, and closeDrawer() already knows you have left, so this
 * hangs off those two rather than off each button — one place to be right
 * instead of five.
 *
 * The indicator is measured, never calculated: offsetLeft and offsetWidth of
 * the live segment. A count-and-divide would be wrong the moment one label
 * is wider than another, which is every real font.
 */
const SEG_FOR = { Library: "btnLibrary", Chapters: "btnChapters", Notes: "btnNotes",
                  Export: "btnExport", "Add a book": "btnImport" };

function paintSeg(title) {
  const bar = $("segbar"), ind = $("segInd");
  if (!bar) return;
  const wantId = SEG_FOR[title] || null;
  let active = null;
  for (const b of bar.querySelectorAll(".seg-btn")) {
    const on = b.id === wantId;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
    if (on) active = b;
  }
  if (!ind) return;
  if (!active) { bar.classList.remove("ready"); return; }
  /* The phone stacks the bar and hides the indicator; measuring it there
     would be arithmetic nobody looks at. */
  if (getComputedStyle(ind).display === "none") return;
  /* No border correction. offsetLeft is measured from the offsetParent's
     padding box, and an absolutely-positioned left:0 resolves against the
     same box — subtracting the border put the block a pixel left of every
     segment, which is small and visible when the thing is a filled slab
     directly behind a word. Measured at -0.70 to -1.47px before, ~0 after. */
  /* The first paint has to arrive, not travel. The block starts width:0 at
     left:0 with a 220ms transition on both, and .ready flips opacity with no
     transition at all — so the very first press revealed a sliver at the far
     edge and swept it across, which reads as a stray outline landing on the
     button rather than as a selection. Every later press animates between
     two real positions, which is why going away and coming back "fixed" it.
     Suppressed for that one commit only; the reflow is what makes removing
     the inline rule take effect from the next frame instead of this one. */
  /* Belt and braces for the same thing: if the press beat the face home,
     size the block now and again the moment it lands. check() is true once
     loaded, so this cannot loop. */
  if (document.fonts && document.fonts.check && !document.fonts.check("500 13px Poppins"))
    document.fonts.load("500 13px Poppins").then(() => paintSeg(title)).catch(() => {});
  const first = !bar.classList.contains("ready");
  if (first) ind.style.transition = "none";
  ind.style.width = `${active.offsetWidth}px`;
  ind.style.transform = `translateX(${active.offsetLeft}px)`;
  bar.classList.add("ready");
  if (first) { void ind.offsetWidth; ind.style.transition = ""; }
}

// a label's width moves with the window, so the block has to be re-measured
window.addEventListener("resize", () => {
  const on = $("segbar") && $("segbar").querySelector(".seg-btn.on");
  if (on) paintSeg($("drawerTitle").textContent);
});

/* ---- two measured heights ----------------------------------------------
 * The theme switch is a circle the same size as the segmented bar, and the
 * drawer starts just below the bar. Both are written as custom properties
 * from the real boxes rather than typed as numbers, so they stay right when
 * the type, the padding or the wrapped phone layout changes them.
 */
function measureBar() {
  const bar = $("bar"), seg = $("segbar");
  if (bar) document.documentElement.style.setProperty(
    "--bar-h", `${Math.round(bar.getBoundingClientRect().height)}px`);
  if (seg) document.documentElement.style.setProperty(
    "--seg-h", `${Math.round(seg.getBoundingClientRect().height)}px`);
}
/* A ResizeObserver alone is not enough, and this is a lesson already in the
   file: it only reports during the rendering steps, which a window that is
   not being drawn does not always run — positionJump() hit exactly this and
   had to say so explicitly too. Left in as the cheap continuous case, with
   the moments that actually matter named outright.

   Measured wrong once because of it: --bar-h sat at 255px against an 85px
   bar, taken while the bar was still three wrapped rows waiting for Poppins,
   and the drawer opened 180px below where it should have. */
if (window.ResizeObserver && $("bar")) new ResizeObserver(measureBar).observe($("bar"));
window.addEventListener("resize", measureBar);
if (document.fonts && document.fonts.ready)
  document.fonts.ready.then(() => {
    /* fonts.ready resolves on the faces in use, and weight 500 is asked for
       by exactly one thing — .seg-btn.on — so it is still unloaded when the
       first press measures the segment. The label renders in the fallback,
       comes out 6px narrower, the block is sized to that, and then Poppins
       500 lands and the label outgrows it. That is the stray outline on the
       first press; going to another segment and back "fixed" it because by
       then the face had arrived. Ask for it up front. */
    const warm = document.fonts.load ? document.fonts.load("500 13px Poppins")
                                     : Promise.resolve();
    Promise.resolve(warm).catch(() => {}).then(() => { measureBar(); fitSegbar(); });
  });
measureBar();
fitSegbar();

/* ------------------------------------------------- reading mode
 *
 * The book and nothing else: no bar, no transport. Three fingers anywhere on
 * a touchscreen, or three clicks on the title with a mouse.
 *
 * The title already renames on double-click, so the third click has to undo
 * that — it arrives *after* dblclick has put the heading into edit. Backing
 * out has to skip the save too, or leaving reading mode would write whatever
 * the heading happened to contain.
 */
let readingHintTimer = null;
function readingHint(msg) {
  let el = document.querySelector(".reading-hint");
  if (!el) {
    el = document.createElement("div");
    el.className = "reading-hint";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(readingHintTimer);
  readingHintTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

function toggleReading(on) {
  if (pmMode !== "normal") return;   // page mode owns the gestures now
  const app = $("app");
  const want = on === undefined ? !app.classList.contains("reading") : !!on;
  app.classList.toggle("reading", want);
  if (want) readingHint(matchMedia("(pointer:coarse)").matches
    ? "Reading mode — three fingers to come back"
    : "Reading mode — three clicks in the margin to come back");
  // the bar and the transport were measured for their own heights; both are
  // gone or back, so anything keyed to them has to be re-asked
  measureBar();
  positionJump();
  if (book) { fitTickLabels(); snapTicks(); }
}

let titleClicks = 0, titleClickTimer = null, cancellingTitle = false;
$("title").addEventListener("click", () => {
  titleClicks++;
  clearTimeout(titleClickTimer);
  titleClickTimer = setTimeout(() => { titleClicks = 0; }, 650);
  if (titleClicks < 3) return;
  titleClicks = 0;
  const h = $("title");
  if (h.isContentEditable) {
    // dblclick opened the rename on the way here; close it without saving
    cancellingTitle = true;
    h.contentEditable = "false";
    h.textContent = book ? book.title : "Spine";
    document.getSelection().removeAllRanges();
    cancellingTitle = false;
  }
  toggleReading();
});

/* Three fingers, anywhere. Not on a second finger and not on four: three is
   deliberate enough that nothing else in the app claims it, and the reading
   view has a two-finger pinch and a one-finger scroll already. */
addEventListener("touchstart", e => {
  if (e.touches.length === 3 && pmMode === "normal") toggleReading();
}, { passive: true });

/* And the way back out with a mouse, which was missing outright: three clicks
   on the title cannot be it, because reading mode hides the bar and the title
   with it. The margins either side of the column are the one part of a
   reading page that is deliberately empty, so three clicks there toggle the
   interface in either direction — e.detail is the click count, so no timer of our own.

   Only the reader itself and the column's own empty space. A triple-click on
   a paragraph is a text selection, and a selection here opens a note. */
{ const r = $("reader");
  if (r) r.addEventListener("click", e => {
    if (e.detail !== 3) return;
    if (e.target !== r && !e.target.classList.contains("page")) return;
    toggleReading();
  });
}

/* ---- page mode: reading (webtoon) + fullscreen book --------------------
 *
 * Three states, one book. Normal is the listening reader, untouched.
 * Reading pauses narration and anchors to the current word; the column is
 * a windowed continuous scroll in uniform ink — no tracker, no dimmed
 * read/unread, no tap-a-word-to-seek. Fullscreen from reading is just the
 * book: a spread wide/unfolded, a single page narrow, leaf page turns,
 * running heads and folios, no chrome. Gestures are symmetric: in
 * reading, two fingers go back and three fingers (or a tap on the
 * chapter/page pill) enter fullscreen; in fullscreen, two or three
 * fingers leave. The book button and the tap-centre
 * pill are the visible exits. Reading ahead never moves the playhead:
 * position here is a word index (pmAnchor), separate from audio time, so
 * exiting returns to the paused listening word exactly.
 *
 * Nothing here lays out the whole book. The reading column renders a
 * window of chunks around the anchor and extends/trims as you scroll;
 * the book paginates a window of pages around the anchor with a hidden
 * probe (binary search for the largest word range that fits the page
 * box) and extends it lazily in both directions. At most four pages are
 * in the DOM: left, right, and the two faces of a turning leaf.
 *
 * Resume follows the 1.1.70 rules: snapOnReturn() coalesces and, in page
 * mode, does nothing beyond reconciling playback state — no re-snap, no
 * forced layout — and exiting to normal skips the snap when the playhead
 * word and viewport are unchanged. frame() idles in reading/book.
 * (Design: spine-page-mode/DESIGN.md + mock.html, 2026-12-21.) */

let pmAnchor = 0;              // reading position, a word index
let pmWords = null;            // flat [{t,s,e,seg,paraStart,chap,chapStart}]
let pmWordsSegs = null;        // the segs array pmWords was built from
let pmChapStarts = [];         // [{word, chap}] chapter-opening word indices
let pmEntry = null;            // normal-reader state saved on entry
let pmReadFrom = 0, pmReadTo = 0, pmReadBusy = false, pmReadTick = false;
let pmSpread = false, pmPageW = 0, pmPageH = 0;
let pmPages = [], pmCur = 0, pmSeq0 = 1;   // windowed pages; folio of pages[0]
let pmTurning = false, pmDrag = null, pmProbe = null;
let pmToastTimer = null, pmFsTimer = null, pmResizeTimer = null;
const PM_CHUNK = 3500;         // words per reading-column chunk
const PM_TURN_MS = 640;
const pmReduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/* -- word stream ------------------------------------------------------- */

function pmBuildWords() {
  if (pmWords && pmWordsSegs === segs) return pmWords;
  const opensAt = new Map();   // seg index -> chapter index
  (book.chapters || []).forEach((c, k) => {
    const i = segs.findIndex(s => s.e > c.t);
    if (i >= 0 && !opensAt.has(i)) opensAt.set(i, k);
  });
  pmWords = []; pmChapStarts = [];
  let chap = 0;
  for (let si = 0; si < segs.length; si++) {
    const seg = segs[si];
    const isChap = opensAt.has(si);
    if (isChap) chap = opensAt.get(si);
    const words = seg.w && seg.w.length ? seg.w : [{ s: seg.s, e: seg.e, w: seg.t }];
    words.forEach((w, wi) => {
      const chapStart = isChap && wi === 0;
      if (chapStart) pmChapStarts.push({ word: pmWords.length, chap });
      pmWords.push({ t: w.w, s: w.s, e: w.e, seg: si,
                     paraStart: wi === 0, chap, chapStart });
    });
  }
  if (!pmChapStarts.length && pmWords.length)
    pmChapStarts.push({ word: 0, chap: 0 });
  pmWordsSegs = segs;
  return pmWords;
}

function pmChapterName(chap) {
  const c = (book.chapters || [])[chap];
  return (c && c.name) || book.title || "Spine";
}

/* "Chapter 61 — The Builder…" splits into the micro-label and the title;
   a name with no dash is the title on its own. */
function pmChapterHead(chap) {
  const name = pmChapterName(chap);
  const m = /^(.{1,28}?)\s+[—–-]\s+(.+)$/.exec(name);
  const no = m ? m[1] : "", title = m ? m[2] : name;
  return `<div class="pm-chap-head">`
    + (no ? `<div class="pm-chap-no">${esc(no)}</div>` : "")
    + `<div class="pm-chap-name">${esc(title)}</div>`
    + `<div class="pm-chap-rule"></div></div>`;
}

/* Uniform ink: plain spans, no tracker classes, no note tint. Paragraphs
   are segments; a range opening mid-paragraph gets the continuation
   indent so a page break inside a paragraph still reads as one. */
function pmFlowHTML(from, to) {
  const words = pmBuildWords();
  let h = "", i = from;
  while (i < to) {
    if (words[i].chapStart) h += pmChapterHead(words[i].chap);
    const seg = words[i].seg;
    h += `<p class="pm-p${words[i].paraStart ? "" : " pm-cont"}">`;
    while (i < to && words[i].seg === seg) {
      h += `<span class="pm-w" data-i="${i}">${esc(words[i].t)}</span>`;
      i++;
    }
    h += "</p>";
  }
  return h;
}

const pmSegStartWord = i => {
  const words = pmBuildWords();
  i = Math.max(0, Math.min(i, words.length - 1));
  while (i > 0 && !words[i].paraStart) i--;
  return i;
};
const pmSegEndWord = i => {
  const words = pmBuildWords();
  i = Math.max(0, Math.min(i, words.length));
  while (i < words.length && !words[i].paraStart) i++;
  return i;
};
const pmNextChapStart = i => {
  for (const c of pmChapStarts) if (c.word > i) return c.word;
  return pmWords.length;
};

/* -- hints: teach the gesture, then stop repeating it ------------------- */

function pmHint(el, key, html) {
  let learned = false, seen = 0;
  try {
    learned = localStorage.getItem(key) === "1";
    seen = +(localStorage.getItem(key + ".n") || 0);
  } catch (e) { /* storage refused; showing the hint is the safe side */ }
  if (learned || seen >= 3) return;
  try { localStorage.setItem(key + ".n", String(seen + 1)); } catch (e) {}
  el.innerHTML = html;
  el.classList.add("show");
  clearTimeout(pmToastTimer);
  pmToastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}
function pmLearned(key) {
  try { localStorage.setItem(key, "1"); } catch (e) {}
}
function pmHideHints() {
  clearTimeout(pmToastTimer);
  $("pmToast").classList.remove("show");
  $("pmFsToast").classList.remove("show");
}

/* -- entering / leaving -------------------------------------------------- */

/* Android has a native keepAwake(); the web reader does not. Reading is
   the one state a screen timeout cannot tell from being put down. */
let pmWakeLock = null;
function pmKeepAwake(on) {
  if (typeof keepAwake === "function") { keepAwake(on); return; }
  try {
    if (on && navigator.wakeLock)
      navigator.wakeLock.request("screen")
        .then(l => { pmWakeLock = l; }).catch(() => {});
    else if (!on && pmWakeLock) { pmWakeLock.release(); pmWakeLock = null; }
  } catch (e) { /* no wake lock is not worth failing reading over */ }
}

function pmPaintButton() {
  const b = $("btnBookMode");
  if (!b) return;
  const on = pmMode !== "normal";
  b.classList.toggle("on", on);
  b.setAttribute("aria-pressed", String(on));
  b.title = on ? "Back to listening" : "Reading mode";
}

function pmCaptureEntry() {
  pmEntry = {
    follow, browseT,
    readerTop: $("reader").scrollTop,
    idx: nowIdx, w: innerWidth, h: innerHeight,
  };
  pmAnchor = Math.max(0, nowIdx >= 0 ? nowIdx : wordAt(audio.currentTime));
  /* Reading is not listening: narration pauses where it is, and the
     anchor is that word. stopPlaying() also saves the position. */
  if (wantPlaying || !audio.paused) stopPlaying();
  $("app").classList.remove("reading");   // the old chrome-hide mode yields
}

function pmEnterReading() {
  if (!book || !segs.length) { toast("Open a book first."); return; }
  if (pmMode === "reading") return;
  if (pmMode === "book") pmExitImmersive();
  if (pmMode === "normal") pmCaptureEntry();
  pmMode = "reading";
  pmBuildWords();
  pmAnchor = Math.max(0, Math.min(pmAnchor, pmWords.length - 1));
  const app = $("app");
  app.classList.add("pm-reading");
  app.classList.remove("pm-book");
  $("pmBook").hidden = true;
  $("pmReading").hidden = false;
  pmPaintButton();
  pmKeepAwake(true);
  pmRenderReading(pmAnchor);
  pmPaintWhere();
  pmHint($("pmToast"), "spine.pm.gestures",
         "<b>Two fingers</b> back · <b>three fingers</b> or tap the pill for fullscreen");
}

/* Best-effort immersive: requestFullscreen hides the status bar where
   the host allows it (web PWA; Android WebView without a custom-view
   handler likely ignores/refuses it — guarded, harmless either way).
   The protected --safe-t strip covers the refused case, and collapses
   on its own if fullscreen succeeds and the insets go to zero. */
function pmRequestImmersive() {
  try {
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) {
      const r = el.requestFullscreen({ navigationUI: "hide" });
      if (r && r.catch) r.catch(() => {});
    }
  } catch (e) { /* refused is fine; the protected strip remains */ }
}
function pmExitImmersive() {
  try {
    if (document.fullscreenElement && document.exitFullscreen) {
      const r = document.exitFullscreen();
      if (r && r.catch) r.catch(() => {});
    }
  } catch (e) {}
}

function pmEnterBook() {
  if (!book || !segs.length) { toast("Open a book first."); return; }
  if (pmMode === "book") return;
  const was = pmMode;
  try {
    if (pmMode === "normal") pmCaptureEntry();
    closeDrawer();
    pmBuildWords();
    pmAnchor = Math.max(0, Math.min(pmAnchor, pmWords.length - 1));
    pmMode = "book";
    const app = $("app");
    app.classList.add("pm-reading", "pm-book");
    $("pmReading").hidden = true;
    $("pmBook").hidden = false;
    pmPaintButton();
    pmKeepAwake(true);
    pmHideFsControls();
    pmLayoutBook(pmAnchor);
    pmRequestImmersive();
    pmHint($("pmFsToast"), "spine.pm.three",
           "<b>Two or three fingers</b>&nbsp;to leave fullscreen");
  } catch (err) {
    /* Never leave the app half-entered: a pagination throw on real-book
       data used to strand pmMode="book" over a hidden reading column,
       which read as "fullscreen does not work" with no way back but the
       book button. Fall back to the reading column and say so. */
    console.error("[page-mode] fullscreen entry failed", err);
    pmMode = was === "normal" ? "normal" : "reading";
    const app = $("app");
    app.classList.remove("pm-book");
    $("pmBook").hidden = true;
    if (pmMode === "reading") {
      app.classList.add("pm-reading");
      $("pmReading").hidden = false;
      try { pmRenderReading(pmAnchor); pmPaintWhere(); } catch (e) {}
    } else {
      app.classList.remove("pm-reading");
      $("pmReading").hidden = true;
    }
    pmPaintButton();
    toast("Fullscreen could not open for this book.");
  }
}

function pmExitToNormal(silent) {
  if (pmMode === "normal") return;
  pmExitImmersive();
  pmMode = "normal";
  pmCancelTurn();
  pmHideHints();
  pmHideFsControls();
  const app = $("app");
  app.classList.remove("pm-reading", "pm-book");
  $("pmReading").hidden = true;
  $("pmBook").hidden = true;
  pmPaintButton();
  pmKeepAwake(app.classList.contains("reading"));
  const entry = pmEntry;
  pmEntry = null;
  if (silent || !book) return;      // a different book is opening
  /* Back to the paused listening word. Skip the snap when nothing moved
     (same playhead word, same viewport) — the 1.1.70 rule; restoring the
     saved scroll offset is not a snap, it is where the page already was.
     A playhead that moved while reading (media keys, another device)
     snaps as usual. */
  follow = entry ? entry.follow : follow;
  browseT = follow ? audio.currentTime : (entry ? entry.browseT : browseT);
  setBar(browseT);
  showJump(!follow);
  const idx = wordAt(audio.currentTime);
  const unchanged = entry && idx === entry.idx && idx === nowIdx
    && innerWidth === entry.w && innerHeight === entry.h;
  if (unchanged) {
    const reader = $("reader");
    if (Math.abs(reader.scrollTop - entry.readerTop) > 1)
      reader.scrollTo({ top: entry.readerTop, behavior: "instant" });
    setNow(idx, true);              // no-op if already lit
  } else {
    snapToPlayhead("instant");
  }
  positionJump();
}

/* A drawer/search/note jump while reading moves the reading anchor, not
   the playhead — playFrom() routes here in page mode. */
function pmJumpToTime(t) {
  pmBuildWords();
  pmAnchor = Math.max(0, Math.min(wordAt(t), pmWords.length - 1));
  if (pmMode === "book") pmLayoutBook(pmAnchor);
  else if (pmMode === "reading") { pmRenderReading(pmAnchor); pmPaintWhere(); }
}

/* -- reading column: windowed chunks ------------------------------------ */

function pmChunkHTML(from, to) {
  return `<div class="pm-chunk" data-from="${from}" data-to="${to}">`
       + pmFlowHTML(from, to) + "</div>";
}

function pmRenderReading(anchor) {
  const total = pmWords.length;
  pmReadFrom = pmSegStartWord(Math.max(0, anchor - 2500));
  pmReadTo = pmSegEndWord(Math.min(total, anchor + 4500));
  $("pmCol").innerHTML = pmChunkHTML(pmReadFrom, pmReadTo);
  pmScrollToAnchor();
}

function pmScrollToAnchor() {
  const scroll = $("pmScroll");
  const el = $("pmCol").querySelector(`.pm-w[data-i="${pmAnchor}"]`);
  if (!el) return;
  const top = scroll.scrollTop + el.getBoundingClientRect().top
            - scroll.getBoundingClientRect().top - scroll.clientHeight * 0.18;
  scroll.scrollTo({ top: Math.max(0, top), behavior: "instant" });
}

let pmWhereShown = "";
function pmPaintWhere() {
  const w = pmWords && pmWords[pmAnchor];
  if (!w) { $("pmWhere").innerHTML = ""; pmWhereShown = ""; return; }
  /* Simulated page: anchor word over the book-mode average words per
     page (320 until a layout has measured real pages) — the same folio
     estimate fullscreen uses, marked ~ because it is one. Chapter is
     the short label before any dash, so the pill stays compact. */
  const avg = typeof pmAvgWords === "function" ? pmAvgWords() : 320;
  const page = Math.max(1, Math.floor(pmAnchor / Math.max(1, avg)) + 1);
  const chap = pmChapterName(w.chap).split(/\s+[—–-]\s+/)[0];
  const html = `<b>${esc(chap)}</b> · ~Page ${page}`;
  if (html !== pmWhereShown) { pmWhereShown = html; $("pmWhere").innerHTML = html; }
}

/* Extend the window toward whichever edge is near; trim the far end so
   the column never grows past a few chunks however far you read. */
function pmExtendReading() {
  if (pmReadBusy || pmMode !== "reading") return;
  const scroll = $("pmScroll"), col = $("pmCol");
  const nearTop = scroll.scrollTop < 900;
  const nearBottom = scroll.scrollHeight - scroll.scrollTop
                     - scroll.clientHeight < 900;
  if (!nearTop && !nearBottom) return;
  pmReadBusy = true;
  try {
    if (nearTop && pmReadFrom > 0) {
      const from = pmSegStartWord(Math.max(0, pmReadFrom - PM_CHUNK));
      const holder = document.createElement("div");
      holder.innerHTML = pmChunkHTML(from, pmReadFrom);
      const chunk = holder.firstChild;
      col.insertBefore(chunk, col.firstChild);
      scroll.scrollTo({ top: scroll.scrollTop + chunk.offsetHeight,
                        behavior: "instant" });
      pmReadFrom = from;
    }
    if (nearBottom && pmReadTo < pmWords.length) {
      const to = pmSegEndWord(Math.min(pmWords.length, pmReadTo + PM_CHUNK));
      const holder = document.createElement("div");
      holder.innerHTML = pmChunkHTML(pmReadTo, to);
      col.appendChild(holder.firstChild);
      pmReadTo = to;
    }
    while (pmReadTo - pmReadFrom > PM_CHUNK * 5 && col.children.length > 2) {
      if (scroll.scrollTop > scroll.clientHeight * 2) {
        const first = col.firstChild;
        const h = first.offsetHeight;
        pmReadFrom = +first.nextSibling.dataset.from;
        first.remove();
        scroll.scrollTo({ top: scroll.scrollTop - h, behavior: "instant" });
      } else {
        const last = col.lastChild;
        pmReadTo = +last.previousSibling.dataset.to;
        last.remove();
      }
    }
  } finally { pmReadBusy = false; }
}

$("pmScroll").addEventListener("scroll", () => {
  if (pmMode !== "reading" || pmReadTick) return;
  pmReadTick = true;
  requestAnimationFrame(() => {
    pmReadTick = false;
    if (pmMode !== "reading") return;
    pmExtendReading();
    /* The anchor is the first word under the top of the column — it is
       where fullscreen opens and what the pill names. Hit-testing one
       point beats walking thousands of spans per scroll frame. */
    const r = $("pmScroll").getBoundingClientRect();
    let node = null;
    if (document.caretRangeFromPoint)
      node = document.caretRangeFromPoint(r.left + r.width / 2, r.top + 110)
        ?.startContainer;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const w = el && el.closest && el.closest(".pm-w[data-i]");
    if (w) {
      pmAnchor = +w.dataset.i;
      pmPaintWhere();   // chapter + simulated page, live; no-op if same
    }
  });
}, { passive: true });

/* -- book pagination: windowed, probe-measured --------------------------- */

function pmPageHTML(page, folio) {
  if (!page) return `<div class="pm-page pm-blank"></div>`;
  const w = pmWords[page.start];
  const chapPage = w && w.chapStart;
  return `<div class="pm-page${chapPage ? " pm-chapter-page" : ""}">`
    + `<div class="pm-runhead"><span>${esc(book.title || "Spine")}</span>`
    + `<span>${esc(pmChapterName(w ? w.chap : 0).split(/\s+[—–-]\s+/)[0])}</span></div>`
    + pmFlowHTML(page.start, page.end)
    + (folio ? `<div class="pm-folio">${folio}</div>` : "")
    + "</div>";
}

/* Largest word range starting at `start` that fits the page box, capped
   at the next chapter (a chapter always opens a fresh page). Binary
   search against a hidden probe at exact page size: ~9 small layouts of
   a few hundred words, never the whole book. */
function pmPaginateFrom(start) {
  const total = pmWords.length;
  const cap = Math.min(pmNextChapStart(start), start + 900, total);
  if (!pmProbe) {
    pmProbe = document.createElement("div");
    pmProbe.className = "pm-slot pm-probe";
    $("pmBook").appendChild(pmProbe);
  }
  pmProbe.style.width = pmPageW + "px";
  pmProbe.style.height = pmPageH + "px";
  let lo = start + 1, hi = cap, best = start + 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    pmProbe.innerHTML = pmPageHTML({ start, end: mid }, "");
    const probePage = pmProbe.firstChild;
    let contentH = probePage.scrollHeight;
    const lastEl = probePage.lastElementChild;
    if (lastEl) {
      const pr = probePage.getBoundingClientRect();
      const lr = lastEl.getBoundingClientRect();
      if (lr.height) contentH = Math.max(contentH, lr.bottom - pr.top + 48);
    }
    if (contentH <= pmPageH + 1) {
      best = mid; lo = mid + 1;
    } else hi = mid - 1;
  }
  pmProbe.innerHTML = "";
  return { start, end: Math.max(start + 1, best) };
}

const pmAvgWords = () => pmPages.length
  ? pmPages.reduce((a, p) => a + (p.end - p.start), 0) / pmPages.length
  : 320;

/* The page ending exactly at targetStart. Paginate forward from an
   estimate and shift the estimate by the overshoot until a break lands
   on the target; chapter boundaries make this converge quickly. The
   fallback underfills rather than overflowing (clipped words are lost
   words; a short page is just a short page). */
function pmPrevPages(targetStart) {
  if (targetStart <= 0) return [];
  const avg = pmAvgWords();
  let guess = Math.max(0, targetStart - Math.round(avg * 1.15));
  for (let attempt = 0; attempt < 8; attempt++) {
    const collected = [];
    let at = guess;
    while (at < targetStart) {
      const page = pmPaginateFrom(at);
      collected.push(page);
      at = page.end;
    }
    const diff = at - targetStart;
    if (diff === 0) return collected.slice(-2);
    const next = Math.max(0, guess - diff);
    if (next === guess) break;
    guess = next;
  }
  let boundary = 0;
  for (const c of pmChapStarts) if (c.word < targetStart) boundary = c.word;
  const start = Math.max(boundary,
    Math.min(targetStart - 1, targetStart - Math.round(avg * 0.92)));
  return [{ start, end: targetStart }];
}

function pmEnsurePages() {
  const total = pmWords.length;
  const wantAhead = pmCur + (pmSpread ? 4 : 3);
  while (pmPages.length <= wantAhead
         && pmPages[pmPages.length - 1].end < total)
    pmPages.push(pmPaginateFrom(pmPages[pmPages.length - 1].end));
  const wantBehind = pmSpread ? 2 : 1;
  while (pmCur < wantBehind && pmPages[0].start > 0) {
    const prev = pmPrevPages(pmPages[0].start);
    if (!prev.length) break;
    pmPages = prev.concat(pmPages);
    pmCur += prev.length;
    pmSeq0 = Math.max(1, pmSeq0 - prev.length);
  }
}

function pmSafeInsets() {
  const cs = getComputedStyle(document.documentElement);
  const px = name => {
    const v = parseFloat(cs.getPropertyValue(name));
    return Number.isFinite(v) ? v : 0;
  };
  return { t: px("--safe-t"), b: px("--safe-b") };
}

function pmLayoutBook(anchor) {
  pmCancelTurn();
  const w = innerWidth, h = innerHeight;
  const safe = pmSafeInsets();
  pmSpread = w >= 680;
  pmPageW = pmSpread ? w / 2 : w;   // no centre spine line to reserve
  /* Top strip is pure padding protecting the status-bar area —
     no divider line; the centred chapter head lives in it.
     Mirrors --pm-strip in CSS. */
  const strip = Math.max(safe.t, 34);
  pmPageH = Math.max(200, h - strip - safe.b);
  const spread = $("pmSpread");
  spread.classList.toggle("pm-single", !pmSpread);
  for (const slot of [$("pmSlotL"), $("pmSlotR")]) {
    slot.style.width = pmPageW + "px";
    slot.style.height = pmPageH + "px";
  }
  $("pmSlotL").style.display = pmSpread ? "" : "none";
  pmPages = [pmPaginateFrom(anchor)];
  pmCur = 0;
  pmEnsurePages();
  /* Folios are pages of this layout, estimated from the anchor: exact
     increments as you turn, an honest approximation of where in the
     book that is (the window never paginates from page one). */
  const avg = pmAvgWords();
  pmSeq0 = Math.max(1, Math.round(anchor / avg) + 1);
  pmRenderBook();
  pmEnsurePages();
  pmRenderBook();
}

function pmRenderBook() {
  const folio = i => pmSeq0 + i;
  $("pmSlotL").innerHTML = pmSpread
    ? pmPageHTML(pmPages[pmCur], folio(pmCur)) : "";
  const right = pmSpread ? pmCur + 1 : pmCur;
  $("pmSlotR").innerHTML = pmPageHTML(pmPages[right], folio(right));
  if (pmPages[pmCur]) pmAnchor = pmPages[pmCur].start;
  const w = pmWords[pmAnchor];
  const total = Math.max(folio(pmPages.length - 1),
    Math.round(pmWords.length / pmAvgWords()));
  const stripHead = $("pmStripHead");
  if (stripHead) {
    const cur = pmPages[pmCur];
    const cw = cur && pmWords[cur.start];
    stripHead.textContent = cw && cw.chapStart
      ? (book.title || "Spine")
      : (w ? pmChapterName(w.chap).split(/\s+[—–-]\s+/)[0] : "");
  }
  $("pmFsWhere").innerHTML =
    `<b>${esc(w ? pmChapterName(w.chap) : "")}</b> · p. ${folio(pmCur)}`
    + (pmSpread && pmPages[pmCur + 1] ? `–${folio(pmCur + 1)}` : "")
    + ` / ~${total}`;
}

/* -- the leaf turn -------------------------------------------------------- */

function pmCancelTurn() {
  if (pmDrag) { pmDrag.els.forEach(el => el.remove()); pmDrag = null; }
  pmTurning = false;
  $("pmSpread").querySelectorAll(".pm-turn,.pm-cast,.pm-foldlight,.pm-crest,.pm-gl")
    .forEach(el => el.remove());
}

/* Corner peel, Apple Books style — the corner lifts diagonally and
   the flap is the triangular corner region, as in the reference.

   Why this shape (2026-12-21, after studying other people's code):
   the previous build wrapped the sheet around a constant-radius
   cylinder along the diagonal fold axis, rendered as DOM strips.
   A real corner peel is conical — bend radius tapers to nothing
   where the fold meets the page edges — so a constant cylinder
   only ever covered a narrow band along the fold plus a small
   back-plane triangle near the tip. The rest of the flap triangle
   was uncovered: the next page showed through and the flap read
   translucent/ghostly, with a hard wedge at the edge. Debug
   renders (solid-colour faces) proved the coverage gap.

   Existing implementations avoid this by construction. turn.js
   (non-commercial BSD, read for understanding only) and StPageFlip
   (MIT) keep the sheet as ONE opaque reflected flap — fold line is
   the perpendicular bisector of corner -> held point, flap material
   mirrored across it — and fake the bend with lighting gradients
   and a soft shadow. WebGL curl shaders (e.g. Timace UI page-curl,
   ittybitty page-curl, MIT) classify every pixel (flat front /
   cylinder band / turned-over back / revealed) so coverage is
   complete by construction; their shading is the part worth
   borrowing: front darkens toward the fold, back is paper with
   print faintly through it (~0.1), brightest at the crest where
   it faces the light, shadow decaying exponentially past the
   fold onto the revealed page. Radius there is small (~36px) and
   grows with pull; the held corner sweeps in an arc toward
   mid-height. No code copied; principles reimplemented for DOM
   text, which stays crisp (no rasterised texture). */
function pmShadeAt(phi, lift) {
  /* Lighting across the bend as a function of tangent angle, kept
     for the harness: front darkens turning away, crest lightens,
     back settles. Continuous everywhere — no step at edge-on. */
  const front = -(0.05 + 0.17 * Math.pow(Math.max(0, Math.sin(phi)), 1.5));
  const crestK = 0.16 * Math.exp(-Math.pow((phi - 2.05) / 0.55, 2));
  const fallK = 0.10 * Math.pow(Math.max(0, phi - Math.PI / 2) / (Math.PI / 2), 2);
  const back = crestK - fallK;
  let k = (phi - (Math.PI / 2 - 0.35)) / 0.7;
  k = Math.max(0, Math.min(1, k)); k = k * k * (3 - 2 * k);
  return (front + (back - front) * k) * lift;
}
function pmClipHalfPlane(poly, mx, my, ux, uy, keepPositive) {
  const out = [];
  const side = p => (p[0] - mx) * ux + (p[1] - my) * uy;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = side(a), db = side(b);
    const ina = keepPositive ? da >= -0.01 : da <= 0.01;
    const inb = keepPositive ? db >= -0.01 : db <= 0.01;
    if (ina) out.push(a);
    if (ina !== inb) {
      const k = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
    }
  }
  return out;
}
function pmCurlGeometry(cx, cy, dx, dy, x0, w, h, bend) {
  const vx = dx - cx, vy = dy - cy;
  const len = Math.hypot(vx, vy);
  const rect = [[x0, 0], [x0 + w, 0], [x0 + w, h], [x0, h]];
  if (len < 0.5)
    return { front: rect, flap: [], matrix: null, fold: null, lift: 0,
             radius: 0, ux: 0, uy: 0 };
  const ux = vx / len, uy = vy / len;
  const lift = Math.min(1, len / (2 * w));
  if (bend == null) bend = Math.sin(lift * Math.PI);
  /* Bend radius only sets the width of the lighting gradient now;
     the sheet itself is the reflected flap, opaque everywhere. */
  const R = Math.max(0, Math.min(1, bend)) * Math.min(w * 0.11, 48);
  /* Flat fold: fold line is the perpendicular bisector of
     corner -> held point, so reflecting the flap material across
     it lands the corner exactly on the held point and the flap
     silhouette meets the page edges where the fold does — the
     reference composition. */
  const qc = len / 2;
  const mx = cx + ux * qc, my = cy + uy * qc;
  /* Bow the fold edge toward the corner mid-fold: a real sheet's
     fold silhouette curves (conical bend), a straight diagonal
     reads as a rigid triangle. Front and flap share the same
     bowed edge so they meet exactly with no gap. */
  const bowPoly = (poly, amt) => {
    if (!amt || poly.length < 2) return poly;
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      out.push(a);
      const da = Math.abs((a[0] - mx) * ux + (a[1] - my) * uy);
      const db = Math.abs((b[0] - mx) * ux + (b[1] - my) * uy);
      if (da < 1.5 && db < 1.5) {
        for (let k = 1; k < 10; k++) {
          const t = k / 10, off = amt * Math.sin(Math.PI * t);
          out.push([a[0] + (b[0] - a[0]) * t - ux * off,
                    a[1] + (b[1] - a[1]) * t - uy * off]);
        }
      }
    }
    return out;
  };
  const bow = Math.min(20, w * 0.05) * Math.min(1, bend);
  const front = bowPoly(pmClipHalfPlane(rect, mx, my, ux, uy, true), bow);
  /* Flap bow is negated in material coords: reflection reverses
     it, so the two fold boundaries meet instead of sitting
     2*bow apart (Astra review, verified 39px at mid-turn). */
  const flap = bowPoly(pmClipHalfPlane(rect, mx, my, ux, uy, false), -bow);
  /* Reflection across the fold line: A = I - 2uu^T, b = 2(m.u)u;
     element at left:x0, transform-origin 0 0. */
  const a = 1 - 2 * ux * ux, bq = -2 * ux * uy, d = 1 - 2 * uy * uy;
  const mdotu = mx * ux + my * uy;
  const bx = 2 * mdotu * ux, by = 2 * mdotu * uy;
  const tx = bx - x0 + a * x0, ty = by + bq * x0;
  const onLine = pmClipHalfPlane(rect, mx, my, ux, uy, true)
    .filter(p => Math.abs((p[0] - mx) * ux + (p[1] - my) * uy) < 1.5);
  const fold = onLine.length >= 2
    ? [onLine[0], onLine[onLine.length - 1]] : null;
  return { front, flap, radius: R, qc, fold, mx, my, ux, uy, lift,
           tip: [dx, dy], matrix: [a, bq, bq, d, tx, ty] };
}
const pmPolyCSS = (poly, x0) => poly.length
  ? `polygon(${poly.map(p => `${(p[0] - x0).toFixed(1)}px ${p[1].toFixed(1)}px`).join(",")})`
  : "polygon(0 0,0 0,0 0)";

/* Flap clip as a path with the corner tip rounded: a real sheet's
   tip softens in the bend, a polygon point reads as a sharp kite.
   The corner vertex is replaced by a quadratic curve between
   points 20px along its two edges. */
const pmFlapCSS = (poly, x0, corner) => {
  if (!poly.length) return "polygon(0 0,0 0,0 0)";
  const n = poly.length;
  let ci = -1;
  for (let i = 0; i < n; i++)
    if (Math.hypot(poly[i][0] - corner.x, poly[i][1] - corner.y) < 1.5) ci = i;
  if (ci < 0) return pmPolyCSS(poly, x0);
  const toward = (p, q, d) => {
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const k = Math.min(d, L * 0.45) / L;
    return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
  };
  const c = poly[ci];
  const pIn = toward(c, poly[(ci + n - 1) % n], 20);
  const pOut = toward(c, poly[(ci + 1) % n], 20);
  const pt = p => `${(p[0] - x0).toFixed(1)} ${p[1].toFixed(1)}`;
  let d = "";
  for (let k = 0; k < n; k++) {
    const i = (ci + 1 + k) % n;
    if (k === 0) d += `M${pt(pOut)}L${pt(poly[i])}`;
    else if (i === ci) d += `L${pt(pIn)}Q${pt(c)} ${pt(pOut)}`;
    else d += `L${pt(poly[i])}`;
  }
  return `path("${d}Z")`;
};

/* -- WebGL turning leaf ----------------------------------------------------
 * Astra's review (2026-12-21) was right on every point, verified
 * against this code: the reflected flap is flat (curvature faked by
 * clip + gradients), the bowed fold edge separates by 2*bow after
 * reflection (39px at mid-turn on a 390px page), the corner-rounding
 * path skips a vertex, a 16px finger drag from screen centre moved
 * the corner 211px (27% progress, past the 16% commit threshold),
 * cast/trough shadows peak at 4.5%/2.4% effective opacity, and the
 * backside text is mirrored twice in single-page mode. Gradients
 * cannot fix a sheet that never bends, so the turning leaf is now a
 * WebGL mesh with conical deformation; stationary pages stay DOM.
 *
 * Deformation: fold/tangent line offset from the corner->held
 * bisector by pi*R/2 (the arc consumption), so the corner lands
 * exactly on the held point. Material past the tangent line wraps a
 * cylinder whose radius tapers toward the fold endpoints (conical:
 * a real peel's bend radius dies where the fold meets the page
 * edges), then runs flat as the back. Normals from grid neighbours,
 * directional lighting in the fragment shader, shadow is the mesh
 * projected from its elevation with jittered soft copies.
 *
 * Texture: SVG foreignObject snapshots taint the canvas in Chromium
 * (verified in the harness), so the page is rasterised by walking
 * its text nodes and drawing each at its laid-out rect — word spans
 * carry the justified positions, so the texture matches the DOM
 * page underneath pixel for pixel in layout. Synchronous, a few ms.
 * If WebGL or the snapshot fails, the opaque DOM sheet below is the
 * fallback, with the seam/corner/mirror/shadow bugs fixed there too. */
const PM_GL_NX = 44, PM_GL_NY = 34;
let pmGLProg = null, pmGLCanvas = null, pmGLCtx = null, pmGLFailed = false;
const pmTexCache = new Map();
let pmSnapMs = 0;

function pmSnapshotPage(html, W, H) {
  const t0 = performance.now();
  const holder = document.createElement("div");
  holder.style.cssText = `position:absolute;left:-9999px;top:0;width:${W}px;`
    + `height:${H}px;overflow:hidden;pointer-events:none`;
  holder.innerHTML = html;
  $("pmBook").appendChild(holder);
  try {
    const page = holder.firstElementChild;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const c = document.createElement("canvas");
    c.width = Math.round(W * scale); c.height = Math.round(H * scale);
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);
    const pageCS = getComputedStyle(page);
    ctx.fillStyle = pageCS.backgroundColor;
    ctx.fillRect(0, 0, W, H);
    const base = page.getBoundingClientRect();
    /* Painted boxes (chapter rule, accents): any descendant with a
       non-transparent background that is not a text container. */
    for (const el of page.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none") continue;
      const bg = cs.backgroundColor;
      if (!bg || bg === "transparent" || /rgba\(0, 0, 0, 0\)/.test(bg)) continue;
      if (el.children.length && el.textContent.trim()) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.height) {
        ctx.fillStyle = bg;
        ctx.fillRect(r.left - base.left, r.top - base.top, r.width, r.height);
      }
    }
    const styleCache = new Map();
    const csOf = el => {
      if (!styleCache.has(el)) styleCache.set(el, getComputedStyle(el));
      return styleCache.get(el);
    };
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue;
      if (!text || !text.trim()) continue;
      const parent = node.parentElement;
      const cs = csOf(parent);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      if (!rects.length) continue;
      const fs = parseFloat(cs.fontSize) || 16;
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${fs}px ${cs.fontFamily}`;
      ctx.fillStyle = cs.color;
      ctx.textBaseline = "alphabetic";
      try { ctx.letterSpacing = cs.letterSpacing === "normal" ? "0px" : cs.letterSpacing; } catch (e) {}
      let alpha = 1, el = parent;
      while (el && el !== page) { alpha *= parseFloat(csOf(el).opacity) || 1; el = el.parentElement; }
      ctx.globalAlpha = alpha;
      const shown = cs.textTransform === "uppercase" ? text.toUpperCase() : text;
      /* One rect per line fragment. Word spans are single-line; a
         wrapped span (hyphenated) draws at its first fragment. */
      const r = rects[0];
      if (!r.width) continue;
      const align = cs.textAlign;
      let x = r.left - base.left;
      if (align === "center") x += (r.width - ctx.measureText(shown.trim()).width) / 2;
      else if (align === "right" || align === "end")
        x += r.width - ctx.measureText(shown.trim()).width;
      ctx.fillText(shown, x, r.top - base.top + r.height / 2 + fs * 0.36);
    }
    ctx.globalAlpha = 1;
    pmSnapMs = performance.now() - t0;
    return c;
  } finally {
    holder.remove();
  }
}

function pmGLInit() {
  if (pmGLFailed) return null;
  if (pmGLCtx) return pmGLCtx;
  try {
    pmGLCanvas = document.createElement("canvas");
    pmGLCanvas.className = "pm-gl";
    const gl = pmGLCanvas.getContext("webgl", {
      alpha: true, antialias: true, depth: true, premultipliedAlpha: false,
    }) || pmGLCanvas.getContext("experimental-webgl");
    if (!gl) { pmGLFailed = true; return null; }
    const vs = `precision mediump float;
      attribute vec3 aPos; attribute vec3 aNorm; attribute vec2 aUv;
      varying vec3 vNorm; varying vec2 vUv; varying float vZ;
      uniform vec2 uSpread; uniform float uShadow;
      void main(){
        vNorm = aNorm; vUv = aUv; vZ = aPos.z;
        vec2 xy = aPos.xy;
        if (uShadow > 0.5) xy += vec2(0.35, 0.55) * aPos.z * 0.55;
        float persp = 1500.0 / (1500.0 - (uShadow > 0.5 ? 0.0 : aPos.z));
        vec2 clip = vec2(xy.x / uSpread.x * 2.0 - 1.0,
                         1.0 - xy.y / uSpread.y * 2.0);
        clip = (clip - vec2(0.0)) * persp;
        gl_Position = vec4(clip, -aPos.z / 1200.0, 1.0);
      }`;
    const fs = `precision mediump float;
      varying vec3 vNorm; varying vec2 vUv; varying float vZ;
      uniform sampler2D uFront; uniform sampler2D uBack;
      uniform float uShadow; uniform float uBackMix; uniform vec3 uPaper;
      uniform float uBackAlpha;
      uniform float uDark;
      void main(){
        if (uShadow > 0.5) {
          float a = 0.11 * clamp(vZ / 110.0, 0.0, 1.0);
          gl_FragColor = vec4(0.0, 0.0, 0.0, a);
          return;
        }
        vec3 n = normalize(vNorm);
        if (!gl_FrontFacing) n = -n;
        vec3 L = normalize(vec3(-0.38, -0.55, 0.74));
        float diff = max(dot(n, L), 0.0);
        vec3 V = vec3(0.0, 0.0, 1.0);
        vec3 Hv = normalize(L + V);
        float spec = pow(max(dot(n, Hv), 0.0), 22.0) * 0.22;
        float light = 0.88 + 0.18 * diff;
        vec4 tex;
        if (gl_FrontFacing) {
          tex = texture2D(uFront, vUv);
        } else {
          vec2 buv = vec2(mix(vUv.x, 1.0 - vUv.x, uBackMix), vUv.y);
          vec4 back = texture2D(uBack, buv);
          tex = vec4(mix(uPaper, back.rgb, back.a * uBackAlpha), 1.0);
        }
        vec3 col = tex.rgb * light + spec * (uDark > 0.5 ? 0.55 : 1.0);
        gl_FragColor = vec4(col, 1.0);
      }`;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(prog));
    const idx = [];
    for (let j = 0; j < PM_GL_NY; j++) for (let i = 0; i < PM_GL_NX; i++) {
      const a = j * (PM_GL_NX + 1) + i, b = a + 1, c = a + PM_GL_NX + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    pmGLProg = {
      prog, idxBuf, count: idx.length,
      aPos: gl.getAttribLocation(prog, "aPos"),
      aNorm: gl.getAttribLocation(prog, "aNorm"),
      aUv: gl.getAttribLocation(prog, "aUv"),
      uSpread: gl.getUniformLocation(prog, "uSpread"),
      uShadow: gl.getUniformLocation(prog, "uShadow"),
      uFront: gl.getUniformLocation(prog, "uFront"),
      uBack: gl.getUniformLocation(prog, "uBack"),
      uBackMix: gl.getUniformLocation(prog, "uBackMix"),
      uPaper: gl.getUniformLocation(prog, "uPaper"),
      uDark: gl.getUniformLocation(prog, "uDark"),
      uBackAlpha: gl.getUniformLocation(prog, "uBackAlpha"),
      posBuf: gl.createBuffer(), normBuf: gl.createBuffer(), uvBuf: gl.createBuffer(),
    };
    const uvs = new Float32Array((PM_GL_NX + 1) * (PM_GL_NY + 1) * 2);
    let k = 0;
    for (let j = 0; j <= PM_GL_NY; j++) for (let i = 0; i <= PM_GL_NX; i++) {
      uvs[k++] = i / PM_GL_NX; uvs[k++] = j / PM_GL_NY;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, pmGLProg.uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
    pmGLCtx = gl;
    return gl;
  } catch (e) {
    console.warn("[page-mode] WebGL leaf unavailable, DOM sheet fallback", e);
    pmGLFailed = true;
    return null;
  }
}

function pmGLTexture(gl, canvas) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  return tex;
}

/* Conical deformation of the leaf mesh. Pure: material grid in,
   positions + normals out. Corner lands on (dx,dy) by construction. */
function pmDeformLeaf(t, dx, dy, p) {
  const W = t.w, H = t.h, C = t.corner;
  const vx = dx - C.x, vy = dy - C.y;
  const len = Math.hypot(vx, vy);
  const nx = PM_GL_NX + 1, ny = PM_GL_NY + 1;
  const pos = new Float32Array(nx * ny * 3);
  if (len < 0.5) {
    let k = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      pos[k++] = t.x0 + W * i / PM_GL_NX;
      pos[k++] = H * j / PM_GL_NY;
      pos[k++] = 0;
    }
    return pos;
  }
  const ux = vx / len, uy = vy / len;
  const ax = -uy, ay = ux;                       // fold axis direction
  const lift = Math.sin(Math.PI * Math.max(0, Math.min(1, p)));
  let R = Math.min(W * 0.095, 40) * Math.pow(Math.max(lift, 0.0001), 0.6);
  R = Math.min(R, len / Math.PI * 0.92);
  /* Fold segment endpoints (tangent line clipped to the page rect),
     for the conical taper. One refinement pass: taper at the corner
     sets Rc, and the tangent offset uses Rc so the corner lands
     exactly on the held point. */
  const foldEnds = a => {
    const A0x = C.x + ux * a, A0y = C.y + uy * a;
    let s0 = -1e9, s1 = 1e9;
    const clipAxis = (p0, d, lo, hi) => {
      if (Math.abs(d) < 1e-9) return p0 >= lo && p0 <= hi;
      let ta = (lo - p0) / d, tb = (hi - p0) / d;
      if (ta > tb) [ta, tb] = [tb, ta];
      s0 = Math.max(s0, ta); s1 = Math.min(s1, tb);
      return s0 <= s1;
    };
    clipAxis(A0x, ax, t.x0, t.x0 + W);
    clipAxis(A0y, ay, 0, H);
    return [A0x, A0y, s0, s1];
  };
  const taperAt = (s, s0, s1) => {
    const fl = Math.max(1, s1 - s0);
    const e = Math.min(s - s0, s1 - s);
    let k = Math.max(0, Math.min(1, e / (fl * 0.26)));
    k = k * k * (3 - 2 * k);
    return 0.48 + 0.52 * k;
  };
  let a = len / 2 + Math.PI * R / 2;
  let [A0x, A0y, s0, s1] = foldEnds(a);
  const sCorner = (C.x - A0x) * ax + (C.y - A0y) * ay;
  const Rc = R * taperAt(sCorner, s0, s1);
  a = len / 2 + Math.PI * Rc / 2;
  [A0x, A0y, s0, s1] = foldEnds(a);
  let k = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const px = t.x0 + W * i / PM_GL_NX;
    const py = H * j / PM_GL_NY;
    const q = a - ((px - C.x) * ux + (py - C.y) * uy);
    if (q <= 0 || R < 0.5) {
      pos[k++] = px; pos[k++] = py; pos[k++] = 0;
      continue;
    }
    const s = (px - A0x) * ax + (py - A0y) * ay;
    const Rl = Math.max(2, R * taperAt(s, s0, s1));
    const theta = q / Rl;
    const pfx = px + ux * q, pfy = py + uy * q;   // tangent-line projection
    if (theta <= Math.PI) {
      pos[k++] = pfx - ux * Rl * Math.sin(theta);
      pos[k++] = pfy - uy * Rl * Math.sin(theta);
      pos[k++] = Rl * (1 - Math.cos(theta));
    } else {
      pos[k++] = pfx + ux * (q - Math.PI * Rl);
      pos[k++] = pfy + uy * (q - Math.PI * Rl);
      pos[k++] = 2 * Rl;
    }
  }
  return pos;
}

function pmMeshNormals(pos) {
  const nx = PM_GL_NX + 1, ny = PM_GL_NY + 1;
  const norm = new Float32Array(pos.length);
  const P = (i, j) => {
    i = Math.max(0, Math.min(PM_GL_NX, i));
    j = Math.max(0, Math.min(PM_GL_NY, j));
    const o = (j * nx + i) * 3;
    return [pos[o], pos[o + 1], pos[o + 2]];
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const [x1, y1, z1] = P(i + 1, j), [x0, y0, z0] = P(i - 1, j);
    const [x3, y3, z3] = P(i, j + 1), [x2, y2, z2] = P(i, j - 1);
    const tx = x1 - x0, ty = y1 - y0, tz = z1 - z0;
    const bx = x3 - x2, by = y3 - y2, bz = z3 - z2;
    let gx = ty * bz - tz * by, gy = tz * bx - tx * bz, gz = tx * by - ty * bx;
    const gl2 = Math.hypot(gx, gy, gz) || 1;
    gx /= gl2; gy /= gl2; gz /= gl2;
    if (gz < 0 && Math.abs(gz) > 0.2) { gx = -gx; gy = -gy; gz = -gz; }
    const o = (j * nx + i) * 3;
    norm[o] = gx; norm[o + 1] = gy; norm[o + 2] = gz;
  }
  return norm;
}

function pmDrawLeafGL(t, dx, dy, p) {
  const gl = t.gl, pr = pmGLProg;
  const spreadW = pmSpread ? 2 * t.w : t.w;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (pmGLCanvas.width !== Math.round(spreadW * dpr)
      || pmGLCanvas.height !== Math.round(t.h * dpr)) {
    pmGLCanvas.width = Math.round(spreadW * dpr);
    pmGLCanvas.height = Math.round(t.h * dpr);
    pmGLCanvas.style.width = spreadW + "px";
    pmGLCanvas.style.height = t.h + "px";
  }
  gl.viewport(0, 0, pmGLCanvas.width, pmGLCanvas.height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(pr.prog);
  const pos = pmDeformLeaf(t, dx, dy, p);
  const norm = pmMeshNormals(pos);
  gl.bindBuffer(gl.ARRAY_BUFFER, pr.posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(pr.aPos);
  gl.vertexAttribPointer(pr.aPos, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, pr.normBuf);
  gl.bufferData(gl.ARRAY_BUFFER, norm, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(pr.aNorm);
  gl.vertexAttribPointer(pr.aNorm, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, pr.uvBuf);
  gl.enableVertexAttribArray(pr.aUv);
  gl.vertexAttribPointer(pr.aUv, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pr.idxBuf);
  gl.uniform2f(pr.uSpread, spreadW, t.h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, t.texFront);
  gl.uniform1i(pr.uFront, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, t.texBack);
  gl.uniform1i(pr.uBack, 1);
  const dark = document.documentElement.getAttribute("data-theme") !== "light";
  gl.uniform1f(pr.uDark, dark ? 1 : 0);
  /* Spread: back texture is the next page, mirrored in material x so
     it reads correctly when landed (uBackMix=1), fading in via the
     paper mix as the leaf lands. Single: back texture is the front
     page at low alpha over paper — print showing through, reversed
     because uBackMix=0 keeps material u. */
  const backFade = pmSpread
    ? 0.10 + 0.90 * Math.max(0, Math.min(1, (p - 0.45) / 0.55))
    : 0.09;   // single-page: print showing through paper
  gl.uniform1f(pr.uBackMix, pmSpread ? 1 : 0);
  const paper = dark ? [0.31, 0.29, 0.25] : [0.985, 0.975, 0.95];
  gl.uniform3f(pr.uPaper, paper[0], paper[1], paper[2]);
  gl.uniform1f(pr.uBackAlpha, backFade);
  gl.disable(gl.CULL_FACE);
  /* Shadow: elevation-projected mesh, jittered soft copies. */
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.uniform1f(pr.uShadow, 1);
  for (const [jx, jy] of [[0,0],[-11,4],[11,4],[-7,12],[7,12],[0,18],[-14,10],[14,10]]) {
    gl.uniform2f(pr.uSpread, spreadW, t.h);
    gl.viewport(jx * dpr, -jy * dpr, pmGLCanvas.width, pmGLCanvas.height);
    gl.drawElements(gl.TRIANGLES, pr.count, gl.UNSIGNED_SHORT, 0);
  }
  gl.viewport(0, 0, pmGLCanvas.width, pmGLCanvas.height);
  gl.disable(gl.BLEND);
  gl.depthMask(true);
  gl.enable(gl.DEPTH_TEST);
  gl.uniform1f(pr.uShadow, 0);
  gl.drawElements(gl.TRIANGLES, pr.count, gl.UNSIGNED_SHORT, 0);
  gl.disable(gl.DEPTH_TEST);
}

/* Corner target from a drag: 1:1 with the finger, spine-constrained.
   The old mapping pinned the corner to the finger's absolute x, so
   grabbing at screen centre teleported the corner 195px before the
   finger moved at all. Pure, exported for harness measurement. */
function pmCornerFromDrag(corner, grab, finger, dir, x0, W, H) {
  let dx = corner.x + (finger.x - grab.x);
  let dy = corner.y + (finger.y - grab.y);
  const minX = dir > 0 ? x0 - W : x0;
  const maxX = dir > 0 ? x0 + W : x0 + 2 * W;
  dx = Math.max(minX, Math.min(maxX, dx));
  dy = Math.max(-H * 0.12, Math.min(H * 1.12, dy));
  return { x: dx, y: dy };
}

/* The turning sheet and where its corner starts. Forward: right page
   of the spread (the only page when single), corner at its outer edge.
   Backward mirrors. Destination spread renders underneath first. */
function pmBuildLeaf(dir, cornerY) {
  pmEnsurePages();
  const step = pmSpread ? 2 : 1;
  const target = pmCur + dir * step;
  if (target < 0 || target >= pmPages.length) return null;
  const spread = $("pmSpread");
  const W = pmPageW, H = pmPageH;
  const x0 = pmSpread && dir > 0 ? W : 0;
  const top = cornerY != null && cornerY < H / 2;
  const corner = { x: dir > 0 ? x0 + W : x0, y: top ? 0 : H };
  const frontIdx = pmSpread ? (dir > 0 ? pmCur + 1 : pmCur) : pmCur;
  const backIdx = pmSpread ? (dir > 0 ? pmCur + 2 : pmCur - 1) : target;
  const frontHTML = pmPageHTML(pmPages[frontIdx], pmSeq0 + frontIdx);
  /* Single page: the flap's back is blank paper with the front text
     showing through faint and reversed (the reference); the next
     page is already underneath. Spread: the back is the next left
     page, real text that becomes readable as the leaf lands. */
  const backHTML = pmSpread
    ? pmPageHTML(pmPages[backIdx], pmSeq0 + backIdx) : frontHTML;
  /* WebGL leaf when available; DOM sheet is the fallback. Snapshot
     before the destination slots are overwritten. */
  const gl = pmGLInit();
  if (gl) {
    try {
      const texFront = pmGLTexture(gl, pmSnapshotPage(frontHTML, W, H));
      const texBack = pmGLTexture(gl, pmSnapshotPage(backHTML, W, H));
      if (pmSpread) {
        if (dir > 0) $("pmSlotR").innerHTML =
          pmPageHTML(pmPages[pmCur + 3], pmSeq0 + pmCur + 3);
        else $("pmSlotL").innerHTML =
          pmPageHTML(pmPages[pmCur - 2], pmSeq0 + pmCur - 2);
      } else {
        $("pmSlotR").innerHTML = pmPageHTML(pmPages[target], pmSeq0 + target);
      }
      spread.appendChild(pmGLCanvas);
      const t = { dir, target, gl, texFront, texBack,
                  els: [pmGLCanvas], x0, w: W, h: H, corner, top,
                  p: 0, dragPoint: null };
      pmLeafProgress(t, 0);
      return t;
    } catch (e) {
      console.warn("[page-mode] GL leaf failed, DOM fallback", e);
      pmGLFailed = true;
    }
  }
  const mk = cls => {
    const el = document.createElement("div");
    el.className = cls;
    el.style.left = x0 + "px";
    el.style.width = W + "px";
    el.style.height = H + "px";
    spread.appendChild(el);
    return el;
  };
  const cast = mk("pm-cast");
  cast.style.background = "rgba(0,0,0,.5)";
  cast.style.filter = "blur(28px)";
  const front = mk("pm-turn pm-front");
  front.innerHTML = frontHTML + `<div class="pm-sheen"></div>`;
  const back = mk("pm-turn pm-back");
  back.innerHTML = `<div class="pm-back-inner${pmSpread ? " pm-mirror" : ""}">` + backHTML
    + `</div><div class="pm-sheen"></div>`;
  const foldlight = document.createElement("div");
  foldlight.className = "pm-foldlight";
  spread.appendChild(foldlight);
  const crest = document.createElement("div");
  crest.className = "pm-crest";
  spread.appendChild(crest);
  if (pmSpread) {
    if (dir > 0) $("pmSlotR").innerHTML =
      pmPageHTML(pmPages[pmCur + 3], pmSeq0 + pmCur + 3);
    else $("pmSlotL").innerHTML =
      pmPageHTML(pmPages[pmCur - 2], pmSeq0 + pmCur - 2);
  } else {
    $("pmSlotR").innerHTML = pmPageHTML(pmPages[target], pmSeq0 + target);
  }
  const t = { dir, target, front, back, cast, foldlight, crest,
              els: [cast, front, back, foldlight, crest],
              sheens: [front.querySelector(".pm-sheen"),
                       back.querySelector(".pm-sheen")],
              x0, w: W, h: H, corner, top, p: 0, dragPoint: null };
  pmLeafProgress(t, 0);
  return t;
}

/* p is corner travel over the full 2W journey. Without a drag point
   the corner arcs: across, lifting toward mid-height and settling —
   the Apple path, not a straight hinge sweep. */
function pmLeafProgress(t, p, point) {
  t.p = p;
  const W = t.w, H = t.h;
  let dx, dy;
  if (point) { dx = point.x; dy = point.y; }
  else {
    dx = t.corner.x - t.dir * 2 * W * p;
    const arcY = Math.sin(Math.min(1, p) * Math.PI) * H * 0.21;
    dy = t.top ? arcY : H - arcY;
    if (p >= 1) dy = t.corner.y;
  }
  if (t.gl) { pmDrawLeafGL(t, dx, dy, p); return; }
  const lift = Math.sin(Math.min(1, Math.max(0, p)) * Math.PI);
  const g = pmCurlGeometry(t.corner.x, t.corner.y, dx, dy, t.x0, W, H,
                           Math.pow(lift, 0.65));
  t.front.style.clipPath = pmPolyCSS(g.front, t.x0);
  /* Backside text only: the paper itself is the opaque --pm-back
     background of the flap element, so nothing underneath can
     bleed through. Single page: faint reversed show-through.
     Spread: the back page's text fades in as the leaf lands. */
  const backOp = pmSpread
    ? 0.05 + 0.95 * Math.max(0, Math.min(1, (p - 0.55) / 0.45))
    : 0.07;
  t.back.style.setProperty("--pm-back-op", backOp.toFixed(3));
  const gradAng = (Math.atan2(g.uy || 0, g.ux || -t.dir) * 180 / Math.PI + 90);
  const gradLen = Math.abs(W * g.ux) + Math.abs(H * g.uy) || 1;
  const cDot = g.mx != null
    ? (t.x0 + W / 2 - g.mx) * g.ux + (H / 2 - g.my) * g.uy : 0;
  const fracAt = d => Math.max(0, Math.min(1, 0.5 + (d - cDot) / gradLen));
  const rgba = v => v >= 0 ? `rgba(255,255,255,${v.toFixed(3)})`
                           : `rgba(0,0,0,${(-v).toFixed(3)})`;
  if (g.matrix) {
    const m = `matrix(${g.matrix.map(v => v.toFixed(4)).join(",")})`;
    /* The flap: flap material reflected across the fold, opaque
       paper, corner landing exactly on the held point. */
    t.back.style.clipPath = pmFlapCSS(g.flap, t.x0, t.corner);
    t.back.style.transformOrigin = "0 0";
    t.back.style.transform = m;
    t.back.style.opacity = g.flap.length ? "1" : "0";
    /* Cast shadow: flap silhouette pushed toward the revealed
       corner and down a little, blurred wide — soft contact
       shadow on the page beneath, strongest mid-turn. */
    const shx = -g.ux * (10 + g.radius * 0.35);
    const shy = -g.uy * 10 + 7;
    t.cast.style.clipPath = pmFlapCSS(g.flap, t.x0, t.corner);
    t.cast.style.transform =
      `translate(${shx.toFixed(1)}px,${shy.toFixed(1)}px) ${m}`;
    t.cast.style.opacity = (0.24 * lift).toFixed(3);
  } else {
    t.back.style.opacity = "0";
    t.cast.style.opacity = "0";
  }
  /* Lighting, one model across front and flap (shader principle:
     front darkens approaching the fold; flap brightest at the
     crest just past the fold, settling darker toward the tip).
     Stops are mapped to material distance from the fold, so the
     gradient tracks the bend wherever the fold runs. */
  const R = Math.max(14, g.radius);
  const dark = document.documentElement.getAttribute("data-theme") !== "light";
  const dk = dark ? 0.45 : 1, lt = dark ? 1.25 : 1;
  const frontStops = [[0, -0.13 * dk], [R * 0.8, -0.06 * dk],
                      [R * 2.2, -0.015 * dk], [R * 4, 0]]
    .map(([d, v]) => `${rgba(v * lift)} ${(fracAt(d) * 100).toFixed(2)}%`);
  t.sheens[0].style.background =
    `linear-gradient(${gradAng.toFixed(1)}deg,${frontStops.join(",")})`;
  const qc = Math.max(g.qc || 1, 1);
  const backStops = [[qc, -0.07 * dk], [qc * 0.62, -0.02 * dk],
                     [R * 1.9, 0.05 * lt], [R * 0.85, 0.18 * lt],
                     [R * 0.3, 0.08 * lt], [0, -0.06 * dk]]
    .map(([q, v]) => `${rgba(v * lift)} ${(fracAt(-q) * 100).toFixed(2)}%`);
  t.sheens[1].style.background =
    `linear-gradient(${gradAng.toFixed(1)}deg,${backStops.join(",")})`;
  if (g.fold) {
    let [f1, f2] = g.fold;
    const ax = -g.uy, ay = g.ux;
    if ((f2[0] - f1[0]) * ax + (f2[1] - f1[1]) * ay < 0) [f1, f2] = [f2, f1];
    const fl = Math.hypot(f2[0] - f1[0], f2[1] - f1[1]);
    const foldAng = Math.atan2(f2[1] - f1[1], f2[0] - f1[0]) * 180 / Math.PI;
    /* Trough shadow on the revealed page along the fold, fading
       at the fold ends where the sheet still touches the page. */
    t.foldlight.style.width = fl.toFixed(1) + "px";
    t.foldlight.style.height = (34 + g.radius * 0.6).toFixed(1) + "px";
    t.foldlight.style.left = f1[0].toFixed(1) + "px";
    t.foldlight.style.top = f1[1].toFixed(1) + "px";
    t.foldlight.style.transform = `rotate(${foldAng.toFixed(2)}deg)`;
    t.foldlight.style.opacity = (0.34 * lift).toFixed(3);
    /* Crest highlight just past the fold on the flap side. */
    t.crest.style.width = fl.toFixed(1) + "px";
    t.crest.style.left = (f1[0] + g.ux * R * 0.55).toFixed(1) + "px";
    t.crest.style.top = (f1[1] + g.uy * R * 0.55).toFixed(1) + "px";
    t.crest.style.transform = `rotate(${foldAng.toFixed(2)}deg)`;
    t.crest.style.opacity = (0.38 * lift).toFixed(3);
  } else {
    t.foldlight.style.opacity = "0";
    t.crest.style.opacity = "0";
  }
}

function pmFinishLeaf(t, complete, fromP, velocity) {
  const toP = complete ? 1 : 0;
  /* Velocity-based release: a flick finishes fast, a slow drag past
     threshold settles at reading speed, a cancelled drag springs
     back. Duration from remaining corner travel over release speed. */
  const travelPx = Math.abs(toP - fromP) * 2 * t.w;
  const speed = Math.max(0.9, Math.min(3.2, Math.abs(velocity || 0)));
  const dur = Math.max(160, Math.min(PM_TURN_MS, travelPx / speed));
  const t0 = performance.now();
  /* Continue from wherever the finger left the corner, blending the
     drag point into the arc so release has no jump. */
  const startPoint = t.dragPoint;
  const stepFn = () => {
    const k = Math.max(0, Math.min(1, (performance.now() - t0) / dur));
    const e = complete ? 1 - Math.pow(1 - k, 3)
      : 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2); // settle
    const p = fromP + (toP - fromP) * e;
    if (startPoint && k < 1) {
      const W = t.w, H = t.h;
      const arcX = t.corner.x - t.dir * 2 * W * p;
      const arc = Math.sin(Math.min(1, p) * Math.PI) * H * 0.21;
      const arcY = t.top ? arc : H - arc;
      pmLeafProgress(t, p, {
        x: startPoint.x + (arcX - startPoint.x) * e,
        y: startPoint.y + (arcY - startPoint.y) * e });
    } else pmLeafProgress(t, p);
    if (k < 1) { requestAnimationFrame(stepFn); return; }
    t.els.forEach(el => el.remove());
    pmTurning = false;
    if (complete) pmCur = t.target;
    pmRenderBook();
    pmEnsurePages();
    pmRenderBook();
  };
  requestAnimationFrame(stepFn);
}

function pmTurn(dir, cornerY) {
  if (pmMode !== "book" || pmTurning) return false;
  if (pmReduced()) {                            // crossfade, no curl
    pmEnsurePages();
    const target = pmCur + dir * (pmSpread ? 2 : 1);
    if (target < 0 || target >= pmPages.length) return false;
    pmTurning = true;
    const spread = $("pmSpread");
    spread.style.transition = "opacity .16s ease";
    spread.style.opacity = "0";
    setTimeout(() => {
      pmCur = target;
      pmRenderBook(); pmEnsurePages(); pmRenderBook();
      spread.style.opacity = "1";
      setTimeout(() => { spread.style.transition = ""; pmTurning = false; }, 170);
    }, 170);
    return true;
  }
  const t = pmBuildLeaf(dir, cornerY);
  if (!t) return false;
  pmTurning = true;
  pmFinishLeaf(t, true, 0);
  return true;
}

/* Tap-edge (outer 22%), tap-centre for the pill, swipe, and drag-to-turn
   (the finger owns the leaf; release past ~32% or with velocity
   completes, otherwise it settles back). A second finger cancels the
   whole thing — that is the exit gesture's territory, not a turn. */
let pmPtr = null;
const pmPtrs = new Set();
$("pmBook").addEventListener("pointerdown", e => {
  if (pmMode !== "book" || e.target.closest("button")) return;
  pmPtrs.add(e.pointerId);
  if (pmPtrs.size > 1) {
    if (pmDrag && !pmTurning) { pmCancelTurn(); pmRenderBook(); }
    pmPtr = null;
    return;
  }
  pmPtr = { id: e.pointerId, x: e.clientX, y: e.clientY,
            t: performance.now(), lastX: e.clientX, lastT: performance.now(),
            vx: 0, dragging: false };
});
$("pmBook").addEventListener("pointermove", e => {
  if (!pmPtr || e.pointerId !== pmPtr.id || pmTurning) return;
  const now = performance.now();
  if (now > pmPtr.lastT)
    pmPtr.vx = (e.clientX - pmPtr.lastX) / (now - pmPtr.lastT);
  pmPtr.lastX = e.clientX; pmPtr.lastT = now;
  const dx = e.clientX - pmPtr.x, dy = e.clientY - pmPtr.y;
  if (!pmPtr.dragging) {
    if (Math.hypot(dx, dy) < 16 || Math.abs(dx) < 8
        || Math.abs(dx) < Math.abs(dy) * 0.55) return;
    if (pmReduced()) { pmPtr.dragging = true; return; }
    const safe = pmSafeInsets();
    const t = pmBuildLeaf(dx < 0 ? 1 : -1, pmPtr.y - safe.t);
    if (!t) { pmPtr = null; return; }
    pmDrag = t;
    pmPtr.dragging = true;
  }
  if (pmDrag) {
    /* Corner follows the finger 1:1 from where the grab started,
       spine-constrained. The old mapping pinned the corner to the
       finger's absolute x: grabbing at screen centre teleported it
       211px on a 16px drag and committed the turn (Astra review). */
    const safe = pmSafeInsets();
    const point = pmCornerFromDrag(
      pmDrag.corner,
      { x: pmPtr.x, y: pmPtr.y - safe.t },
      { x: e.clientX, y: e.clientY - safe.t },
      pmDrag.dir, pmDrag.x0, pmPageW, pmPageH);
    pmDrag.dragPoint = point;
    const travel = Math.abs(pmDrag.corner.x - point.x) / (2 * pmPageW);
    pmLeafProgress(pmDrag, Math.max(0, Math.min(1, travel)), point);
  }
});
function pmPtrEnd(e, cancelled) {
  pmPtrs.delete(e.pointerId);
  if (!pmPtr || e.pointerId !== pmPtr.id) return;
  const ptr = pmPtr;
  pmPtr = null;
  if (pmTurning) return;
  const dx = e.clientX - ptr.x, dy = e.clientY - ptr.y;
  const dt = performance.now() - ptr.t;
  if (pmDrag) {
    const t = pmDrag;
    pmDrag = null;
    const flick = Math.abs(ptr.vx) > 0.45
      && Math.sign(ptr.vx) === (t.dir > 0 ? -1 : 1);
    pmTurning = true;
    pmFinishLeaf(t, !cancelled && (t.p > 0.32 || (flick && t.p > 0.06)), t.p, ptr.vx);
    return;
  }
  if (cancelled) return;
  if (ptr.dragging || Math.abs(dx) > 46) {      // swipe (reduced motion)
    if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy))
      pmTurn(dx < 0 ? 1 : -1, ptr.y - pmSafeInsets().t);
    return;
  }
  if (dt > 500 || Math.hypot(dx, dy) > 12) return;
  const fx = e.clientX / Math.max(1, innerWidth);
  if (fx < 0.22) pmTurn(-1, e.clientY - pmSafeInsets().t);
  else if (fx > 0.78) pmTurn(1, e.clientY - pmSafeInsets().t);
  else pmToggleFsControls();
}
$("pmBook").addEventListener("pointerup", e => pmPtrEnd(e, false));
$("pmBook").addEventListener("pointercancel", e => pmPtrEnd(e, true));

function pmToggleFsControls() {
  const el = $("pmFsControls");
  if (el.classList.contains("show")) { pmHideFsControls(); return; }
  el.classList.add("show");
  clearTimeout(pmFsTimer);
  pmFsTimer = setTimeout(pmHideFsControls, 2600);
}
function pmHideFsControls() {
  clearTimeout(pmFsTimer);
  $("pmFsControls").classList.remove("show");
}
$("pmExitFs").onclick = () => { pmHideFsControls(); pmEnterReading(); };
let pmFsTapAt = 0;
const pmFsGo = () => {
  const now = performance.now();
  if (now - pmFsTapAt < 600) return;   // pointerup + click are one tap
  pmFsTapAt = now;
  pmEnterBook();
};
/* The pill itself is the fullscreen entry — no button inside it. A tap
   is one pointer, short and still: a scroll/drag starting on the pill
   (travel or time past the window) and any multi-finger touch (that is
   the exit/enter gesture's territory) must not fire it. */
let pmPillTap = null, pmPillSuppressUntil = 0;
const pmPillPtrs = new Set();
$("pmPill").addEventListener("pointerdown", e => {
  pmPillPtrs.add(e.pointerId);
  if (pmPillPtrs.size > 1) {
    pmPillTap = null;
    pmPillSuppressUntil = performance.now() + 900;
    return;
  }
  pmPillTap = { id: e.pointerId, x: e.clientX, y: e.clientY,
                t: performance.now() };
});
$("pmPill").addEventListener("pointermove", e => {
  if (pmPillTap && e.pointerId === pmPillTap.id
      && Math.hypot(e.clientX - pmPillTap.x, e.clientY - pmPillTap.y) > 12)
    pmPillTap = null;
});
$("pmPill").addEventListener("pointerup", e => {
  pmPillPtrs.delete(e.pointerId);
  const tap = pmPillTap;
  pmPillTap = null;
  if (!tap || tap.id !== e.pointerId) return;
  if (performance.now() - tap.t > 500
      || Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 12) return;
  if (e.pointerType === "touch" || e.pointerType === "pen") pmFsGo();
});
$("pmPill").addEventListener("pointercancel", e => {
  pmPillPtrs.delete(e.pointerId);
  if (pmPillTap && pmPillTap.id === e.pointerId) pmPillTap = null;
});
$("pmPill").addEventListener("click", () => {
  if (performance.now() < pmPillSuppressUntil) return;
  pmFsGo();   // mouse + keyboard; deduped against touch pointerup
});
$("btnBookMode").onclick = () =>
  pmMode === "normal" ? pmEnterReading() : pmExitToNormal();

/* -- multi-finger taps ------------------------------------------------------
 * Listening: two fingers into reading, three straight to fullscreen.
 * Reading: two fingers back, three fingers fullscreen. Fullscreen: two
 * or three fingers leave. One ladder, climbed and descended by count.
 *
 * 1.1.71 shipped a classifier that could almost never fire on a real
 * touchscreen: it required one touchstart *event* per finger
 * (land.length === max), but fingers landing together arrive as ONE
 * touchstart carrying both touches, so a natural two-finger tap recorded
 * land=[t] with max=2 and was rejected. The harness dispatched synthetic
 * per-finger events, so it passed there and failed on the Fold. The
 * windows were also too tight for a human tap (land <=120ms apart, lift
 * within 400ms, travel <=24px), and .pm-scroll had no touch-action, so
 * the WebView could claim the second finger for pinch-zoom and cancel
 * the touch sequence outright.
 *
 * Now: land times are recorded per touch identifier, windows are human
 * (land within 300ms, whole tap within 800ms, travel <=36px), a
 * touchcancel that still looks like a tap counts (the browser claiming
 * the gesture is not the reader changing their mind), and CSS sets
 * touch-action:pan-y on the reading scroller so pinch-zoom never claims
 * the second finger in the first place. Pure classifier, exported for
 * the harness tests. */
function pmClassifyTap(g) {
  if (!g || g.moved || g.max < 2 || g.max > 3) return 0;
  const lands = g.land || [];
  if (lands.length < g.max) return 0;
  if (Math.max(...lands) - Math.min(...lands) > 300) return 0;
  if (g.end - g.start > 800) return 0;
  return g.max;
}
/* Pure state x count -> destination, exported for harness tests. */
function pmGestureAction(mode, n) {
  if (mode === "normal") return n === 2 ? "reading" : n === 3 ? "book" : null;
  if (mode === "reading") return n === 2 ? "normal" : n === 3 ? "book" : null;
  if (mode === "book") return (n === 2 || n === 3) ? "reading" : null;
  return null;
}
let pmTap = null;
function pmTapFinish(cancelled) {
  if (!pmTap) return;
  const g = pmTap;
  pmTap = null;
  g.end = performance.now();
  const n = pmClassifyTap(g);
  if (!n) return;
  /* Symmetric and forgiving, one ladder: listening two->reading,
     three->fullscreen; reading two->back, three->fullscreen;
     fullscreen either count leaves to reading, never a trap.
     n is the max fingers seen, so one finger lifting early cannot
     turn a three-finger tap into a two-finger one. */
  const dest = pmGestureAction(pmMode, n);
  if (!dest) return;
  pmLearned(pmMode === "book" ? "spine.pm.three" : "spine.pm.gestures");
  if (dest === "reading") {
    if (pmMode === "book") pmHideFsControls();
    pmEnterReading();
  } else if (dest === "book") pmEnterBook();
  else pmExitToNormal();
}
addEventListener("touchstart", e => {
  /* Listening view: the gesture lives on the transcript only, so
     drawer interactions, transport buttons and inputs keep their
     own multi-touch behaviour. Single-finger tap-to-seek and
     scroll are untouched — tracking only ever *claims* the touch
     once a second finger is down (preventDefault below), which
     also suppresses the stray word-click a two-finger tap would
     otherwise leave behind. */
  if (pmMode === "normal") {
    if ($("drawer").classList.contains("open")) return;
    if (!e.target.closest || !e.target.closest("#reader")) return;
    if (e.target.closest("input,textarea,select,button")) return;
  }
  const now = performance.now();
  /* A stale half-gesture (missed touchend, long scroll) must not poison
     the next tap: start fresh if the last one is old or already moved. */
  if (pmTap && (now - pmTap.start > 1200 || pmTap.moved)) pmTap = null;
  if (!pmTap) pmTap = { max: 0, start: now, land: [], pts: new Map(),
                        moved: false, end: 0 };
  pmTap.max = Math.max(pmTap.max, e.touches.length);
  for (const t of e.touches) {
    if (!pmTap.pts.has(t.identifier)) {
      pmTap.pts.set(t.identifier, [t.clientX, t.clientY]);
      pmTap.land.push(now);
    }
  }
  /* Second/third finger down: this is an exit gesture, not a scroll or
     a pinch. Claim it so the scroller/zoom cannot take it away. */
  if (e.touches.length >= 2 && e.cancelable) e.preventDefault();
}, { passive: false });
addEventListener("touchmove", e => {
  if (!pmTap) return;
  for (const t of e.touches) {
    const o = pmTap.pts.get(t.identifier);
    if (o && Math.hypot(t.clientX - o[0], t.clientY - o[1]) > 36)
      pmTap.moved = true;
  }
  if (pmTap.max >= 2 && !pmTap.moved && e.cancelable) e.preventDefault();
}, { passive: false });
addEventListener("touchend", e => {
  if (!pmTap || e.touches.length) return;
  pmTapFinish(false);
}, { passive: true });
addEventListener("touchcancel", e => {
  if (!pmTap) return;
  if (e.touches && e.touches.length) return;
  pmTapFinish(true);
}, { passive: true });

/* Keys: capture phase, so page mode answers before the transport keys
   (space must turn a page here, not resume narration). */
document.addEventListener("keydown", e => {
  if (pmMode === "normal") return;
  const typing = /INPUT|TEXTAREA/.test(e.target.tagName)
    || e.target.isContentEditable;
  if (typing) return;
  if (pmMode === "book") {
    if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") {
      e.preventDefault(); e.stopPropagation(); pmTurn(1);
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault(); e.stopPropagation(); pmTurn(-1);
    } else if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      pmHideFsControls(); pmEnterReading();
    }
  } else if (e.key === "Escape"
             && !$("drawer").classList.contains("open")) {
    e.preventDefault(); e.stopPropagation();
    pmExitToNormal();
  } else if (e.key === " ") {
    e.preventDefault(); e.stopPropagation();
    $("pmScroll").scrollBy({ top: $("pmScroll").clientHeight * 0.85,
                             behavior: pmReduced() ? "instant" : "smooth" });
  }
}, true);

/* Fold/unfold, rotation, resize: repaginate around the anchor word.
   Position is a word index, so place is never lost. Mid-turn, the turn
   is cancelled and we land on the spread containing the anchor. */
addEventListener("resize", () => {
  if (pmMode === "normal") return;
  clearTimeout(pmResizeTimer);
  pmResizeTimer = setTimeout(() => {
    if (pmMode === "book") pmLayoutBook(pmAnchor);
    else if (pmMode === "reading") pmScrollToAnchor();
  }, 160);
});

/* Bluetooth lyrics: the status string the native side reports now drives
   the icon's blue state and the tooltip instead of being the label.
   Anything that reads as on/connected/live lights it; off/disconnected
   wording wins over a stray "on" inside it. */
function pmPaintGlasses(button, status) {
  const s = String(status || "");
  const off = /\b(off|disconnected|not connected|unavailable|no device)\b/i.test(s);
  const on = !off && /\b(on|connected|live|streaming|active|sending)\b/i.test(s);
  button.classList.toggle("on", on);
  button.setAttribute("aria-pressed", String(on));
  button.title = s && !/^bluetooth lyrics$/i.test(s)
    ? `Bluetooth lyrics — ${s}` : "Bluetooth lyrics";
}

pmPaintButton();
window.SpinePageMode = {
  enter: pmEnterReading, fullscreen: pmEnterBook, exit: pmExitToNormal,
  turn: pmTurn, classifyTap: pmClassifyTap, gestureAction: pmGestureAction,
  curlGeometry: pmCurlGeometry, cornerFromDrag: pmCornerFromDrag,
  deformLeaf: pmDeformLeaf, snapMs: () => pmSnapMs,
  shadeAt: pmShadeAt,
  state: () => ({ mode: pmMode, anchor: pmAnchor,
                  pages: pmPages.map(p => ({ ...p })), cur: pmCur,
                  spread: pmSpread, readFrom: pmReadFrom, readTo: pmReadTo,
                  words: pmWords ? pmWords.length : 0 }),
};
/* ---- end page mode ----------------------------------------------------- */

/* ---- shared square cover art (Android, desktop and web) ----------------- */
const COVER_SERVICE = "https://spine-sync.spine-app.workers.dev";
let coverDbPromise, coverSyncBusy = false, coverSyncAgain = false;
function openCoverDb() {
  if (!coverDbPromise) coverDbPromise = new Promise((resolve,reject) => {
    const request = indexedDB.open("SpineCoverArt",1);
    request.onupgradeneeded = () => request.result.createObjectStore("covers");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return coverDbPromise;
}
async function readBookCover(id) {
  if (window.SpineNative?.coverPayload) return JSON.parse(window.SpineNative.coverPayload(id));
  const db=await openCoverDb();
  return new Promise((resolve,reject) => {
    const request=db.transaction("covers").objectStore("covers").get(id);
    request.onsuccess=()=>resolve(request.result || {at:0,hash:"",data:""});
    request.onerror=()=>reject(request.error);
  });
}
async function writeBookCover(id,cover) {
  if (window.SpineNative?.applyCoverPayload) {
    if (!window.SpineNative.applyCoverPayload(id,JSON.stringify(cover))) throw new Error("Could not save the cover.");
    return;
  }
  const db=await openCoverDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("covers","readwrite");tx.objectStore("covers").put(cover,id);
    tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
  });
}
async function coverHash(data) {
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
}
async function chooseBookCover() {
  if (!book) return;
  const id=book.id;
  if(window.SpineNative?.chooseCover) { window.SpineNative.chooseCover(id);return; }
  const input=document.createElement("input");input.type="file";input.accept="image/*";
  input.onchange=async()=>{
    if (!input.files?.[0]) return;
    try {
      const image=await createImageBitmap(input.files[0]);
      const side=Math.min(image.width,image.height),canvas=document.createElement("canvas");canvas.width=canvas.height=320;
      canvas.getContext("2d").drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,320,320);image.close();
      const data=canvas.toDataURL("image/jpeg",.85).split(",")[1];
      if(data.length>122880)throw new Error("Choose a smaller image.");
      await writeBookCover(id,{at:Math.max(Date.now(),(await readBookCover(id)).at+1),hash:await coverHash(data),data});
      window.SpineCoverChanged(id);
    }catch(e){toast(e.message || "Could not read that image.");}
  };
  input.click();
}
async function updateBookCover() {
  const button=$("btnCover"),image=$("coverImage");if(!button)return;
  button.hidden=!book;button.parentElement.classList.toggle("cover-enabled",!!book);
  if(!book)return;
  const id=book.id;let cover;
  try{cover=await readBookCover(id);}catch{return;}
  if(book?.id!==id)return;
  image.hidden=!cover.data;button.querySelector(".cover-placeholder").toggleAttribute("hidden",!!cover.data);
  button.title=cover.data?"Change audiobook cover":"Add audiobook cover";button.setAttribute("aria-label",button.title);
  const src=cover.data?"data:image/jpeg;base64,"+cover.data:"";
  if(src)image.src=src;else image.removeAttribute("src");
  button.onclick=chooseBookCover;
  button.oncontextmenu=e=>{
    if(!cover.data)return;e.preventDefault();
    if(confirm("Remove this audiobook cover from your paired Spine devices?"))
      readBookCover(id).then(old=>writeBookCover(id,{at:Math.max(Date.now(),old.at+1),hash:"",data:""})).then(()=>window.SpineCoverChanged(id)).catch(()=>toast("Could not remove the cover."));
  };
  if(navigator.mediaSession && window.MediaMetadata){
    navigator.mediaSession.metadata=new MediaMetadata({title:book.title,artist:"Spine",album:book.title,
      artwork:src?[{src,sizes:"320x320",type:"image/jpeg"}]:[]});
  }
}
async function coverCall(path,body) {
  const response=await fetch(COVER_SERVICE+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(!response.ok)throw new Error("Cover sync unavailable");return response.json();
}
let lastCoverSyncAt = 0;
async function syncBookCovers(force) {
  if(coverSyncBusy){coverSyncAgain=true;return;}
  /* Resume, focus, visibility and the 30s interval all ask at once on
     return; one run a half-minute is freshness enough, and it should not
     compete with the first paint back. Explicit cover changes force. */
  if(!force && performance.now() - lastCoverSyncAt < 25000) return;
  lastCoverSyncAt = performance.now();
  coverSyncBusy=true;
  try {
    const info=typeof syncApi==="function"?await syncApi("/api/sync"):await api("/api/sync");
    const id=String(info?.code || "").replace(/[^A-Z0-9]/gi,"").toUpperCase();if(id.length!==26)return;
    const shelf=await api("/api/library");if(!Array.isArray(shelf))return;
    const index=(await coverCall("/cover/index",{id})).covers || {};
    for(const b of shelf){
      const slot=(book?.id===b.id && book.syncSlot) || b.syncSlot || b.id;
      if(!/^[A-Za-z0-9_-]{1,100}$/.test(slot))continue;
      const local=await readBookCover(b.id),remote=index[slot] || {at:0,hash:""};
      if(local.at>remote.at || (local.at===remote.at && local.hash>remote.hash)){
        await coverCall("/cover/put",{id,slot,...local});
      }else if(remote.at>local.at || (remote.at===local.at && remote.hash>local.hash)){
        // A metadata-only change needs no repeat image download.
        const incoming=remote.hash===local.hash?{...local,at:remote.at}:(await coverCall("/cover/get",{id,slot})).cover;
        if(incoming.data && await coverHash(incoming.data)!==incoming.hash)throw new Error("Cover checksum differs");
        await writeBookCover(b.id,incoming);
        if(book?.id===b.id)await updateBookCover();
      }
    }
  }catch(e){ /* Keep local art offline; retry when the app resumes or at the next poll. */ }
  finally{coverSyncBusy=false;if(coverSyncAgain){coverSyncAgain=false;setTimeout(syncBookCovers,250);}}
}
window.SpineCoverChanged=id=>{libCoverCache.delete(id);if(book?.id===id)updateBookCover();syncBookCovers(true);};
setInterval(()=>{if(!document.hidden)syncBookCovers();},30000);
window.addEventListener("focus",syncBookCovers);
document.addEventListener("click",e=>{if(e.target.closest?.("#syncGo"))syncBookCovers();});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)syncBookCovers();});
const coverResume=window.SpineResumed;
window.SpineResumed=function(){if(coverResume)coverResume.apply(this,arguments);setTimeout(syncBookCovers,1500);};
setTimeout(()=>{updateBookCover();syncBookCovers();},1200);
/* ---- end shared square cover art ------------------------------------- */
