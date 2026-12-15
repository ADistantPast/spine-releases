/* Present a folder of tracks to the reader as one book-length media clock. */
function audiobookPlayer(element) {
  const nativeTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
  const basePause = element.pause.bind(element);
  let parts = [], index = 0, pending = null, continuing = false;

  function advance(next, at, play) {
    index = next;
    pending = at;
    continuing = play;
    element.src = parts[index].src;
    if (play) element.play().catch(error => {
      if (error.name !== "AbortError") {
        continuing = false;
        element.dispatchEvent(new Event("pause"));
      }
    });
  }

  Object.defineProperty(element, "currentTime", {
    configurable: true,
    get() {
      if (!parts.length) return nativeTime.get.call(element);
      const part = parts[index];
      return part.start + Math.min(part.duration, pending ?? nativeTime.get.call(element));
    },
    set(seconds) {
      if (!parts.length) return nativeTime.set.call(element, seconds);
      const last = parts.length - 1;
      const at = Math.min(parts[last].start + parts[last].duration, Math.max(0, seconds));
      let next = index;
      while (next > 0 && at < parts[next].start) next--;
      while (next < last && at >= parts[next + 1].start) next++;
      const local = at - parts[next].start;
      if (next !== index) advance(next, local, continuing || !element.paused);
      else if (pending !== null) pending = local;
      else nativeTime.set.call(element, local);
    }
  });

  element.pause = () => {
    if (continuing && element.paused) {
      continuing = false;
      element.dispatchEvent(new Event("pause"));
    } else {
      continuing = false;
      basePause();
    }
  };

  element.addEventListener("loadedmetadata", () => {
    if (!parts.length || pending === null) return;
    const offset = pending;
    pending = null;
    continuing = false;
    if (offset > 0) {
      nativeTime.set.call(element, Math.min(offset, element.duration));
    }
  });
  element.addEventListener("pause", event => {
    if (parts.length && (continuing || (element.ended && index < parts.length - 1))) {
      event.stopImmediatePropagation();
    }
  }, true);
  element.addEventListener("ended", event => {
    if (parts.length && index < parts.length - 1) {
      event.stopImmediatePropagation();
      advance(index + 1, 0, true);
    }
  }, true);
  element.addEventListener("error", () => { continuing = false; }, true);

  return {
    clear() { parts = []; pending = null; continuing = false; },
    load(tracks, source) {
      let start = 0;
      parts = tracks.map((track, i) => {
        const part = {start, duration: track.duration, src: source(i)};
        start += track.duration;
        return part;
      });
      advance(0, 0, false);
    },
    get split() { return parts.length > 0; },
  };
}
