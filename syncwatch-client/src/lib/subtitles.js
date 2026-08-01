export const subtitleDefaults = { delay: 0, size: 100, color: "#ffffff", opacity: 60 };
export const subtitleLimits = { bytes: 8 * 1024 * 1024, cues: 50000, line: 65536, files: 16 };

export function decodeSubtitle(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.byteLength > subtitleLimits.bytes) throw new Error("Subtitle files must be smaller than 8 MB.");
  const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le"
    : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding).decode(data).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\0/g, "");
}

export function subtitleTime(value) {
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(value.trim());
  if (!match || +match[2] >= 60 || +match[3] >= 60) return NaN;
  return +(match[1] || 0) * 3600 + +match[2] * 60 + +match[3] + +(match[4] || "0").padEnd(3, "0") / 1000;
}

export function cueText(text) {
  return text.replace(/<\/?([^>\n]*)>/g, (tag, content) => {
    return /^(?:\/?(?:b|i|u|ruby|rt)|\/?c(?:\.[\w-]+)*|v(?: [^<>]*)?|\/v|lang [\w-]+|\/lang)$/.test(content) ? tag : "";
  });
}

export function parseSubtitles(text, extension) {
  if (text.length > subtitleLimits.bytes || text.split("\n").some((line) => line.length > subtitleLimits.line)) {
    throw new Error("This subtitle file exceeds the supported size limits.");
  }
  if (["ass", "ssa"].includes(extension)) {
    if (!/^\[Script Info\]/im.test(text) || !/^\[Events\]/im.test(text) || !/^Dialogue:/im.test(text)) {
      throw new Error("No valid ASS/SSA subtitle events were found.");
    }
    const events = text.match(/^Dialogue:/gim) || [];
    if (events.length > subtitleLimits.cues) throw new Error("This subtitle file contains too many cues.");
    const content = text.replace(/^\[(?:Fonts|Graphics)\][\s\S]*?(?=^\[|$(?![\s\S]))/gim, "");
    return { format: "ass", content };
  }
  if (!["srt", "vtt"].includes(extension)) throw new Error("Choose an SRT, WebVTT, ASS or SSA subtitle file.");
  const cues = [];
  for (const block of text.trim().split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    if (/^(?:WEBVTT|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/.test(lines[0])) continue;
    const index = lines.findIndex((line) => line.includes("-->"));
    if (index < 0 || index > 1) continue;
    const timing = /^\s*(\S+)\s*-->\s*(\S+)(?:\s+(.*))?$/.exec(lines[index]);
    if (!timing) continue;
    const start = subtitleTime(timing[1]);
    const end = subtitleTime(timing[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const text = cueText(lines.slice(index + 1).join("\n"));
    if (text) cues.push({ start, end, text, settings: extension === "vtt" ? timing[3] || "" : "" });
    if (cues.length > subtitleLimits.cues) throw new Error("This subtitle file contains too many cues.");
  }
  if (!cues.length) throw new Error("No valid subtitle cues were found in this file.");
  return { format: "vtt", cues };
}

export function createSubtitleCue(cue, delay = 0) {
  const start = Math.max(0, cue.start + delay);
  const end = cue.end + delay;
  if (end <= start) return null;
  const result = new VTTCue(start, end, cue.text);
  for (const setting of (cue.settings || "").split(/\s+/)) {
    const [name, value] = setting.split(":");
    if (name === "align" && ["start", "center", "end", "left", "right"].includes(value)) result.align = value;
    if (name === "vertical" && ["rl", "lr"].includes(value)) result.vertical = value;
    if (["size", "position", "line"].includes(name) && /^\d+(?:\.\d+)?%$/.test(value) && parseFloat(value) <= 100) {
      result[name] = parseFloat(value);
      if (name === "line") result.snapToLines = false;
    } else if (name === "line" && /^-?\d+$/.test(value)) result.line = Number(value);
  }
  return result;
}
