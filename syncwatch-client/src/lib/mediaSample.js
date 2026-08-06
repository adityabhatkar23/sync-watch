const sliceSize = 64 * 1024;
const encoder = new TextEncoder();

async function sha256(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sampleMedia(file, signal) {
  const { size } = file;
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error("Invalid media size");
  const header = encoder.encode(`syncwatch:sample:v1:${size}:`);
  const bytes = new Uint8Array(header.length + Math.min(size, 3 * sliceSize));
  bytes.set(header);
  const starts = size <= 3 * sliceSize ? [0, sliceSize, 2 * sliceSize]
    : [0, Math.floor((size - sliceSize) / 2), size - sliceSize];
  let offset = header.length;
  for (const start of starts) {
    if (start >= size) break;
    signal?.throwIfAborted();
    const end = Math.min(start + sliceSize, size);
    const chunk = await file.slice(start, end).arrayBuffer();
    signal?.throwIfAborted();
    if (chunk.byteLength !== end - start) throw new Error("Incomplete media sample");
    bytes.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }
  const id = await sha256(bytes);
  signal?.throwIfAborted();
  return id;
}

export async function roomSample(id, generation) {
  return `v1:${await sha256(encoder.encode(`syncwatch:room:v1:${generation}:${id}`))}`;
}
