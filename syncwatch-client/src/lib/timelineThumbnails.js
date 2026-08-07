export function createThumbnails(file, setUnavailable) {
  const cache = new Map();
  let worker, scheduled, timeout, canvas;
  let wanted = null;
  let decoding = null;
  let failed = null;
  let disabled = false;

  function stop() {
    clearTimeout(timeout);
    worker?.terminate();
    worker = null;
    decoding = null;
  }

  function disable() {
    disabled = true;
    stop();
    showUnavailable();
  }

  function show(bitmap) {
    try {
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      canvas.hidden = false;
      setUnavailable(false);
    } catch {
      disable();
    }
  }

  function showUnavailable() {
    if (!canvas) return;
    canvas.hidden = true;
    setUnavailable(true);
  }

  function remember(time, bitmap) {
    cache.delete(time);
    cache.set(time, bitmap);
    if (cache.size > 24) {
      const oldest = cache.keys().next().value;
      cache.get(oldest).close();
      cache.delete(oldest);
    }
  }

  function schedule() {
    // Use a fixed window so continuous movement cannot postpone decoding.
    if (scheduled == null && !disabled && decoding === null && wanted !== null &&
        wanted !== failed && !cache.has(wanted)) {
      scheduled = setTimeout(decode, 80);
    }
  }

  function failRequest() {
    failed = decoding;
    stop();
    if (wanted === failed) showUnavailable();
    schedule();
  }

  function decode() {
    scheduled = null;
    if (disabled || wanted === null || wanted === failed || cache.has(wanted)) return;
    clearTimeout(timeout);
    decoding = wanted;
    try {
      const opening = !worker;
      const active = worker ??= new Worker(new URL("./thumbnailWorker.js", import.meta.url), { type: "module" });
      active.onerror = active.onmessageerror = () => {
        if (active === worker) disable();
      };
      active.onmessage = ({ data }) => {
        if (active !== worker) return data?.close?.();
        clearTimeout(timeout);
        if (data === "unavailable") return disable();
        if (data === "retry") return failRequest();
        const completed = decoding;
        decoding = null;
        timeout = setTimeout(stop, 10000);
        if (data) {
          remember(completed, data);
          // An in-flight frame may fill the preview while the latest target waits for a decode.
          if (canvas && (completed === wanted || !cache.has(wanted))) show(data);
        } else {
          failed = completed;
          if (completed === wanted) showUnavailable();
        }
        schedule();
      };
      timeout = setTimeout(failRequest, 2500);
      active.postMessage({ file: opening ? file : undefined, time: decoding });
    } catch {
      disable();
    }
  }

  function request(time, target) {
    if (wanted === time && canvas === target) return;
    wanted = time;
    canvas = target;
    if (!canvas) {
      clearTimeout(scheduled);
      scheduled = null;
      if (decoding !== null) stop();
      return;
    }
    const bitmap = cache.get(time);
    if (bitmap) {
      remember(time, bitmap);
      show(bitmap);
    } else {
      if (disabled || time === failed) showUnavailable();
      else {
        setUnavailable(false);
        schedule();
      }
    }
  }

  function dispose() {
    request(null, null);
    stop();
    for (const bitmap of cache.values()) bitmap.close();
    cache.clear();
  }

  return { request, dispose };
}
