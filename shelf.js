/* Spine on the web — the part that stands in for the server.
 *
 * The reader (app.js) is the same interface the phone runs. Every call it
 * makes to its backend goes through one function, api(), and every byte of
 * audio comes from one URL — so making it work with no server at all is a
 * matter of answering those two things locally rather than rewriting a
 * reader. That is the whole design: one interface, two backings.
 *
 * Nothing is uploaded. There is no server to upload to. The .spinebook you
 * open is read off your own disk and stays there.
 */
(() => {
  "use strict";

  /* The web reader's own version, reported to the Library footer through
     /api/about exactly as the desktop and the phone report theirs. There is
     no build step and no version.txt to read, so it is written here — keep
     it in step with VERSION in sw.js, which rotates the cache. */
  const WEB_VERSION = "1.1.68";
  window.SPINE_WEB_VERSION = WEB_VERSION;

  const DB_NAME = "spine";
  const DB_VERSION = 1;
  const STORE = "books";

  /* ---------------------------------------------------------------- zip
   *
   * A .spinebook is a zip holding book.json and the audio. We read it by
   * hand rather than pulling in a zip library, for two reasons: the whole
   * app is meant to work offline off a static page with no build step, and
   * the audio is stored *uncompressed* (ZIP_STORED, see save_bundle in
   * app.py), which means we do not want it decompressed or copied at all —
   * we want a window onto the bytes where they already sit.
   *
   * The archive is read via its central directory — see readCentralDirectory
   * below for why walking headers from the front does not survive a real book.
   */
  async function readBundle(file) {
    const dirEntries = await readCentralDirectory(file);
    if (!dirEntries["book.json"]) throw new Error("not-a-spinebook");
    const audioName = Object.keys(dirEntries).find(n => n.startsWith("audio."));
    if (!audioName) throw new Error("no-audio");

    const j = await dataRange(file, dirEntries["book.json"]);
    const raw = file.slice(j.start, j.start + j.comp);
    const text = j.method === 0
      ? await raw.text()
      : await new Response(raw.stream()
          .pipeThrough(new DecompressionStream("deflate-raw"))).text();

    const a = await dataRange(file, dirEntries[audioName]);
    if (a.method !== 0) throw new Error("audio-compressed");

    return {
      book: JSON.parse(text),
      // A slice, not a copy: this is a view onto the file on disk, so a
      // 600 MB audiobook costs nothing in memory and still seeks.
      audio: file.slice(a.start, a.start + a.comp, mimeFor(audioName)),
      audioName,
    };
  }

  /* Read the index at the end of the archive rather than walking headers
     from the front.
     
     Walking from the front looks simpler and was tried first: it breaks on
     every real book. book.json holds the whole transcript and deflates to
     more than a megabyte, so the audio's header sits past any sane read
     window and the audio simply appears not to be there. The central
     directory is a few hundred bytes at the end and gives every entry's
     offset outright. */
  async function readCentralDirectory(file) {
    // The end record is 22 bytes plus a comment of up to 64 KB. Ours has no
    // comment, but reading the whole tail costs nothing and is correct.
    const tailLen = Math.min(file.size, 66 * 1024);
    const tail = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
    const tv = new DataView(tail.buffer);

    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("not-a-spinebook");

    const count = tv.getUint16(eocd + 10, true);
    const dirSize = tv.getUint32(eocd + 12, true);
    const dirAt = tv.getUint32(eocd + 16, true);
    // 0xFFFFFFFF is zip64's "look elsewhere" marker. Spine never writes one
    // (it would need a 4 GB archive), so say so rather than read nonsense.
    if (dirAt === 0xFFFFFFFF || dirSize === 0xFFFFFFFF) throw new Error("unsupported");

    const dir = new Uint8Array(await file.slice(dirAt, dirAt + dirSize).arrayBuffer());
    const dv = new DataView(dir.buffer);
    const td = new TextDecoder();
    const out = {};

    let p = 0;
    for (let n = 0; n < count && p + 46 <= dir.length; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const comp = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true);
      const elen = dv.getUint16(p + 30, true);
      const clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = td.decode(dir.subarray(p + 46, p + 46 + nlen));
      out[name] = { method, comp, local };
      p += 46 + nlen + elen + clen;
    }
    return out;
  }

  /* Where an entry's bytes actually begin. The central directory points at
     the local header, and that header carries its own extra-field length —
     which is allowed to differ from the one in the directory, so it has to
     be read rather than assumed. */
  async function dataRange(file, entry) {
    const h = new DataView(await file.slice(entry.local, entry.local + 30).arrayBuffer());
    if (h.getUint32(0, true) !== 0x04034b50) throw new Error("not-a-spinebook");
    const nlen = h.getUint16(26, true);
    const elen = h.getUint16(28, true);
    return { start: entry.local + 30 + nlen + elen, comp: entry.comp, method: entry.method };
  }

  const mimeFor = name => ({
    mp3: "audio/mpeg", m4a: "audio/mp4", m4b: "audio/mp4", mp4: "audio/mp4",
    wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg",
    aac: "audio/aac",
  }[name.split(".").pop().toLowerCase()] || "audio/mpeg");

  /* The same id the desktop and the phone use: SHA-1 over the file's size
   * written out in decimal, then its first 4 MB. Same file, same id, on any
   * machine — which is what lets a book you already have be matched back up
   * with its audio without asking you which is which. Mirrors book_id() in
   * app.py; changing one without the other silently breaks that matching. */
  async function idForAudio(file) {
    const head = await file.slice(0, 4 * 1024 * 1024).arrayBuffer();
    const size = new TextEncoder().encode(String(file.size));
    const buf = new Uint8Array(size.length + head.byteLength);
    buf.set(size, 0);
    buf.set(new Uint8Array(head), size.length);
    const digest = await crypto.subtle.digest("SHA-1", buf);
    return [...new Uint8Array(digest)]
      .map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
  }

  /* ------------------------------------------------------------ storage
   *
   * The transcript, chapters, notes, bookmark and position are a few MB and
   * live in IndexedDB, so they survive closing the tab. The audio does not:
   * it is hundreds of megabytes, and browsers are entitled to throw that
   * away. So a book is remembered, and its audio is re-attached — see
   * needsAudio below.
   */
  let dbp = null;
  const db = () => (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE))
        r.result.createObjectStore(STORE, { keyPath: "id" });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));

  async function tx(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      /* An IDB get for a key that is not there succeeds with result
         undefined. Returning the request itself in that case — which the
         first version did — hands back a truthy object, so "no such book"
         read as "found one", and any file at all was accepted as a book
         already in the library. Unwrap the request always. */
      t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out);
      t.onerror = () => rej(t.error);
    });
  }

  const getBook = id => tx("readonly", s => s.get(id)).then(r => r || null);
  const putBook = b => tx("readwrite", s => s.put(b));
  const allBooks = () => tx("readonly", s => s.getAll());
  const dropBook = id => tx("readwrite", s => s.delete(id));

  /* ------------------------------------------------ a book sent by code
   *
   * Someone on the desktop app sends a book and reads out a code. This is
   * the other end of that: fetch it, unlock it, hand it to addBundle as if
   * it had been picked off disk.
   *
   * The browser can do this at all only because the host answers with
   * Access-Control-Allow-Origin:* — measured, not assumed, and it was the
   * open question that decided whether the web reader could take part.
   * Content-Length is exposed too, which is what makes the progress real
   * rather than a spinner.
   *
   * Nothing here is trusted to the host: it holds AES-GCM ciphertext and the
   * key lives in the code. See the sharing section of app.py for the format;
   * the two must agree byte for byte.
   */
  const SHARE_FETCH = "https://litter.catbox.moe/{code}.bin";
  /* A code beginning "r" was sent from the owner's own storage. Only their
     machine can put a book there — that needs a key — but the address is
     public, so taking one out needs nothing at all, which is what lets this
     page receive it. Cloudflare's browser check sits in front of it and
     refuses non-browsers; a browser is exactly what this is. */
  const R2_MARK = "r";
  const R2_FETCH =
    "https://pub-787818878970401b98b311335532b0cf.r2.dev/sends/{code}.bin";
  const fetchUrlFor = loc =>
    (loc.startsWith(R2_MARK) && loc.length === 11
      ? R2_FETCH.replace("{code}", loc.slice(1))
      : SHARE_FETCH.replace("{code}", loc));
  const SHARE_MAGIC = "SPINEBK1";
  const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const SECRET_BYTES = 10;

  function parseCode(code) {
    const all = (code || "").replace(/[^0-9A-Za-z]/g, "");
    // A marked code carries where it came from: one letter, then ten
    // characters of location instead of six. The mark stays on the location
    // so fetchUrlFor() knows which address to ask.
    const marked = all[0] && all[0].toLowerCase() === R2_MARK &&
                   all.length === 1 + 10 + 16;
    const clean = marked ? all.slice(1) : all;
    const locLen = marked ? 10 : 6;
    if (clean.length !== locLen + 16)
      throw new Error("That code is not the right length.");
    const location = (marked ? R2_MARK : "") + clean.slice(0, locLen).toLowerCase();
    let n = 0n;
    for (const ch of clean.slice(locLen).toUpperCase()) {
      // the Crockford slips: a typed I or L is 1, a typed O is 0
      const v = B32.indexOf({ I: "1", L: "1", O: "0", U: "0" }[ch] || ch);
      if (v < 0) throw new Error(`"${ch}" is not part of a Spine code.`);
      n = (n << 5n) | BigInt(v);
    }
    const secret = new Uint8Array(SECRET_BYTES);
    for (let i = SECRET_BYTES - 1; i >= 0; i--) { secret[i] = Number(n & 255n); n >>= 8n; }
    return { location, secret };
  }

  async function shareKey(secret) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: enc.encode("spine-share-v1"),
        info: enc.encode("spine-share-key") }, base, 256);
    return crypto.subtle.importKey("raw", bits, "AES-GCM", false, ["decrypt"]);
  }

  async function receiveByCode(code, onProgress) {
    const { location, secret } = parseCode(code);
    const key = await shareKey(secret);
    const res = await fetch(fetchUrlFor(location));
    if (res.status === 404)
      throw new Error("That code has expired, or it was typed wrong. Codes last a day.");
    if (!res.ok) throw new Error(`The transfer service answered ${res.status}.`);

    /* Read the stream and unseal as it arrives, rather than downloading the
       whole thing and then decrypting it. A book is several hundred
       megabytes and holding the ciphertext AND the plaintext at once is how
       a phone browser gets killed. The plaintext pieces go straight into a
       Blob, which the browser is free to spill to disk. */
    const total = +res.headers.get("Content-Length") || 0;
    const reader = res.body.getReader();
    const parts = [];
    let buf = new Uint8Array(0), got = 0, index = 0, prefix = null;

    const take = n => {
      if (buf.length < n) return null;
      const head = buf.slice(0, n);
      buf = buf.subarray(n);
      return head;
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        const grown = new Uint8Array(buf.length + value.length);
        grown.set(buf); grown.set(value, buf.length);
        buf = grown;
        got += value.length;
        if (onProgress && total) onProgress(got / total);
      }
      if (!prefix) {
        const head = take(17);
        if (head) {
          if (new TextDecoder().decode(head.slice(0, 8)) !== SHARE_MAGIC)
            throw new Error("That download is not a Spine book.");
          if (head[8] !== 1)
            throw new Error("That book was sent by a newer version of Spine.");
          prefix = head.slice(13, 17);
        }
      }
      while (prefix) {
        if (buf.length < 4) break;
        const size = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0);
        if (buf.length < 4 + size) break;
        take(4);
        const sealed = take(size);
        const nonce = new Uint8Array(12);
        nonce.set(prefix);
        new DataView(nonce.buffer).setUint32(8, index);   // 4-byte prefix + 8-byte counter
        const aad = new Uint8Array(4);
        new DataView(aad.buffer).setUint32(0, index);
        let plain;
        try {
          plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
            key, sealed);
        } catch (e) {
          throw new Error("That code is not right for this book.");
        }
        parts.push(plain);
        index++;
      }
      if (done) break;
    }
    if (buf.length) throw new Error("That download stopped early. Try the code again.");
    const bundle = new Blob(parts);
    const book = await addBundle(bundle);

    /* Put a real file in Downloads as well.
     *
     * The kept copy below lives in origin-private storage: the reader can
     * open it, and nothing else can — not you, not another browser, and not
     * after you clear site data. A .spinebook in your downloads folder is
     * the copy you actually own, and it is the only one that survives
     * switching browsers or moving to another machine.
     *
     * An <a download> click rather than showSaveFilePicker, which is
     * Chromium-only: this works the same on Safari, Firefox and iOS, which
     * is the whole point of the web reader. The object URL is revoked on a
     * timer, not immediately — revoking it straight away cancels the write
     * on a large file, and these are hundreds of megabytes.
     */
    try {
      const safe = (book.title || "book").replace(/[^\w\- ]+/g, "").trim() || "book";
      const url = URL.createObjectURL(bundle);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${safe}.spinebook`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      book.savedAs = `${safe}.spinebook`;
    } catch (e) {
      // A browser is entitled to refuse a download it did not see you ask
      // for. Not fatal — the book is already in the library.
    }

    /* Keep it, without being asked. Every other way a book arrives here
       leaves you something to fall back on: you picked a file, so you can
       pick it again. A book that came from a code has no file behind it —
       the audio is a Blob in memory, the tab is allowed to drop it, and the
       only source was a URL that stops working after a day. Close the
       tab tomorrow and you would have the transcript, no audio, and no way
       left to get it.

       So this is the one route where "Keep offline" is not a preference.
       Best effort: if there is no room, or the browser has no OPFS, the book
       still opens for this session and the reader is told rather than left
       to find out later. */
    const blob = attached.get(book.id);
    if (canKeep() && blob) {
      try {
        await askPersist();
        await keepCopy(book.id, blob);
      } catch (e) {
        // Reported rather than swallowed: the book plays now and will be
        // gone after a reload, and that is worth knowing while the code
        // still works.
        book.keepFailed = (e && e.message) || "no room on this device";
      }
    } else if (!canKeep()) {
      book.keepFailed = "this browser cannot store it";
    }
    return book;
  }

  /* --------------------------------------------------------- the shelf */

  const audioUrls = new Map();   // id -> object URL, for this session only
  const attached = new Map();    // id -> Blob, so a reload can re-use it


  const audioFileName = name => /\.(m4b|m4a|mp3|mp4)$/i.test(name);
  const trackKey = (id, index) => id + "-" + index;
  const splitBooks = new Map();
  const trackSort = new Intl.Collator("en", {numeric: true, sensitivity: "base"});

  async function inspectMp4(blob) {
    async function find(start, end, type) {
      for (let at = start; at <= end - 8;) {
        const raw = new Uint8Array(await blob.slice(at, Math.min(end, at + 16)).arrayBuffer());
        const view = new DataView(raw.buffer);
        let length = view.getUint32(0), header = 8;
        if (length === 1 && raw.length >= 16) {
          header = 16;
          length = Number(view.getBigUint64(8));
        } else if (!length) length = end - at;
        if (length < header || length > end - at) break;
        if (String.fromCharCode(...raw.subarray(4, 8)) === type) {
          return [at + header, at + length];
        }
        at += length;
      }
      return null;
    }
    const decoder = new TextDecoder();
    const moov = await find(0, blob.size, "moov");
    const udta = moov && await find(...moov, "udta");
    const movie = moov && await find(...moov, "mvhd");
    const chapters = [];
    let title = "", duration = 0;
    if (movie && movie[1] - movie[0] >= 20) {
      const head = new DataView(await blob.slice(movie[0], Math.min(movie[1], movie[0] + 32)).arrayBuffer());
      if (head.getUint8(0) === 0) {
        duration = head.getUint32(16) / head.getUint32(12);
      } else if (head.getUint8(0) === 1 && head.byteLength >= 32) {
        duration = Number(head.getBigUint64(24)) / head.getUint32(20);
      }
      if (!Number.isFinite(duration) || duration <= 0) duration = 0;
    }
    if (!udta) return {title, chapters, duration};
    const meta = await find(...udta, "meta");
    const list = meta && await find(meta[0] + 4, meta[1], "ilst");
    const titleBox = list && await find(...list, "\u00a9nam");
    const titleData = titleBox && await find(...titleBox, "data");
    if (titleData && titleData[1] - titleData[0] < 65536) {
      title = decoder.decode(await blob.slice(titleData[0] + 8, titleData[1]).arrayBuffer()).trim();
    }
    const chapterBox = await find(...udta, "chpl");
    if (chapterBox && chapterBox[1] - chapterBox[0] <= 65536) {
      const raw = new Uint8Array(await blob.slice(...chapterBox).arrayBuffer());
      const view = new DataView(raw.buffer);
      let at = raw[0] === 0 ? 4 : 8;
      const count = raw[at++];
      for (let i = 0; i < count && at + 9 <= raw.length; i++) {
        const seconds = Number(view.getBigUint64(at)) / 10000000;
        at += 8;
        const size = raw[at++];
        if (at + size > raw.length) break;
        const name = decoder.decode(raw.subarray(at, at + size)).trim();
        if (!duration || seconds < duration) chapters.push({t: seconds, name: name || "Chapter " + (i + 1)});
        at += size;
      }
    }
    return {title, chapters, duration};
  }

  function audioDuration(blob) {
    return new Promise((resolve, reject) => {
      const audio = document.createElement("audio");
      const url = URL.createObjectURL(blob);
      const finish = seconds => {
        clearTimeout(deadline);
        audio.onloadedmetadata = audio.onerror = null;
        audio.removeAttribute("src");
        audio.load();
        URL.revokeObjectURL(url);
        if (Number.isFinite(seconds) && seconds > 0) resolve(seconds);
        else reject(new Error("unreadable-audio"));
      };
      const deadline = setTimeout(() => finish(0), 15000);
      audio.preload = "metadata";
      audio.onloadedmetadata = () => finish(audio.duration);
      audio.onerror = () => finish(0);
      audio.src = url;
    });
  }

  async function addAudiobook(selection) {
    const files = selection.filter(file => audioFileName(file.name))
      .sort((a, b) => trackSort.compare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
    if (!files.length) throw new Error("no-audio-files");
    const ids = [];
    for (const file of files) ids.push(await idForAudio(file));
    let id = ids[0];
    if (ids.length > 1) {
      const bytes = new TextEncoder().encode("tracks:" + ids.join(","));
      const digest = await crypto.subtle.digest("SHA-1", bytes);
      id = [...new Uint8Array(digest).slice(0, 8)].map(value => value.toString(16).padStart(2, "0")).join("");
    }
    const existing = await getBook(id);
    const single = files.length === 1;
    const blobs = files.map(file => file.slice(0, file.size, mimeFor(file.name)));
    let duration = 0, title = "";
    const tracks = [];
    let chapters = [];
    for (const [index, file] of files.entries()) {
      const blob = blobs[index];
      const meta = blob.type === "audio/mp4" ? await inspectMp4(blob).catch(() => null) : null;
      let seconds;
      try {
        // For an M4B, read the duration from the small metadata header. An iPhone
        // can refuse a large blob: URL even though it plays through our range server.
        seconds = /\.(m4b|m4a)$/i.test(file.name) && meta?.duration
          ? meta.duration : await audioDuration(blob);
      } catch (_) {
        throw new Error("audio-file:" + file.name);
      }
      const name = file.name.replace(/\.[^.]+$/, "");
      chapters.push({t: duration, name});
      duration += seconds;
      tracks.push({duration: seconds, mime: blob.type});
      if (single && meta) {
        title = meta.title;
        if (meta.chapters.length) chapters = meta.chapters.filter(chapter => chapter.t < seconds);
      }
    }
    title ||= files[0].webkitRelativePath?.split("/")[0] || files[0].name.replace(/\.[^.]+$/, "");
    const book = {
      id, title, duration, chapters, segments: [], notes: [], position: 0,
      bookmark: null, directAudio: true, ...existing, updated: Date.now() / 1000,
    };
    if (single) book.audioMime = blobs[0].type;
    else {
      book.tracks = tracks;
      splitBooks.set(id, tracks.length);
    }
    for (const [index, blob] of blobs.entries()) holdAudio(single ? id : trackKey(id, index), blob);
    await putBook(book);
    try {
      if (!canKeep()) throw new Error("offline storage unavailable");
      await askPersist();
      for (const [index, blob] of blobs.entries()) await keepCopy(single ? id : trackKey(id, index), blob);
    } catch (_) {
      book.keepFailed = "browser storage is unavailable or full";
    }
    return book;
  }


  async function addBundle(file) {
    const { book, audio, audioName } = await readBundle(file);
    if (!book.id) throw new Error("no-id");
    const existing = await getBook(book.id);
    /* Re-opening a bundle you already have keeps the reading you have done
       since — the file on someone else's disk does not know about it.

       Field by field, and only where the stored copy actually has something.
       Taking them wholesale looks tidier and quietly wipes the book: a
       record written before some field existed hands back undefined, and
       the bundle's real title and chapters are lost to it. */
    const merged = { ...book };
    if (existing) {
      if (Number.isFinite(existing.position)) merged.position = existing.position;
      if (existing.bookmark != null) merged.bookmark = existing.bookmark;
      if (existing.notes && existing.notes.length) merged.notes = existing.notes;
      if (existing.chapters && existing.chapters.length) merged.chapters = existing.chapters;
      if (existing.title) merged.title = existing.title;
      if (existing.series) merged.series = existing.series;
    }
    merged.audioMime = mimeFor(audioName);
    merged.added = merged.added || Date.now() / 1000;
    merged.updated = Date.now() / 1000;
    await putBook(merged);
    holdAudio(merged.id, audio);
    return merged;
  }

  /* Attach audio to a book we already know, by picking the plain audio file
   * rather than the whole bundle. The id is derived from the file itself, so
   * picking the wrong one is caught rather than silently playing the wrong
   * book against the right words. */
  async function attachAudio(file) {
    /* By content, not by name. A file can arrive called .zip because a
       transfer service rewrote it, or with no extension at all, or renamed
       by whoever forwarded it — and the name is the one part of a file that
       nothing guarantees. Every zip starts "PK", so looking is
       cheaper and more honest than trusting the label. */
    if (await looksLikeBundle(file)) return addBundle(file);
    const id = await idForAudio(file);
    const book = await getBook(id);
    if (!book) throw new Error("unknown-audio");
    holdAudio(id, file.slice(0, file.size, mimeFor(file.name)));
    return book;
  }

  /* Hand the book's audio to whoever is going to serve it.

     Preferred: the service worker, which answers Range requests like a
     server would. A blob: URL is the fallback for a first visit before the
     worker has taken control, and for anywhere workers are unavailable —
     it works everywhere except, apparently, an iPhone. */
  function holdAudio(id, blob) {
    const old = audioUrls.get(id);
    if (old) URL.revokeObjectURL(old);
    attached.set(id, blob);
    audioUrls.set(id, URL.createObjectURL(blob));
    tellWorker(id, blob);
  }

  function tellWorker(id, blob) {
    const c = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (c) try { c.postMessage({ type: "audio", id, blob }); } catch (e) {}
  }

  /* A worker can be stopped and restarted at any time, and comes back
     holding nothing. Re-hand everything whenever one takes over. */
  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      for (const [id, blob] of attached) tellWorker(id, blob);
    });
  }

  const workerServed = () =>
    !!(navigator.serviceWorker && navigator.serviceWorker.controller);

  const hasAudio = id => audioUrls.has(id) || (splitBooks.has(id) &&
    Array.from({length: splitBooks.get(id)}, (_, i) => trackKey(id, i)).every(key => audioUrls.has(key)));

  /* Four bytes is enough to tell a zip from an audio file. Whether it is a
     Spine book specifically is settled by readBundle looking for book.json. */
  async function looksLikeBundle(file) {
    try {
      const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
    } catch (e) { return false; }
  }


  /* ------------------------------------------------- keeping a copy
   *
   * Everything above remembers the *book* — the words, chapters, notes and
   * your place. It does not remember the audio, because the audio is the
   * whole file and the browser only ever had a window onto it. Close the
   * tab and that window is gone.
   *
   * The origin private file system is somewhere the page can put a real
   * copy. It is not the user's disk — it is storage belonging to this site,
   * invisible in Finder, and removing the site removes it. Which is why it
   * is offered rather than assumed: 600 MB is a real thing to spend.
   *
   * Safari has no way to remember a file the user picked — no file handles,
   * in any version — so on a Mac or an iPhone this copy is the only way to
   * avoid re-picking the book on every visit.
   */
  const KEEP_DIR = "audio";

  const keepDir = async () =>
    (await navigator.storage.getDirectory()).getDirectoryHandle(KEEP_DIR, { create: true });

  const canKeep = () => !!(navigator.storage && navigator.storage.getDirectory);

  /* Written in slices, never all at once: a 600 MB ArrayBuffer is a bad idea
     on a phone, and slicing is what lets the copy report progress. */
  const CHUNK = 8 * 1024 * 1024;

  async function keepCopy(id, blob, onProgress) {
    const dir = await keepDir();
    const fh = await dir.getFileHandle(id, { create: true });

    if (typeof fh.createWritable === "function") {
      const w = await fh.createWritable();
      try {
        for (let at = 0; at < blob.size; at += CHUNK) {
          const end = Math.min(at + CHUNK, blob.size);
          await w.write(await blob.slice(at, end).arrayBuffer());
          onProgress && onProgress(end / blob.size);
        }
        await w.close();
      } catch (e) { try { await w.abort(); } catch (_) {} throw e; }
      return true;
    }
    // Safari before 26 has no createWritable, but has had the worker-only
    // sync handle since 15.2 — which is the version that matters here.
    return keepViaWorker(id, blob, onProgress);
  }

  let workerUrl = null;
  function keepViaWorker(id, blob, onProgress) {
    workerUrl ||= URL.createObjectURL(new Blob([`
      self.onmessage = async e => {
        const { id, blob, chunk } = e.data;
        try {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle(${JSON.stringify(KEEP_DIR)}, { create: true });
          const fh = await dir.getFileHandle(id, { create: true });
          const h = await fh.createSyncAccessHandle();
          h.truncate(0);
          let at = 0;
          while (at < blob.size) {
            const buf = await blob.slice(at, Math.min(at + chunk, blob.size)).arrayBuffer();
            h.write(buf, { at });
            at += buf.byteLength;
            self.postMessage({ progress: at / blob.size });
          }
          h.flush(); h.close();
          self.postMessage({ done: true });
        } catch (err) { self.postMessage({ error: String((err && err.message) || err) }); }
      };
    `], { type: "text/javascript" }));

    return new Promise((res, rej) => {
      const w = new Worker(workerUrl);
      w.onmessage = e => {
        if (e.data.progress != null) return onProgress && onProgress(e.data.progress);
        w.terminate();
        e.data.error ? rej(new Error(e.data.error)) : res(true);
      };
      w.onerror = err => { w.terminate(); rej(err); };
      w.postMessage({ id, blob, chunk: CHUNK });
    });
  }

  /* The kept copy, as something an <audio> element can play. */
  async function keptBlob(id, mime) {
    if (!canKeep()) return null;
    try {
      const dir = await keepDir();
      const fh = await dir.getFileHandle(id);         // throws if not kept
      const f = await fh.getFile();
      return f.size ? f.slice(0, f.size, mime || "audio/mpeg") : null;
    } catch (e) { return null; }
  }

  /* Is there a copy on this device? Cheap — opening the handle, not the
     file. Kept separate from hasAudio(), which only asks whether the book
     can play right now. */
  async function hasKept(id) {
    if (!canKeep()) return false;
    try { await (await keepDir()).getFileHandle(id); return true; }
    catch (e) { return false; }
  }

  async function dropCopy(id) {
    if (!canKeep()) return;
    try { (await keepDir()).removeEntry(id); } catch (e) {}
  }

  /* Attach a kept copy if there is one. Called before answering anything
     that reports whether a book has its audio, so a book kept on a previous
     visit simply opens. */
  async function tryKept(id, book) {
    if (hasAudio(id)) return true;
    if (book?.tracks?.length > 1) {
      splitBooks.set(id, book.tracks.length);
      for (const [i, track] of book.tracks.entries()) {
        const key = trackKey(id, i);
        if (audioUrls.has(key)) continue;
        const part = await keptBlob(key, track.mime);
        if (!part) return false;
        holdAudio(key, part);
      }
      return true;
    }
    const blob = await keptBlob(id, book && book.audioMime);
    if (!blob) return false;
    holdAudio(id, blob);
    return true;
  }

  /* Ask the browser not to throw this away when it is short of room. It is
     granted on a heuristic, and being installed to a home screen is the
     strongest signal — which is why the page suggests that. */
  async function askPersist() {
    if (!navigator.storage || !navigator.storage.persist) return false;
    if (await navigator.storage.persisted()) return true;
    try { return await navigator.storage.persist(); } catch (e) { return false; }
  }

  const spaceLeft = async () => {
    if (!navigator.storage || !navigator.storage.estimate) return null;
    const e = await navigator.storage.estimate();
    return { quota: e.quota || 0, used: e.usage || 0 };
  };

  /* ------------------------------------------------- the backend, faked
   *
   * Answers exactly the calls app.js makes. Anything it does not know about
   * returns an error rather than undefined, so a mistake here shows up as a
   * message instead of a blank screen. */
  async function api(url, body) {
    const [, , head, rest] = url.split("/");   // "", "api", head, rest
    const post = body !== undefined;

    switch (head) {
      case "about":
        return { version: window.SPINE_WEB_VERSION || "web",
                 kind: "Web reader", path: location.host || "offline" };

      case "update":
        /* There is no installer to fetch — the page *is* the app. But the
           shell is served cache-first, so a new release can be sitting on
           the server while this tab happily serves the old one. Tapping the
           version asks the worker to go and look, which is the only thing
           "check for an update" can honestly mean here. */
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update();
        } catch (e) { /* no worker, or offline: the page is what it is */ }
        return { state: "current", version: WEB_VERSION };

      case "library": {
        const books = await allBooks();
        // so the list can say which books are ready and which want their file
        const kept = await Promise.all(books.map(async b => {
          await tryKept(b.id, b);
          return b.tracks?.length > 1
            ? (await Promise.all(b.tracks.map((_, i) => hasKept(trackKey(b.id, i))))).every(Boolean)
            : hasKept(b.id);
        }));
        books.forEach((b, i) => { b._kept = kept[i]; });
        return books
          .sort((a, b) => (b.updated || 0) - (a.updated || 0))
          .map(b => ({
            id: b.id, title: b.title || "Untitled", series: b.series || "",
            duration: b.duration || 0, position: b.position || 0,
            bookmark: b.bookmark == null ? null : b.bookmark,
            chapters: (b.chapters || []).length,
            status: b.status || "",
            missing: !hasAudio(b.id),      // known, but its audio is not here
            kept: !!b._kept,               // a copy lives on this device
            updated: b.updated || 0,
            syncSlot: b.syncSlot || "",
          }));
      }

      case "book": {
        const b = await getBook(rest);
        if (!b) return { error: "That book is not on this device." };
        await tryKept(rest, b);          // kept on an earlier visit? just open it
        return { ...b, missing: !hasAudio(b.id) };
      }

      case "forget": {
        const book = await getBook(rest);
        await dropBook(rest);
        const keys = [rest, ...((book?.tracks || []).map((_, i) => trackKey(rest, i)))];
        const worker = navigator.serviceWorker?.controller;
        for (const key of keys) {
          await dropCopy(key);
          worker?.postMessage({type: "audio-drop", id: key});
          if (audioUrls.has(key)) URL.revokeObjectURL(audioUrls.get(key));
          audioUrls.delete(key);
          attached.delete(key);
        }
        splitBooks.delete(rest);
        return {ok: true};
      }

      case "chapters": case "notes": case "position":
      case "bookmark": case "offset": case "title": case "series":
      case "status": {
        if (!post) return { error: "Nothing sent." };
        const b = await getBook(rest);
        if (!b) return { error: "That book is not on this device." };
        if (head === "chapters") b.chapters = body.chapters || [];
        else if (head === "notes") b.notes = body.notes || [];
        else if (head === "title") b.title = (body.title || "").trim() || b.title;
        else if (head === "series") b.series = (body.series || "").trim();
        else if (head === "status") {
          /* Anything unrecognised clears it — "no label" is the ordinary
             state, and the same rule set_status() applies in app.py. */
          const want = (body.status || "").trim().toLowerCase();
          b.status = ["reading","paused","completed","dropped"].includes(want) ? want : "";
        }
        else b[head] = body.t;          // position, bookmark, offset
        // When, not just where. Sync merges newest-wins per book and
        // position alone cannot say whether 40 minutes in is newer
        // than 20. Mirrors set_position() in app.py.
        if (head === "position") b.positionAt = Math.floor(Date.now() / 1000);
        b.updated = Date.now() / 1000;
        await putBook(b);
        return head === "chapters" ? { chapters: b.chapters }
             : head === "notes" ? { notes: b.notes }
             : head === "title" ? { title: b.title }
             : head === "series" ? { series: b.series }
             : head === "status" ? { status: b.status }
             : { [head]: b[head] };
      }

      // Answered locally, but with the same shape app.py returns, so the
      // dot and its panel are the same code on every platform.
      case "sync": return syncRoute(rest, post, body);
    }

    return { error: `The web reader has no ${url}.` };
  }

  /* ------------------------------------------------- syncing your place
   *
   * The same endpoints app.py serves, answered locally, so the dot and its
   * panel are literally the same code on every platform.
   *
   * JavaScript rather than native, unlike sharing. A bundle is hundreds of
   * megabytes and has to be handled where the storage is; a sync record is a
   * few hundred bytes and the Worker answers Access-Control-Allow-Origin:*,
   * so the page can talk to it directly. That is what lets the phone and
   * the web reader share one implementation instead of keeping a third
   * language byte-identical with the other two.
   *
   * Per-device state lives in localStorage on purpose: your code and this
   * device's name are yours, not the book's, and must never travel inside a
   * .spinebook. Same reasoning as the folded-series set and the shelf order.
   */
  const SYNC_URL = "https://spine-sync.spine-app.workers.dev";
  const SYNC_KEY = "spine.sync";
  // B32 is the Crockford alphabet already declared for the share codes above
  // — the same one, deliberately, so both kinds of code forgive the same slips.
  const MATCH_ON_DURATION = 3.0;      // two rips of one book agree within a second

  const syncState = () => {
    try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; }
    catch (e) { return {}; }
  };
  const saveSync = s => localStorage.setItem(SYNC_KEY, JSON.stringify(s));
  const deviceName = () => (syncState().device || "").trim() || "This device";

  /* Every recent reading in the record, flattened for the panel — the web
     reader's half of sync_places() in app.py. All three have to agree: they
     render through the same placesHtml(). An entry written before places
     existed carries exactly one reading and is read as a one-pin list,
     because the record is an interface and its writers are in the wild. */
  function placesOf(mirror, slots, me) {
    const rows = [];
    for (const slot of Object.keys(mirror || {})) {
      const e = mirror[slot] || {}, b = slots[slot];
      const pins = Array.isArray(e.places) && e.places.length
        ? e.places : [{ pos: e.pos, at: e.at, by: e.by }];
      for (const pin of pins)
        rows.push({ slot, bid: b ? b.id : null,
                    title: (b && b.title) || e.name || "A book",
                    pos: +(pin.pos || 0), at: +(pin.at || 0), by: pin.by || "",
                    mine: (pin.by || "") === me });
    }
    rows.sort((a, c) => c.at - a.at);
    return rows;
  }

  /* The Worker hands out 26 Crockford characters already, so a code is just
     those grouped in fours — same shape as before, and the same alphabet,
     so a code still forgives a typed O for 0. */
  const syncCode = id => (id || "").match(/.{1,4}/g).join("-");

  /* An id from jsonblob, which no longer holds anything. It issued
     36-character UUIDs and we stored them with their dashes, where the
     Worker's ids are 26 characters with none — so a browser that synced
     before this change can be told its record is gone and offered a new
     one, rather than shown a network error nobody can act on. */
  const syncLegacy = id => !!id && String(id).indexOf("-") >= 0;

  function syncRecId(code) {
    const clean = (code || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    if (clean.length !== 26) throw new Error("That sync code is not the right length.");
    let out = "";
    for (const raw of clean) {
      const ch = { I: "1", L: "1", O: "0", U: "0" }[raw] || raw;
      if (B32.indexOf(ch) < 0)
        throw new Error('"' + raw + '" is not part of a Spine code.');
      out += ch;
    }
    return out;
  }

  /* One request to the Worker. Every sync operation is one of these.
   *
   * What used to be here: a read that kept an ETag, a conditional PUT, a
   * 412 "another device synced while this one was working" branch and a 429
   * backoff — all of it to make a store that promised nothing behave, and
   * all of it written out again in app.py and in the phone's app.js. Three
   * hand-mirrored copies of a concurrency protocol, in three languages,
   * that no single-device test could catch drifting apart.
   *
   * A Durable Object serialises requests to a record, so none of it is
   * needed. Which reading wins is decided there too, so this file no longer
   * has an opinion and can no longer disagree with the other two.
   */
  async function syncCall(path, body) {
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

  /* A book's own id is its slot whenever both devices hold the same file,
     since the id is a hash of the audio. A different rip is a different
     hash, which is what pairing is for. */
  const slotsOf = books => {
    const out = {};
    for (const b of books) out[b.syncSlot || b.id] = b;
    return out;
  };

  async function syncRoute(rest, post, body) {
    const s = syncState();
    const books = await allBooks();
    const slots = slotsOf(books);

    if (!rest) {
      const dirty = books.some(b => (b.positionAt || 0) > (s.last || 0));
      return { code: s.id ? syncCode(s.id) : null, device: s.device || "",
               last: s.last || 0, lastBy: s.lastBy || "", lost: !!s.lost,
               dirty: !!s.id && dirty, books: books.length,
               others: s.others || {},
               // From the mirror, so the panel has the list the moment it
               // opens rather than only after a sync.
               places: placesOf(s.mirror, slots, deviceName()),
               shared: Object.keys(s.mirror || {}).length };
    }
    if (rest === "name" && post) {
      const was = (s.device || "").trim();
      s.device = String(body.name || "").trim().slice(0, 40);
      saveSync(s);
      const now = deviceName();
      // An entry keeps the name that wrote it, which is right for another
      // device and wrong for this one under an old name. Cosmetic, so it
      // never fails the rename: the next sync relabels whatever it touches.
      if (s.id && was && was !== now && !syncLegacy(s.id)) {
        try {
          const out = await syncCall("/name", { id: s.id, from: was, to: now });
          s.mirror = (out.record || {}).books || {};
          if ((s.lastBy || "") === was) s.lastBy = now;
          saveSync(s);
        } catch (e) { /* renamed here regardless */ }
      }
      return { device: now };
    }
    /* An entry for a book this device does not have, and never will.
       "Not one of mine" stored nothing, so the same entry asked to be
       paired at every sync for ever. */
    if (rest === "drop" && post) {
      const slot = String(body.slot || "").trim();
      if (!s.id || !slot) return { error: "Nothing to remove." };
      try {
        const out = await syncCall("/drop", { id: s.id, slot });
        s.mirror = (out.record || {}).books || {};
        saveSync(s);
        return { ok: true };
      } catch (e) {
        return { error: e.lost ? "The sync record is gone from the service."
                                : e.message };
      }
    }
    if (rest === "forget" && post) {
      localStorage.removeItem(SYNC_KEY);
      return { ok: true };
    }
    if (rest === "new" && post) {
      try {
        const out = await syncCall("/new", { by: deviceName(), books: {} });
        saveSync({ id: out.id, last: 0, device: s.device || "" });
        return { code: syncCode(out.id) };
      } catch (e) { return { error: e.message }; }
    }
    if (rest === "join" && post) {
      try {
        const id = syncRecId(body.code);
        await syncCall("/read", { id });        // prove it exists before keeping it
        saveSync({ id, last: 0, device: s.device || "" });
        return { code: syncCode(id) };
      } catch (e) {
        return { error: e.lost ? "There is nothing at that code any more." : e.message };
      }
    }
    if (rest === "rebuild" && post) {
      try {
        const out = await syncCall("/new", { by: deviceName(), books: s.mirror || {} });
        s.id = out.id;
        s.lost = false;
        saveSync(s);
        return { code: syncCode(s.id), carried: Object.keys(s.mirror || {}).length };
      } catch (e) { return { error: e.message }; }
    }
    /* A short code another device can type. This route never existed here —
       the six-character pairing went into app.py and the phone's in-page copy
       and was never mirrored, so the web reader has never been able to show
       one. The same code is handed back until it expires: minting a new one
       on every open reads as the pairing resetting itself. */
    if (rest === "paircode" && post) {
      if (!s.id) return { error: "There is no code on this device yet." };
      const held = s.pair || {};
      const left = Math.round((held.until || 0) - Date.now() / 1000);
      if (held.code && left > 20) return { code: held.code, ttl: left };
      try {
        const out = await syncCall("/pair", { id: s.id });
        const ttl = out.ttl || 600;
        s.pair = { code: out.code, until: Math.round(Date.now() / 1000) + ttl };
        saveSync(s);
        return { code: out.code, ttl };
      } catch (e) { return { error: e.message || "Could not make a pairing code." }; }
    }
    /* Read and repaint, writing nothing — the refresh beside the places. */
    if (rest === "peek" && post) {
      if (!s.id) return { error: "No sync code yet." };
      let rec;
      try { rec = await syncCall("/read", { id: s.id }); }
      catch (e) { return e.lost ? { lost: true, error: "The sync record is gone from the service." }
                                : { error: e.message }; }
      const remote = (rec.record || {}).books || {};
      const who = deviceName();
      const others = {};
      for (const k of Object.keys(remote))
        if ((remote[k].by || "") !== who)
          others[k] = { pos: +(remote[k].pos || 0), by: remote[k].by || "", at: remote[k].at || 0 };
      s.mirror = remote; s.others = others; saveSync(s);
      return { ok: true, others, places: placesOf(remote, slots, who),
               shared: Object.keys(remote).length };
    }
    if (rest === "pair" && post) {
      const b = await getBook(String(body.id || ""));
      if (!b) return { error: "No such book." };
      if (body.slot) b.syncSlot = String(body.slot); else delete b.syncSlot;
      await putBook(b);
      return { ok: true };
    }
    if (rest === "now" && post) {
      if (!s.id) return { error: "No sync code yet." };
      const now = Math.floor(Date.now() / 1000);
      const who = deviceName();
      const lost = () => {
        s.lost = true; saveSync(s);
        return { lost: true, carried: Object.keys(s.mirror || {}).length,
                 error: "The sync record is gone from the service. Start a new one and this device's positions carry over — the other devices need the new code." };
      };
      if (syncLegacy(s.id)) return lost();

      // What this device has to say. Which reading wins is not decided here
      // any more; that is the Worker's, and having it in one place instead
      // of three is most of why sync was rebuilt.
      const mine = {}, retire = [];
      for (const slot of Object.keys(slots)) {
        const b = slots[slot];
        if (!(b.positionAt || 0)) { b.positionAt = now; await putBook(b); }
        mine[slot] = { name: b.title || "", pos: +(b.position || 0),
                       dur: +(b.duration || 0), at: b.positionAt || 0 };
      }
      // clear what a pairing left behind under the book's own id
      for (const b of books) if (b.syncSlot && b.syncSlot !== b.id) retire.push(b.id);

      let out;
      try { out = await syncCall("/sync", { id: s.id, by: who, books: mine, retire }); }
      catch (e) { return e.lost ? lost() : { error: e.message }; }

      const remote = (out.record || {}).books || {};
      const pushed = (out.took || []).filter(k => slots[k]).map(k => slots[k].title || k);
      const pulled = [], pulledIds = [];
      for (const slot of Object.keys(slots)) {
        const b = slots[slot], theirs = remote[slot];
        if (theirs && (theirs.at || 0) > (b.positionAt || 0)) {
          b.position = +(theirs.pos || 0);
          b.positionAt = theirs.at || 0;
          await putBook(b);
          pulled.push(b.title || slot);
          pulledIds.push(b.id);
        }
      }

      const entries = Object.keys(remote).map(k => remote[k]);
      // High-water mark, not our own clock: a reading pulled from a device
      // running fast would otherwise leave the dot permanently dirty.
      s.last = Math.max.apply(null, [now].concat(entries.map(e => e.at || 0)));
      s.mirror = remote;
      s.lost = false;
      s.lastBy = (entries.slice().sort((a, c) => (c.at || 0) - (a.at || 0))[0] || {}).by || who;
      // Where each other device has got to, so the reader can mark it.
      s.others = {};
      for (const k of Object.keys(remote))
        if ((remote[k].by || "") !== who)
          s.others[k] = { pos: +(remote[k].pos || 0), by: remote[k].by || "",
                          at: remote[k].at || 0 };
      saveSync(s);

      const taken = {};
      for (const k of Object.keys(slots)) taken[k] = true;
      const free = books.filter(b => !b.syncSlot);
      const unmatched = Object.keys(remote).filter(k => !taken[k]).map(slot => {
        const e = remote[slot];
        return { slot, name: e.name || "", pos: e.pos || 0, dur: e.dur || 0,
                 suggest: free
                   .filter(b => e.dur && Math.abs((b.duration || 0) - e.dur) <= MATCH_ON_DURATION)
                   .slice(0, 4)
                   .map(b => ({ id: b.id, title: b.title, duration: b.duration })) };
      });
      return { ok: true, last: s.last, by: s.lastBy, pulled, pushed,
               pulledIds, others: s.others,
               places: placesOf(remote, slots, who), unmatched };
    }
    return { error: "The web reader has no /api/sync/" + rest + "." };
  }

  function servedUrl(id, mode) {
    const direct = audioUrls.get(id);
    if (!direct) return "";
    if (mode === "direct" || !workerServed()) return direct;
    const url = new URL("spine-audio/" + id, location.href);
    if (attached.get(id)?.type) url.searchParams.set("type", attached.get(id).type);
    return url.href;
  }

  window.SpineLocal = {
    api,
    canKeep, keepCopy, keptBlob, hasKept, dropCopy, askPersist, spaceLeft,
    heldAudio: id => attached.get(id) || null,
    /* A same-origin URL the worker answers with proper 206s, falling back
       to the blob when there is no worker yet.

       "direct" asks for the blob outright. That is the escape hatch for a
       browser whose media element never reaches the service worker at all:
       WebKit has a long history there, and a page-level fetch succeeding
       proves nothing, because it is the media load specifically that is
       routed differently. Rather than guess which browsers are affected,
       the reader tries the worker, and asks for this if the element says
       it could not load. */
    audioUrl: servedUrl,
    reoffer: id => { const b = attached.get(id); if (b) tellWorker(id, b); return !!b; },
    hasAudio,
    addAudiobook,
    isAudioFile: audioFileName,
    trackUrl: (id, i) => servedUrl(trackKey(id, i)),
    addBundle,
    receiveByCode,
    attachAudio,
    looksLikeBundle,
    idForAudio,
    getBook,
    listBooks: allBooks,
  };
})();
