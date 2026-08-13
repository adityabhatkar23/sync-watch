const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const youtubeHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const youtubeIdPattern = /^[A-Za-z0-9_-]{11}$/;

export const sourceKinds = ["local", "youtube", "url", "hls", "peer"];
export const sourceKindLabels = { peer: "Peer", local: "Local file", youtube: "YouTube", url: "Video URL", hls: "HLS stream" };

export const sourceCapabilities = {
  peer: { customControls: true, seek: true, rate: true, audioTracks: true, externalSubtitles: true, embeddedSubtitles: true, thumbnailPreviews: false },
  local: {
    customControls: true, seek: true, rate: true, share: false, audioTracks: true, externalSubtitles: true,
    embeddedSubtitles: true, thumbnailPreviews: true, quality: false, playlistSubtitles: false,
  },
  url: {
    customControls: true, seek: true, rate: true, share: true, audioTracks: "native", externalSubtitles: true,
    embeddedSubtitles: false, thumbnailPreviews: false, quality: false, playlistSubtitles: false,
  },
  hls: {
    customControls: true, seek: true, rate: true, share: true, audioTracks: "hls", externalSubtitles: true,
    embeddedSubtitles: false, thumbnailPreviews: false, quality: true, playlistSubtitles: true,
  },
  youtube: {
    customControls: false, seek: true, rate: true, share: true, audioTracks: false, externalSubtitles: false,
    embeddedSubtitles: false, thumbnailPreviews: false, quality: false, playlistSubtitles: false,
  },
};

export function validateMediaUrl(value, kind = "url") {
  const input = typeof value === "string" ? value.trim() : "";
  if (!input) return { ok: false, error: "Enter a media URL." };
  if (input.length > 2048) return { ok: false, error: "That URL is too long." };
  let url;
  try { url = new URL(input); } catch { return { ok: false, error: "Enter a complete HTTP(S) URL." }; }
  if (!["http:", "https:"].includes(url.protocol)) return { ok: false, error: "Only HTTP(S) URLs are supported." };
  if (url.username || url.password) return { ok: false, error: "URLs with embedded credentials are not allowed." };
  if (url.protocol === "http:" && !localHosts.has(url.hostname)) {
    return { ok: false, error: "Use HTTPS for remote media URLs." };
  }
  if (kind === "hls" && !url.pathname.toLowerCase().endsWith(".m3u8")) {
    return { ok: false, error: "Enter an HLS playlist URL ending in .m3u8." };
  }
  url.hash = "";
  return { ok: true, url: url.href };
}

export function parseYouTubeUrl(value) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!input) return { ok: false, error: "Enter a YouTube link." };
  let url;
  try { url = new URL(input); } catch { return { ok: false, error: "Enter a complete YouTube link." }; }
  if (!["http:", "https:"].includes(url.protocol)) return { ok: false, error: "Only HTTP(S) YouTube links are supported." };
  if (url.username || url.password) return { ok: false, error: "Links with embedded credentials are not allowed." };
  const host = url.hostname.toLowerCase();
  if (!youtubeHosts.has(host)) return { ok: false, error: "Use a youtube.com or youtu.be link." };
  let videoId = "";
  if (host === "youtu.be" || host === "www.youtu.be") {
    videoId = url.pathname.split("/").filter(Boolean)[0] || "";
  } else if (url.pathname === "/watch") {
    videoId = url.searchParams.get("v") || "";
  } else if (/^\/(?:embed|shorts|live|v)\//.test(url.pathname)) {
    videoId = url.pathname.split("/").filter(Boolean)[1] || "";
  }
  if (!youtubeIdPattern.test(videoId)) return { ok: false, error: "That link does not contain a valid YouTube video ID." };
  return { ok: true, videoId, url: `https://www.youtube.com/watch?v=${videoId}` };
}

export function validateMediaSource(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const keys = Object.keys(source);
  if (source.kind === "peer") {
    const { name, size, session } = source;
    return keys.length === 4 && typeof name === "string" && /^[^/\\\p{Cc}]{1,180}$/u.test(name) &&
      Number.isSafeInteger(size) && size > 0 && typeof session === "string" && /^[a-f0-9-]{36}$/.test(session)
      ? { kind: "peer", name, size, session } : null;
  }
  if (source.kind === "local") return keys.length === 1 ? { kind: "local" } : null;
  if (source.kind === "youtube") {
    return keys.length === 2 && keys.includes("videoId") && typeof source.videoId === "string" &&
      youtubeIdPattern.test(source.videoId) ? { kind: "youtube", videoId: source.videoId } : null;
  }
  if (source.kind === "url" || source.kind === "hls") {
    if (keys.length !== 2 || !keys.includes("url")) return null;
    const result = validateMediaUrl(source.url, source.kind);
    return result.ok ? { kind: source.kind, url: result.url } : null;
  }
  return null;
}

export function sourceKey(source) {
  if (!source) return "local";
  const revision = Number.isSafeInteger(source.revision) ? `@${source.revision}` : "";
  if (source.kind === "peer") return "peer" + revision;
  if (source.kind === "youtube") return `youtube:${source.videoId}${revision}`;
  if (source.kind === "url" || source.kind === "hls") return `${source.kind}:${source.url}${revision}`;
  return `local${revision}`;
}

export function sourceLabel(source, fallback = "") {
  if (source?.kind === "peer") return source.name;
  if (!source || source.kind === "local") return fallback || "Local file";
  if (source.kind === "youtube") return `YouTube · ${source.videoId}`;
  try {
    const url = new URL(source.url);
    const name = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || url.hostname);
    return `${source.kind === "hls" ? "HLS" : "Video URL"} · ${name}`;
  } catch {
    return source.kind === "hls" ? "HLS stream" : "Video URL";
  }
}

export function youtubeErrorMessage(code) {
  if (code === 2) return "That YouTube video ID is invalid.";
  if (code === 5) return "This YouTube video cannot play in the embedded HTML5 player.";
  if (code === 100) return "This YouTube video is unavailable, private, or has been removed.";
  if (code === 101 || code === 150) return "The video owner has disabled embedding for this YouTube video.";
  return "This YouTube video could not be played.";
}

export function sourceRequestError(error) {
  if (error === "not-host") return "Only the host can change the shared media source.";
  if (error === "stale-source" || error === "stale-epoch") return "The room media changed. Try selecting the source again.";
  if (error === "rate-limited") return "Too many source changes. Wait a moment and try again.";
  if (error === "wrong-room") return "You are no longer in that room.";
  if (error === "invalid-source") return "That media source is not valid.";
  if (error === "timeout") return "The server did not respond. Restart the SyncWatch server with the current version and try again.";
  return "Unable to share that media source.";
}
