import { remuxSegment } from "./mediaTracks";

export function waitForMedia(target, event, signal, action) {
  return new Promise((resolve, reject) => {
    let timeout;
    const cleanup = () => {
      clearTimeout(timeout);
      target.removeEventListener(event, success);
      target.removeEventListener("error", failure);
      signal?.removeEventListener("abort", aborted);
    };
    const success = () => { cleanup(); resolve(); };
    const failure = () => { cleanup(); reject(new Error("The browser could not play this media stream.")); };
    const aborted = () => { cleanup(); reject(new DOMException("Media loading cancelled", "AbortError")); };
    target.addEventListener(event, success, { once: true });
    target.addEventListener("error", failure, { once: true });
    signal?.addEventListener("abort", aborted, { once: true });
    timeout = setTimeout(() => { cleanup(); reject(new Error("Media loading timed out. Try another audio track or file.")); }, 15000);
    if (signal?.aborted) { aborted(); return; }
    try { action?.(); } catch (error) { cleanup(); reject(error); }
  });
}

export function createRemuxPlayback(video, media, audio, startTime, signal, onError) {
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  let buffer;
  let busy = false;
  let requested = false;
  let disposed = false;
  let failed = false;
  let nextStart = startTime;
  let finished = false;
  let pendingSegment;
  let ahead = 12;
  function seek() {
    if (buffer && rangeEnd(video.currentTime) === null) pendingSegment?.abort();
    request();
  }

  const append = (data) => waitForMedia(buffer, "updateend", signal, () => buffer.appendBuffer(data));
  const rangeEnd = (time) => {
    for (let index = 0; index < buffer.buffered.length; index++) {
      if (time >= buffer.buffered.start(index) - 0.05 && time < buffer.buffered.end(index) - 0.05) return buffer.buffered.end(index);
    }
    return null;
  };
  async function pump() {
    if (!buffer || disposed || failed) return;
    if (busy) { requested = true; return; }
    busy = true;
    try {
      do {
        requested = false;
        signal.throwIfAborted();
        const time = video.currentTime;
        const bufferedEnd = rangeEnd(time);
        if (bufferedEnd !== null && (bufferedEnd - time >= ahead || finished)) break;
        if (Number.isFinite(media.duration) && time >= media.duration - 0.05) break;
        if (bufferedEnd === null) {
          nextStart = time;
          finished = false;
          if (buffer.buffered.length) {
            await waitForMedia(buffer, "updateend", signal, () => buffer.remove(0, Infinity));
          }
        }
        const started = performance.now();
        pendingSegment = new AbortController();
        const readSignal = AbortSignal.any([signal, pendingSegment.signal]);
        const segment = await remuxSegment(media, audio, nextStart, nextStart + 6, readSignal);
        readSignal.throwIfAborted();
        pendingSegment = null;
        // Include transport and remux time in the reserve for the next six seconds.
        ahead = Math.min(24, Math.max(12, (performance.now() - started) / 250));
        signal.throwIfAborted();
        if (disposed) return;
        await append(segment.data);
        nextStart = segment.end;
        finished = segment.done;
        if (time > 20 && buffer.buffered.length && buffer.buffered.start(0) < time - 20) {
          await waitForMedia(buffer, "updateend", signal, () => buffer.remove(0, time - 15));
        }
        requested = !finished && (rangeEnd(video.currentTime) ?? 0) - video.currentTime < ahead;
      } while (requested && !disposed);
      if (finished && source.readyState === "open" && !buffer.updating) source.endOfStream();
    } catch (error) {
      if (!disposed && error.name !== "AbortError") { failed = true; onError(error); }
    } finally {
      busy = false;
      if (requested && !disposed && !failed) request();
    }
  }
  const request = () => { pump(); };
  const ready = (async () => {
    const segment = await remuxSegment(media, audio, startTime, startTime + 6, signal);
    signal.throwIfAborted();
    if (disposed) throw new DOMException("Media loading cancelled", "AbortError");
    await waitForMedia(source, "sourceopen", signal, () => { video.src = url; });
    buffer = source.addSourceBuffer(segment.mime);
    await Promise.all([
      waitForMedia(video, "loadedmetadata", signal),
      append(segment.data),
    ]);
    if (Number.isFinite(media.duration) && media.duration > 0) source.duration = media.duration;
    nextStart = segment.end;
    finished = segment.done;
    if (Math.abs(video.currentTime - startTime) > 0.001) {
      await waitForMedia(video, "seeked", signal, () => { video.currentTime = startTime; });
    }
    if (video.readyState < 3) await waitForMedia(video, "canplay", signal);
    for (const name of ["timeupdate", "waiting"]) video.addEventListener(name, request);
    video.addEventListener("seeking", seek);
    request();
  })();
  return {
    url,
    ready,
    dispose() {
      disposed = true;
      pendingSegment?.abort();
      video.removeEventListener("seeking", seek);
      for (const name of ["timeupdate", "waiting"]) video.removeEventListener(name, request);
      URL.revokeObjectURL(url);
    },
  };
}
