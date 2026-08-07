export function createThumbnails(file) {
  const cache = new Map();
  let worker, debounce, timeout, canvas;
  let wanted = null;
  let decoding = null;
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
  }

  function show(bitmap) {
    cache.delete(wanted);
    try {
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      canvas.hidden = false;
    } catch {
      bitmap.close();
      disable();
      return;
    }
    cache.set(wanted, bitmap);
    if (cache.size > 24) {
      const oldest = cache.keys().next().value;
      cache.get(oldest).close();
      cache.delete(oldest);
    }
  }

  function decode() {
    debounce = null;
    if (disabled || decoding !== null || wanted === null || cache.has(wanted)) return;
    clearTimeout(timeout);
    decoding = wanted;
    try {
      const opening = !worker;
      worker ??= new Worker(new URL("./thumbnailWorker.js", import.meta.url), { type: "module" });
      worker.onerror = worker.onmessageerror = (event) => {
        if (event.target === worker) disable();
      };
      worker.onmessage = function ({ data: bitmap }) {
        if (this !== worker) return bitmap?.close?.();
        clearTimeout(timeout);
        if (bitmap === false) return disable();
        const current = decoding === wanted;
        decoding = null;
        timeout = setTimeout(stop, 10000);
        if (current && bitmap) show(bitmap);
        if (!current) {
          bitmap?.close();
          if (!debounce) decode();
        }
      };
      timeout = setTimeout(disable, 2500);
      worker.postMessage({ file: opening ? file : undefined, time: wanted });
    } catch {
      disable();
    }
  }

  function request(time, target) {
    if (wanted === time && canvas === target) return;
    clearTimeout(debounce);
    debounce = null;
    wanted = time;
    canvas = target;
    if (!canvas) {
      if (decoding !== null) stop();
      return;
    }
    canvas.hidden = true;
    if (cache.has(time)) show(cache.get(time));
    else if (!disabled && decoding !== time) debounce = setTimeout(decode, 80);
  }

  function dispose() {
    request(null, null);
    disable();
    for (const bitmap of cache.values()) bitmap.close();
    cache.clear();
  }

  return { request, dispose };
}
