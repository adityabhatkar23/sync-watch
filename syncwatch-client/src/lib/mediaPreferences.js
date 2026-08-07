import { sampleMedia } from "./mediaSample";

const storageKey = "syncwatch.media.v1";
const maxAge = 90 * 86400000;
const validId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
const validTrack = (key) => typeof key === "string" && /^(embedded-)?\d{1,16}:[a-f0-9]{1,8}$/.test(key);
const validDuration = (duration) => Number.isFinite(duration) && duration > 0 && duration <= 604800;

export async function localSample(file, controller) {
  const { signal } = controller;
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    return await Promise.race([
      sampleMedia(file, signal),
      new Promise((resolve) => signal.addEventListener("abort", () => resolve(null), { once: true })),
    ]);
  } catch { return null; }
  finally { clearTimeout(timeout); }
}

export function trackKey(track) {
  if (!track || track.unsupported || track.source === "external") return;
  // Keep titles and other file-supplied text out of storage.
  const metadata = JSON.stringify([track.language, track.codec, track.channels, track.forced, track.title?.slice(0, 256)]);
  let hash = 2166136261;
  for (let i = 0; i < metadata.length; i++) hash = Math.imul(hash ^ metadata.charCodeAt(i), 16777619);
  return `${track.id}:${(hash >>> 0).toString(16)}`;
}

export function preferredTrack(tracks, key) {
  if (!validTrack(key)) return;
  const matches = tracks.filter((track) => trackKey(track)?.endsWith(key.slice(key.indexOf(":"))));
  return matches.length === 1 ? matches[0] : matches.find((track) => trackKey(track) === key);
}

function validated(record, now) {
  const { id, updatedAt, watchedAt, position, duration, settings, audio, subtitle } = record || {};
  if (!validId(id) || !Number.isSafeInteger(updatedAt) || updatedAt > now || now - updatedAt > maxAge) return;
  const result = { id, updatedAt };
  if (Number.isSafeInteger(watchedAt) && watchedAt <= updatedAt && now - watchedAt <= maxAge &&
    validDuration(duration) && Number.isFinite(position) && position >= 0 && position <= duration) {
    Object.assign(result, { position, duration, watchedAt });
  }
  if (validTrack(audio)) result.audio = audio;
  if (subtitle === "off" || validTrack(subtitle)) result.subtitle = subtitle;
  if (settings) {
    const { delay, size, color, opacity } = settings;
    if (Number.isFinite(delay) && Math.abs(delay) <= 600 && Number.isInteger(size) && size >= 50 && size <= 200 &&
      Number.isInteger(opacity) && opacity >= 0 && opacity <= 100 && typeof color === "string" && /^#[a-f0-9]{6}$/i.test(color)) {
      result.settings = { delay, size, color, opacity };
    }
  }
  return result;
}

function records(now) {
  const raw = localStorage.getItem(storageKey);
  if (!raw || raw.length > 65536) return [];
  let list;
  try { list = JSON.parse(raw); } catch { return []; }
  return Array.isArray(list) ? list.slice(0, 50).map((entry) => validated(entry, now)).filter(Boolean) : [];
}

export function readPreferences(id) {
  try {
    return records(Date.now()).find((entry) => entry.id === id) || { id };
  } catch { return { id }; }
}

export function savePreferences(id, changes) {
  if (!validId(id)) return;
  try {
    const now = Date.now();
    const list = records(now);
    const previous = list.find((entry) => entry.id === id);
    if (changes.watchedAt < previous?.watchedAt) return;
    // Accept a watch position, duration and timestamp together, or retain the last valid set.
    const entry = { ...previous, ...validated({ ...changes, id, updatedAt: now }, now) };
    localStorage.setItem(storageKey, JSON.stringify([entry, ...list.filter((item) => item.id !== id)].slice(0, 50)));
  } catch { /* Storage can be disabled or full. */ }
}

export function currentProgress(saved) {
  const current = readPreferences(saved.id);
  return current.watchedAt === saved.watchedAt && current.position === saved.position && current.duration === saved.duration;
}

export function clearProgress(saved) {
  if (currentProgress(saved)) {
    savePreferences(saved.id, { position: 0, duration: saved.duration, watchedAt: Date.now() });
  }
}

export function resumePosition(saved, duration) {
  if (!validDuration(duration) || !validDuration(saved?.duration) || Math.abs(saved.duration - duration) > 2) return 0;
  const position = saved.position;
  return Number.isFinite(position) && position >= 5 && duration - position > Math.min(60, duration * 0.05) ? position : 0;
}

export function watchProgress(video, id, current) {
  let pending;
  let lastTime = video.currentTime;
  let lastWrite = Date.now();
  function flush() {
    if (!pending) return;
    savePreferences(id, pending);
    pending = null;
    lastWrite = Date.now();
  }
  function update({ type }) {
    const { currentTime: position, duration } = video;
    if (!current() || video.seeking || video.error || video.readyState < 2 || !validDuration(duration) ||
      !Number.isFinite(position) || position < 5 || position > duration) return;
    if (position !== lastTime && (!video.paused || type !== "timeupdate")) {
      lastTime = position;
      const watchedAt = Date.now();
      pending = { duration, watchedAt, position: resumePosition({ duration, position }, duration) };
    }
    if (type !== "timeupdate" || Date.now() - lastWrite >= 10000) flush();
  }
  function visibility() {
    if (document.visibilityState === "hidden") flush();
  }
  const events = ["timeupdate", "pause", "seeked", "ended"];
  for (const event of events) video.addEventListener(event, update);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", visibility);
  return () => {
    if (!video.paused) update({ type: "stop" });
    for (const event of events) video.removeEventListener(event, update);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", visibility);
    flush();
  };
}
