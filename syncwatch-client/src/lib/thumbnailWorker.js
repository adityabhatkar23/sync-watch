import { CanvasSink, CustomSource, Input, MATROSKA, MP4, QTFF, WEBM } from "mediabunny";

const MiB = 1024 * 1024;
let input;
let sink;
let first;
let bytes;
let reads;

async function open(file) {
  const source = new CustomSource({
    getSize: () => file.size,
    maxCacheSize: 2 * MiB,
    prefetchProfile: "fileSystem",
    async read(start, end) {
      bytes += end - start;
      if (++reads > 128 || bytes > 8 * MiB || end - start > 4 * MiB) throw new Error("Thumbnail read limit");
      return new Uint8Array(await file.slice(start, end).arrayBuffer());
    },
  });
  input = new Input({ source, formats: [MP4, QTFF, MATROSKA, WEBM] });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error("No video track");
  const width = await track.getCodedWidth();
  const height = await track.getCodedHeight();
  if (!(width > 0 && height > 0) || width > 4096 || height > 4096 || width * height > 4096 * 1024 || !await track.canDecode()) {
    throw new Error("Unsupported thumbnail format");
  }
  first = await track.getFirstTimestamp();
  sink = new CanvasSink(track, { width: 160, height: 90, fit: "contain", poolSize: 1 });
}

self.onmessage = async ({ data: { file, time } }) => {
  // Include opening the file and locating its index in the first request's budget.
  bytes = reads = 0;
  try {
    if (!sink) await open(file);
    const frame = await sink.getCanvas(Math.max(first, time));
    if (!frame || Math.abs(frame.timestamp - time) > 1) return self.postMessage(null);
    const bitmap = frame.canvas.transferToImageBitmap();
    self.postMessage(bitmap, [bitmap]);
  } catch {
    input?.dispose();
    // An indexed seek or decode can fail for one region of an otherwise usable file.
    self.postMessage(sink ? "retry" : "unavailable");
  }
};
