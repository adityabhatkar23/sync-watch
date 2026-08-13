// Ordered reliable channel. Requests contain uint32 id, float64 byte offset,
// uint32 length. Each response fragment starts with the same uint32 id.
const block = 256 * 1024;
const limit = 8 * 1024 * 1024;

function validRange(start, length, size) {
  return Number.isSafeInteger(size) && Number.isSafeInteger(start) && start >= 0 &&
    Number.isSafeInteger(length) && length > 0 && length <= size - start;
}

export function serveRanges(channel, file, maxMessageSize) {
  const payload = Math.min(16384, maxMessageSize) - 4;
  if (!Number.isInteger(payload) || payload < 1024) throw new Error("Unsupported channel message size.");
  channel.binaryType = "arraybuffer";
  channel.bufferedAmountLowThreshold = 32768;
  let pending;
  let closed = false;
  function stop() {
    closed = true;
    clearTimeout(pending?.timer);
    pending = null;
    channel.close();
  }
  function pump() {
    try {
      while (pending?.bytes && channel.bufferedAmount < 65536) {
        const { bytes, id } = pending;
        const part = bytes.subarray(0, payload);
        const frame = new Uint8Array(4 + part.length);
        new DataView(frame.buffer).setUint32(0, id);
        frame.set(part, 4);
        channel.send(frame);
        pending.bytes = bytes.subarray(part.length);
        if (!pending.bytes.length) {
          clearTimeout(pending.timer);
          pending = null;
        }
      }
    } catch { stop(); }
  }
  channel.onbufferedamountlow = pump;
  channel.onclose = channel.onerror = stop;
  channel.onmessage = async ({ data }) => {
    if (closed || pending || !(data instanceof ArrayBuffer) || data.byteLength !== 16) return stop();
    const request = new DataView(data);
    const id = request.getUint32(0);
    const start = request.getFloat64(4);
    const length = request.getUint32(12);
    if (!id || length > block || !validRange(start, length, file.size)) return stop();
    pending = { id, timer: setTimeout(stop, 15000) };
    try {
      const bytes = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
      if (closed || bytes.length !== length) return stop();
      pending.bytes = bytes;
      pump();
    } catch { stop(); }
  };
  return stop;
}

export function rangeReader(channel, size) {
  channel.binaryType = "arraybuffer";
  let serial = 0;
  let active;
  let queued = 0;
  let closed = false;
  let tail = Promise.resolve();
  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(active?.timer);
    active?.reject(new Error("File sharing ended or timed out."));
    active = null;
    channel.close();
  }
  channel.onclose = channel.onerror = stop;
  channel.onmessage = ({ data }) => {
    if (!active || !(data instanceof ArrayBuffer) || data.byteLength <= 4 || data.byteLength > 16384 ||
        new DataView(data).getUint32(0) !== serial || data.byteLength - 4 > active.remaining.length) return stop();
    active.remaining.set(new Uint8Array(data, 4));
    active.remaining = active.remaining.subarray(data.byteLength - 4);
    if (!active.remaining.length) {
      clearTimeout(active.timer);
      active.resolve();
      active = null;
    }
  };
  function request(start, remaining) {
    return new Promise((resolve, reject) => {
      if (closed || serial === 0xffffffff) return reject(new Error("File stream unavailable."));
      const header = new DataView(new ArrayBuffer(16));
      header.setUint32(0, ++serial);
      header.setFloat64(4, start);
      header.setUint32(12, remaining.length);
      active = { remaining, resolve, reject, timer: setTimeout(stop, 15000) };
      try { channel.send(header.buffer); } catch { stop(); }
    });
  }
  return {
    getSize: () => size,
    maxCacheSize: limit,
    prefetchProfile: "fileSystem",
    dispose: stop,
    async read(start, end) {
      if (closed || queued >= 16 || end - start > limit || !validRange(start, end - start, size)) {
        throw new Error("Unsupported file range or excessive concurrent reads.");
      }
      queued++;
      const result = tail.then(async () => {
        const bytes = new Uint8Array(end - start);
        for (let index = 0; index < bytes.length; index += block) {
          await request(start + index, bytes.subarray(index, index + block));
        }
        return bytes;
      }).finally(() => queued--);
      tail = result.catch(() => {});
      return result;
    },
  };
}
