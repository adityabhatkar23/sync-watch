import { cueText, decodeSubtitle, subtitleLimits } from "./subtitles";
import { trackLabel } from "./trackLabels";

class FileReader {
  constructor(file, signal) {
    this.file = file;
    this.signal = signal;
    this.pageSize = 512;
    this.cache = new Uint8Array();
    this.offset = 0;
    this.operations = 0;
  }

  async read(offset, size, signal = this.signal) {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > this.file.size || size > 32 * 1024 * 1024) {
      throw new Error("Invalid subtitle container data.");
    }
    if (++this.operations > 2000000) throw new Error("Subtitle container metadata exceeds the supported limits.");
    if (this.operations % 1000 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      signal?.throwIfAborted();
    }
    if (size <= this.pageSize) {
      if (offset < this.offset || offset + size > this.offset + this.cache.length) {
        const page = await this.file.slice(offset, Math.min(this.pageEnd ?? this.file.size, offset + this.pageSize)).arrayBuffer();
        signal?.throwIfAborted();
        this.cache = new Uint8Array(page);
        this.offset = offset;
      }
      return this.cache.subarray(offset - this.offset, offset - this.offset + size);
    }
    const data = await this.file.slice(offset, offset + size).arrayBuffer();
    signal?.throwIfAborted();
    return new Uint8Array(data);
  }
}

function unsigned(data) {
  let value = 0;
  for (const byte of data) value = value * 256 + byte;
  if (!Number.isSafeInteger(value)) throw new Error("Invalid subtitle container offset.");
  return value;
}

function vint(data, offset = 0, keepMarker = false) {
  let length = 1;
  while (length <= 8 && !(data[offset] & (128 >> (length - 1)))) length++;
  if (length > 8 || offset + length > data.length) throw new Error("Invalid Matroska element.");
  let value = keepMarker ? data[offset] : data[offset] & ((128 >> (length - 1)) - 1);
  let unknown = !keepMarker && value === (128 >> (length - 1)) - 1;
  for (let index = 1; index < length; index++) {
    value = value * 256 + data[offset + index];
    unknown &&= data[offset + index] === 255;
  }
  return { value, length, unknown };
}

function elementHeader(header, offset, end) {
  const id = vint(header, 0, true);
  if (id.length > 4) throw new Error("Invalid Matroska element ID.");
  const size = vint(header, id.length);
  const start = offset + id.length + size.length;
  const finish = size.unknown ? end : start + size.value;
  if (!Number.isSafeInteger(finish) || finish <= offset || finish > end) throw new Error("Invalid Matroska element size.");
  return { id: id.value, start, end: finish, unknown: size.unknown };
}

async function element(reader, offset, end) {
  return elementHeader(await reader.read(offset, Math.min(12, end - offset)), offset, end);
}

async function elements(reader, start, end) {
  const result = [];
  let offset = start;
  while (offset < end) {
    if (result.length >= 100000) throw new Error("Too many subtitle container elements.");
    const item = await element(reader, offset, end);
    result.push(item);
    offset = item.end;
  }
  return result;
}

const matroskaCodecs = { "S_TEXT/UTF8": "srt", "S_TEXT/WEBVTT": "vtt", "D_WEBVTT/SUBTITLES": "vtt", "D_WEBVTT/CAPTIONS": "vtt", "S_TEXT/ASS": "ass", "S_TEXT/SSA": "ssa" };

// SeekHead offsets are relative to the Segment payload. CueRelativePosition is
// relative to the Cluster payload, after its variable-length element header.
async function findCues(reader, seekHead, segment) {
  for (const seek of await elements(reader, seekHead.start, seekHead.end)) {
    if (seek.id !== 0x4dbb) continue;
    const fields = await elements(reader, seek.start, seek.end);
    const id = fields.find((item) => item.id === 0x53ab);
    const position = fields.find((item) => item.id === 0x53ac);
    if (id && position && unsigned(await reader.read(id.start, id.end - id.start)) === 0x1c53bb6b) {
      return segment.start + unsigned(await reader.read(position.start, position.end - position.start));
    }
  }
}

function* indexElements(data, start = 0, end = data.length) {
  let count = 0;
  for (let offset = start; offset < end;) {
    if (++count > 100000) throw new Error("Too many Matroska index entries.");
    const item = elementHeader(data.subarray(offset, end), offset, end);
    yield item;
    offset = item.end;
  }
}

async function subtitleIndex(reader, offset, segment, number, scale) {
  if (offset === undefined || offset < segment.start || offset >= segment.end) return [];
  const index = await element(reader, offset, segment.end);
  if (index.id !== 0x1c53bb6b || index.end - index.start > subtitleLimits.bytes) return [];
  const data = await reader.read(index.start, index.end - index.start);
  const value = (item) => unsigned(data.subarray(item.start, item.end));
  const entries = [];
  let points = 0;
  for (const point of indexElements(data)) {
    if (point.id !== 0xbb) continue;
    if (++points % 4096 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      reader.signal?.throwIfAborted();
    }
    const fields = Array.from(indexElements(data, point.start, point.end));
    const time = fields.find((item) => item.id === 0xb3);
    for (const position of fields) {
      if (position.id !== 0xb7) continue;
      const parts = {};
      for (const field of indexElements(data, position.start, position.end)) {
        if ([0xf7, 0xf1, 0xf0, 0xb2].includes(field.id)) parts[field.id] = value(field);
      }
      if (parts[0xf7] !== number) continue;
      const cluster = segment.start + parts[0xf1];
      const relative = parts[0xf0];
      const duration = parts[0xb2];
      if (!time || !duration || !Number.isSafeInteger(cluster + relative) || cluster + relative >= segment.end) return [];
      entries.push({ cluster, relative, time: value(time) * scale / 1e9, duration: duration * scale / 1e9 });
      if (entries.length > subtitleLimits.cues) throw new RangeError("The embedded track exceeds 50,000 subtitle cues.");
    }
  }
  return entries;
}

// A single producer owns the unread entries. Changing the playback position
// replaces its priority list, never the cues already delivered to the player.
function* prioritize(entries, getTime) {
  let target = -Infinity;
  let urgent = [];
  let next = 0;
  while (next < entries.length) {
    const time = getTime?.() ?? 0;
    if (getTime && Math.abs(time - target) >= 1) {
      target = time;
      urgent = entries.filter((entry) => !entry.done && entry.time < time + 15 && entry.time + entry.duration > time).reverse();
    }
    const entry = urgent.pop() || entries[next++];
    if (entry.done) continue;
    entry.done = true;
    // Publish overlapping events together as soon as the destination is ready.
    const following = urgent.at(-1);
    yield { entry, ready: entry.time <= time && entry.time + entry.duration > time && (!following || following.time > time) };
  }
}

async function clusterTime(reader, cluster, scale) {
  let position = cluster.start;
  for (let count = 0; position < cluster.end && count < 32; count++) {
    const child = await element(reader, position, cluster.end);
    if (child.id === 0xe7) return unsigned(await reader.read(child.start, child.end - child.start)) * scale / 1e9;
    position = child.end;
  }
  throw new Error("Missing Matroska cluster timestamp.");
}

// Without subtitle Cues, walk sized clusters once. For a distant seek skip
// payloads until the destination, then backfill earlier clusters (long cues).
async function* scanClusters(reader, segment, scale, getTime) {
  const clusters = [];
  let position = segment.start;
  let next = 0;
  let target = -Infinity;
  let priority = [];
  while (next < clusters.length || position < segment.end) {
    const time = getTime?.() ?? 0;
    if (position < segment.end && (next === clusters.length || clusters.at(-1).time < time)) {
      const item = await element(reader, position, segment.end);
      position = item.end;
      if (item.id !== 0x1f43b675) continue;
      if (item.unknown) throw new Error("Subtitles in Matroska files with unknown cluster sizes are unsupported.");
      if (clusters.length >= 100000) throw new Error("Too many Matroska clusters.");
      item.time = await clusterTime(reader, item, scale);
      clusters.push(item);
      if (item.time < time && position < segment.end) continue;
    }
    if (Math.abs(time - target) >= 1) {
      target = time;
      // A block may start on either side of its cluster timestamp. Visit the
      // neighboring clusters first, then work backwards for earlier overlaps.
      const at = Math.max(0, clusters.findLastIndex((cluster) => cluster.time <= time));
      const neighbors = clusters.slice(Math.max(0, at - 1), at + 2);
      priority = clusters.slice(Math.max(0, at - 16), Math.max(0, at - 1)).concat(neighbors.reverse());
    }
    const cluster = priority.pop() || clusters[next++];
    if (cluster.done) continue;
    cluster.done = true;
    yield cluster;
  }
}

async function* matroskaBatches(file, options) {
  const { segment, scale, number, codec, format, defaultDuration, start, end, signal, getTime, cuesOffset } = options;
  const reader = new FileReader(file, signal);
  const ass = format === "ass" || format === "ssa";
  const seen = new Set();
  let bytes = 0;
  let cues = [];
  const readBlock = async (child, cluster, indexed) => {
    let block = child;
    let duration = defaultDuration;
    if (child.id === 0xa0) {
      const parts = await elements(reader, child.start, child.end);
      block = parts.find((part) => part.id === 0xa1);
      const length = parts.find((part) => part.id === 0x9b);
      if (length) duration = unsigned(await reader.read(length.start, length.end - length.start)) * scale / 1e9;
    } else if (child.id !== 0xa3) return false;
    if (!block || block.end - block.start < 4) return false;
    const header = await reader.read(block.start, Math.min(12, block.end - block.start));
    const track = vint(header);
    if (track.value !== number) return false;
    if (seen.has(block.start)) return true;
    if (header[track.length + 2] & 6) throw new Error("Laced subtitle packets are unsupported.");
    const relative = new DataView(header.buffer, header.byteOffset, header.byteLength).getInt16(track.length);
    const timestamp = cluster.time + relative * scale / 1e9;
    if (indexed && Math.abs(timestamp - indexed.time) > 0.001) return false;
    if (timestamp > end || timestamp + duration < start || duration <= 0) return true;
    const size = block.end - block.start - track.length - 3;
    bytes += size;
    if (bytes > subtitleLimits.bytes || seen.size >= subtitleLimits.cues || size > subtitleLimits.line) throw new Error("Embedded subtitles exceed the 8 MB, 50,000 cue or 64 KB packet limit.");
    let text = decodeSubtitle(await reader.read(block.start + track.length + 3, size));
    if (codec.startsWith("D_WEBVTT/")) text = text.split("\n").slice(2).join("\n");
    seen.add(block.start);
    cues.push({ start: timestamp, end: timestamp + duration, text: ass ? text : cueText(text) });
    return true;
  };

  let index;
  try {
    index = await subtitleIndex(reader, cuesOffset, segment, number, scale);
  } catch (error) {
    // A corrupt optional seek table must not prevent sequential extraction.
    if (signal?.aborted || error.name !== "Error") throw error;
    index = [];
  }
  let last = performance.now();
  let first = true;
  const flush = () => {
    const batch = cues;
    cues = [];
    last = performance.now();
    first = false;
    return batch;
  };
  let fallback = !index.length;
  let cluster;
  for (const { entry, ready } of prioritize(index, getTime)) {
    if (entry.time > end || entry.time + entry.duration < start) continue;
    if (cluster?.offset !== entry.cluster) {
      cluster = await element(reader, entry.cluster, segment.end);
      if (cluster.id !== 0x1f43b675) { fallback = true; break; }
      cluster.offset = entry.cluster;
      cluster.time = await clusterTime(reader, cluster, scale);
    }
    const offset = cluster.start + entry.relative;
    if (offset >= cluster.end || !await readBlock(await element(reader, offset, cluster.end), cluster, entry)) {
      fallback = true;
      break;
    }
    if (getTime && index.length > 64 && cues.length && (ready || cues.length >= (first ? 8 : 128) || performance.now() - last > 60)) yield flush();
  }
  if (fallback) {
    for await (const item of scanClusters(reader, segment, scale, getTime)) {
      // Coalesce adjacent packet headers. SimpleBlocks have no BlockDuration
      // and cannot supply a timed cue without a track DefaultDuration.
      reader.pageSize = 256 * 1024;
      reader.pageEnd = item.end;
      let count = 0;
      for (let offset = item.start; offset < item.end;) {
        if (++count > 100000) throw new Error("Too many subtitle container elements.");
        const child = await element(reader, offset, item.end);
        offset = child.end;
        if (child.id === 0xa0 || (child.id === 0xa3 && defaultDuration)) await readBlock(child, item);
        if (getTime && cues.length >= 128) yield flush();
      }
      reader.pageSize = 512;
      reader.pageEnd = undefined;
      if (getTime && cues.length && (first || performance.now() - last > 60)) yield flush();
    }
  }
  if (!seen.size && start === 0 && end === Infinity) throw new Error("No timed text cues were found in this track.");
  if (cues.length) yield cues;
}

async function inspectMatroska(reader) {
  let segment;
  let offset = 0;
  while (offset < reader.file.size) {
    const item = await element(reader, offset, reader.file.size);
    if (item.id === 0x18538067) { segment = item; break; }
    offset = item.end;
  }
  if (!segment) return [];
  let scale = 1000000;
  let entries = [];
  let cuesOffset;
  offset = segment.start;
  for (let count = 0; offset < segment.end && count < 256; count++) {
    const item = await element(reader, offset, segment.end);
    if (item.id === 0x114d9b74) cuesOffset = await findCues(reader, item, segment) ?? cuesOffset;
    if (item.id === 0x1c53bb6b) cuesOffset = offset;
    if (item.id === 0x1549a966) {
      for (const child of await elements(reader, item.start, item.end)) {
        if (child.id === 0x2ad7b1) scale = unsigned(await reader.read(child.start, child.end - child.start));
      }
    }
    if (item.id === 0x1654ae6b) entries = await elements(reader, item.start, item.end);
    if (item.id === 0x1f43b675) break;
    offset = item.end;
  }
  const tracks = [];
  for (const entry of entries.filter((item) => item.id === 0xae)) {
    const info = { language: "und", default: true, forced: false, source: "embedded" };
    let type = 0;
    let number = 0;
    let privateData = "";
    let defaultDuration = 0;
    let compressed = false;
    for (const child of await elements(reader, entry.start, entry.end)) {
      const size = child.end - child.start;
      if ([0xd7, 0x83, 0x88, 0x55aa, 0x23e383].includes(child.id)) {
        const value = unsigned(await reader.read(child.start, size));
        if (child.id === 0xd7) number = value;
        if (child.id === 0x83) type = value;
        if (child.id === 0x88) info.default = Boolean(value);
        if (child.id === 0x55aa) info.forced = Boolean(value);
        if (child.id === 0x23e383) defaultDuration = value / 1e9;
      } else if ([0x86, 0x536e, 0x22b59c, 0x22b59d, 0x63a2].includes(child.id)) {
        if (size > subtitleLimits.bytes) throw new Error("Subtitle track metadata is too large.");
        const value = decodeSubtitle(await reader.read(child.start, size));
        if (child.id === 0x86) info.codec = value;
        if (child.id === 0x536e) info.title = value;
        if (child.id === 0x22b59d || (child.id === 0x22b59c && info.language === "und")) info.language = value;
        if (child.id === 0x63a2) privateData = value;
      } else if (child.id === 0x6d80) compressed = true;
    }
    if (type !== 17) continue;
    if (tracks.length >= 64) throw new Error("Too many subtitle tracks.");
    const format = matroskaCodecs[info.codec];
    const unsupported = compressed ? "Compressed subtitles are unsupported" : !format ? `${info.codec?.includes("PGS") ? "PGS" : info.codec === "S_VOBSUB" ? "VobSub" : info.codec || "Unknown format"} — unsupported` : "";
    tracks.push({
      ...info, id: `embedded-${number}`, format, unsupported, label: trackLabel({ ...info, codec: { srt: "SubRip", vtt: "WebVTT", ass: "ASS", ssa: "SSA" }[format] || info.codec }, tracks.length, "Subtitle"),
      async load(start, end, signal, getTime) {
        const batches = matroskaBatches(reader.file, { segment, scale, number, codec: info.codec, format, defaultDuration, start, end, signal, getTime, cuesOffset });
        const { value: cues = [] } = await batches.next();
        if (["ass", "ssa"].includes(format)) {
          const prefix = privateData.split(/^\[Events\]/im)[0];
          const ssa = /^ScriptType:\s*v4\.00\s*$/im.test(prefix);
          const header = `${prefix}\n[Events]\nFormat: ${ssa ? "Marked" : "Layer"}, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
          const dialogue = (batch) => matroskaDialogue(batch, ssa);
          return { format: "ass", content: header + dialogue(cues), batches, dialogue };
        }
        return { format: "vtt", cues, batches };
      },
    });
  }
  return tracks;
}

function assTime(seconds) {
  const value = Math.max(0, Math.round(seconds * 100));
  return `${Math.floor(value / 360000)}:${String(Math.floor(value / 6000) % 60).padStart(2, "0")}:${String(Math.floor(value / 100) % 60).padStart(2, "0")}.${String(value % 100).padStart(2, "0")}`;
}

function matroskaDialogue(cues, ssa) {
  return cues.map((cue) => {
    const fields = [];
    let position = 0;
    for (let index = 0; index < 8; index++) {
      const comma = cue.text.indexOf(",", position);
      if (comma < 0) throw new Error("Invalid ASS/SSA subtitle packet.");
      fields.push(cue.text.slice(position, comma));
      position = comma + 1;
    }
    return `Dialogue: ${ssa ? "Marked=0" : fields[1] || "0"},${assTime(cue.start)},${assTime(cue.end)},${fields.slice(2).join(",")},${cue.text.slice(position)}`;
  }).join("\n");
}

function boxes(data, start = 0, end = data.length) {
  const result = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = unsigned(data.subarray(offset, offset + 4));
    const type = String.fromCharCode(...data.subarray(offset + 4, offset + 8));
    let header = 8;
    if (size === 1) { size = unsigned(data.subarray(offset + 8, offset + 16)); header = 16; }
    if (size === 0) size = end - offset;
    if (size < header || offset + size > end || result.length > 100000) throw new Error("Invalid MP4 subtitle metadata.");
    result.push({ type, start: offset + header, end: offset + size, offset });
    offset += size;
  }
  return result;
}

async function inspectMp4(reader) {
  let position = 0;
  let data;
  while (position + 8 <= reader.file.size) {
    const header = await reader.read(position, Math.min(16, reader.file.size - position));
    let size = unsigned(header.subarray(0, 4));
    const type = String.fromCharCode(...header.subarray(4, 8));
    const length = size === 1 ? 16 : 8;
    if (size === 1) size = unsigned(header.subarray(8, 16));
    if (!size) size = reader.file.size - position;
    if (size < length || position + size > reader.file.size) throw new Error("Invalid MP4 container.");
    if (type === "moov") { data = await reader.read(position + length, size - length); break; }
    position += size;
  }
  if (!data) return [];
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const child = (box, name) => box && boxes(data, box.start, box.end).find((item) => item.type === name);
  const u32 = (offset) => view.getUint32(offset);
  const movieHeader = boxes(data).find((box) => box.type === "mvhd");
  const movieScale = movieHeader ? u32(movieHeader.start + (data[movieHeader.start] ? 20 : 12)) : 0;
  const tracks = [];
  for (const trak of boxes(data).filter((box) => box.type === "trak")) {
    const mdia = child(trak, "mdia");
    const hdlr = child(mdia, "hdlr");
    if (!hdlr) continue;
    const handler = String.fromCharCode(...data.subarray(hdlr.start + 8, hdlr.start + 12));
    if (!["text", "sbtl", "subt", "clcp"].includes(handler)) continue;
    const mdhd = child(mdia, "mdhd");
    const tkhd = child(trak, "tkhd");
    const stbl = child(child(mdia, "minf"), "stbl");
    const stsd = child(stbl, "stsd");
    if (!mdhd || !tkhd || !stsd) continue;
    const entry = boxes(data, stsd.start + 8, stsd.end)[0];
    if (!entry) continue;
    const version = data[mdhd.start];
    const timescale = u32(mdhd.start + (version ? 20 : 12));
    const languageBits = view.getUint16(mdhd.start + (version ? 32 : 20));
    const language = [10, 5, 0].map((shift) => String.fromCharCode(((languageBits >> shift) & 31) + 96)).join("");
    const name = decodeSubtitle(data.subarray(hdlr.start + 24, hdlr.end)).replace(/^\s+|\s+$/g, "");
    const info = { id: `embedded-${u32(tkhd.start + (data[tkhd.start] ? 20 : 12))}`, language, title: name === "SubtitleHandler" ? "" : name, codec: entry.type, default: Boolean(data[tkhd.start + 3] & 1), forced: entry.type === "tx3g" && entry.end - entry.start >= 12 && Boolean(u32(entry.start + 8) & 0xc0000000), source: "embedded" };
    const tables = Object.fromEntries(boxes(data, stbl.start, stbl.end).map((box) => [box.type, box]));
    const edits = child(child(trak, "edts"), "elst");
    const timing = mp4EditOffset(data, edits, timescale, movieScale);
    const supported = ["tx3g", "text", "wvtt"].includes(entry.type);
    let samples;
    tracks.push({
      ...info, label: trackLabel({ ...info, codec: entry.type === "tx3g" ? "Timed text" : entry.type === "wvtt" ? "WebVTT" : entry.type }, tracks.length, "Subtitle"), format: "vtt",
      unsupported: !supported ? `${entry.type} — unsupported` : timing === null ? "Complex subtitle edits are unsupported" : !tables.stsz || !tables.stts || !tables.stsc || !(tables.stco || tables.co64) ? "Fragmented subtitle samples are unsupported" : "",
      async load(start, end, signal) {
        if (!samples) samples = mp4Samples(data, tables, timescale, reader.file.size).map((sample) => ({ ...sample, start: sample.start + timing, end: sample.end + timing }));
        let bytes = 0;
        const cues = [];
        for (const sample of samples) {
          if (sample.start > end || sample.end < start || sample.size < 2) continue;
          bytes += sample.size;
          if (bytes > subtitleLimits.bytes || sample.size > subtitleLimits.line) throw new Error("Embedded subtitles exceed the supported size limits.");
          const payload = await reader.read(sample.offset, sample.size, signal);
          if (entry.type === "wvtt") {
            for (const box of boxes(payload).filter((box) => box.type === "vttc")) {
              const children = boxes(payload, box.start, box.end);
              const text = children.find((box) => box.type === "payl");
              const settings = children.find((box) => box.type === "sttg");
              if (text) cues.push({ start: sample.start, end: sample.end, text: cueText(decodeSubtitle(payload.subarray(text.start, text.end))), settings: settings ? decodeSubtitle(payload.subarray(settings.start, settings.end)) : "" });
            }
          } else {
            const length = unsigned(payload.subarray(0, 2));
            if (length > payload.length - 2) throw new Error("Invalid MP4 timed text sample.");
            if (length) cues.push({ start: sample.start, end: sample.end, text: cueText(decodeSubtitle(payload.subarray(2, length + 2))) });
          }
        }
        return { format: "vtt", cues };
      },
    });
    if (tracks.length >= 64) break;
  }
  return tracks;
}

function mp4EditOffset(data, box, timescale, movieScale) {
  if (!box) return 0;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (box.end - box.start < 8 || !timescale || !movieScale) return null;
  const version = data[box.start];
  const count = view.getUint32(box.start + 4);
  const length = version ? 20 : 12;
  if (count > 16 || box.start + 8 + count * length > box.end) return null;
  let delay = 0;
  let offset = null;
  for (let index = 0; index < count; index++) {
    const start = box.start + 8 + index * length;
    const duration = version ? Number(view.getBigUint64(start)) : view.getUint32(start);
    const mediaTime = version ? Number(view.getBigInt64(start + 8)) : view.getInt32(start + 4);
    if (!Number.isSafeInteger(duration) || !Number.isSafeInteger(mediaTime) || view.getInt16(start + length - 4) !== 1 || view.getInt16(start + length - 2) !== 0) return null;
    if (mediaTime === -1 && offset === null) delay += duration / movieScale;
    else if (mediaTime >= 0 && offset === null) offset = delay - mediaTime / timescale;
    else return null;
  }
  return offset ?? 0;
}

function mp4Samples(data, tables, timescale, fileSize) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const read = (box, offset) => {
    if (!box || offset + 4 > box.end - box.start) throw new Error("Invalid MP4 subtitle sample table.");
    return view.getUint32(box.start + offset);
  };
  const count = read(tables.stsz, 8);
  if (count > subtitleLimits.cues || !timescale) throw new Error("Too many MP4 subtitle samples.");
  const sizes = read(tables.stsz, 4);
  const offsets = tables.stco || tables.co64;
  const chunkCount = read(offsets, 4);
  const mappingCount = read(tables.stsc, 4);
  const timeCount = read(tables.stts, 4);
  if (Math.max(chunkCount, mappingCount, timeCount) > 100000) throw new Error("MP4 subtitle sample tables are too large.");
  const samples = [];
  let sampleIndex = 0;
  let mapping = 0;
  let timeIndex = 0;
  let timeRemaining = 0;
  let duration = 0;
  let timestamp = 0;
  for (let chunk = 1; chunk <= chunkCount && sampleIndex < count; chunk++) {
    while (mapping + 1 < mappingCount && read(tables.stsc, 8 + (mapping + 1) * 12) <= chunk) mapping++;
    const perChunk = read(tables.stsc, 12 + mapping * 12);
    if (!perChunk || perChunk > subtitleLimits.cues) throw new Error("Invalid MP4 subtitle chunk.");
    let offset = tables.stco ? read(offsets, 8 + (chunk - 1) * 4)
      : read(offsets, 8 + (chunk - 1) * 8) * 2 ** 32 + read(offsets, 12 + (chunk - 1) * 8);
    for (let index = 0; index < perChunk && sampleIndex < count; index++, sampleIndex++) {
      if (!timeRemaining) {
        if (timeIndex >= timeCount) throw new Error("Invalid MP4 subtitle timing table.");
        timeRemaining = read(tables.stts, 8 + timeIndex * 8);
        duration = read(tables.stts, 12 + timeIndex++ * 8) / timescale;
        if (!timeRemaining) throw new Error("Invalid MP4 subtitle timing entry.");
      }
      const size = sizes || read(tables.stsz, 12 + sampleIndex * 4);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > fileSize) throw new Error("Invalid MP4 subtitle sample offset.");
      samples.push({ start: timestamp, end: timestamp + duration, offset, size });
      timestamp += duration;
      offset += size;
      timeRemaining--;
    }
  }
  if (samples.length !== count) throw new Error("Incomplete MP4 subtitle sample table.");
  return samples;
}

export async function inspectEmbeddedSubtitles(file, signal) {
  const reader = new FileReader(file, signal);
  const signature = await reader.read(0, Math.min(12, file.size));
  if (unsigned(signature.subarray(0, 4)) === 0x1a45dfa3) return inspectMatroska(reader);
  if (signature.length >= 8 && ["ftyp", "moov", "wide", "free", "mdat"].includes(String.fromCharCode(...signature.subarray(4, 8)))) return inspectMp4(reader);
  return [];
}
