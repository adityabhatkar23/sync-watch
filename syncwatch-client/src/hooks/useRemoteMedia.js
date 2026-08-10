import { useCallback, useEffect, useRef, useState } from "react";

const empty = {
  loading: "", error: "", duration: null, levels: [], selectedLevel: -1, audioTracks: [], selectedAudio: "",
  subtitleTracks: [], selectedSubtitle: -1, mode: "",
};

function levelLabel(level, index) {
  const quality = level.height ? `${level.height}p` : `${Math.round((level.bitrate || 0) / 1000)} kbps`;
  const bitrate = level.height && level.bitrate ? ` · ${Math.round(level.bitrate / 1000)} kbps` : "";
  return `${quality || `Level ${index + 1}`}${bitrate}`;
}

function hlsUnavailableMessage(details) {
  if (details === "manifestLoadError" || details === "manifestLoadTimeOut") {
    return "Unable to load the HLS playlist. The stream may be expired, inaccessible, or not a valid M3U8 playlist.";
  }
  if (details === "manifestParsingError") return "The HLS playlist is malformed or has no playable levels.";
  if (details === "keyLoadError") return "This HLS stream requires DRM or protected keys, which are not supported here.";
  return "Unable to play this HLS stream. The stream may be unavailable or unsupported by this browser.";
}

export function useRemoteMedia(videoRef, source, active, onReady) {
  const [state, setState] = useState(empty);
  const onReadyRef = useRef(onReady);
  const hlsRef = useRef(null);
  const sessionRef = useRef(0);
  const activeRef = useRef(false);
  useEffect(() => { onReadyRef.current = onReady; }, [onReady]);

  const kind = source?.kind;
  const url = source?.url;
  const revision = source?.revision;

  useEffect(() => {
    const token = ++sessionRef.current;
    activeRef.current = Boolean(active);
    const patch = (update) => {
      if (sessionRef.current !== token) return;
      setState((previous) => ({ ...previous, ...update }));
    };
    if (!active || !url || !["url", "hls"].includes(kind)) {
      setState(empty);
      return undefined;
    }
    const video = videoRef.current;
    if (!video) return undefined;

    setState({ ...empty, loading: kind === "hls" ? "Loading HLS stream…" : "Loading video URL…", mode: kind });
    onReadyRef.current("sourcechange");

    let disposed = false;
    let failed = false;
    let announcedReady = false;
    let hls = null;
    let retryTimer = null;
    let loadTimer = null;
    const cleanups = [];

    const listen = (target, name, handler, options) => {
      target.addEventListener(name, handler, options);
      cleanups.push(() => target.removeEventListener(name, handler, options));
    };

    function fail(message) {
      if (disposed || failed) return;
      failed = true;
      clearTimeout(retryTimer);
      clearTimeout(loadTimer);
      if (hls) {
        const current = hls;
        hls = null;
        hlsRef.current = null;
        try { current.destroy(); } catch { /* Already torn down. */ }
      }
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch { /* Media element may already be detached. */ }
      patch({ loading: "", error: message });
      onReadyRef.current("error", message);
    }

    function announceReady() {
      if (disposed || failed || announcedReady) return;
      if (video.readyState < 2) return;
      announcedReady = true;
      clearTimeout(loadTimer);
      patch({ loading: "", duration: Number.isFinite(video.duration) ? video.duration : null });
      onReadyRef.current("sourceready");
    }

    function readNativeAudio() {
      const list = video.audioTracks;
      if (!list?.length) return;
      const tracks = Array.from(list).map((track, index) => ({
        id: `native-${index}`, label: track.label || track.language || `Audio ${index + 1}`,
        language: track.language || "", unsupported: "",
      }));
      const enabledIndex = Array.from(list).findIndex((track) => track.enabled);
      patch({ audioTracks: tracks, selectedAudio: tracks[Math.max(0, enabledIndex)]?.id || "" });
    }

    function updateHlsState() {
      if (!hls || disposed) return;
      const levels = (hls.levels || []).map((level, index) => ({
        id: String(index), index, bitrate: level.bitrate || 0, width: level.width || 0, height: level.height || 0,
        label: levelLabel(level, index),
      }));
      const selectedLevel = hls.autoLevelEnabled || hls.currentLevel < 0 ? -1 : hls.currentLevel;
      const audioTracks = (hls.audioTracks || []).map((track, index) => ({
        id: `hls-${track.id ?? index}`, hlsId: track.id ?? index,
        label: track.name || track.lang || `Audio ${index + 1}`, language: track.lang || "", unsupported: "",
      }));
      const activeAudio = (hls.audioTracks || []).find((track) => track.id === hls.audioTrack);
      const selectedAudio = activeAudio ? `hls-${activeAudio.id}` : "";
      const subtitleTracks = (hls.subtitleTracks || []).map((track, index) => ({
        id: `hls-sub-${track.id ?? index}`, hlsId: track.id ?? index,
        label: track.name || track.lang || `Subtitles ${index + 1}`, language: track.lang || "", unsupported: "",
      }));
      const activeSubtitle = (hls.subtitleTracks || []).find((track) => track.id === hls.subtitleTrack);
      const selectedSubtitle = activeSubtitle ? `hls-sub-${activeSubtitle.id}` : "";
      patch({ levels, selectedLevel, audioTracks, selectedAudio, subtitleTracks, selectedSubtitle });
    }

    listen(video, "loadedmetadata", () => {
      if (Number.isFinite(video.duration)) patch({ duration: video.duration });
      readNativeAudio();
    });
    listen(video, "durationchange", () => {
      if (Number.isFinite(video.duration)) patch({ duration: video.duration });
    });
    listen(video, "canplay", announceReady);
    listen(video, "playing", announceReady);
    listen(video, "error", () => {
      if (disposed || failed) return;
      const code = video.error?.code;
      fail(code === 4
        ? "The browser cannot play this media. The URL may point to an unsupported format, require authentication, or block cross-origin playback."
        : "Unable to load this media URL. Check that the link is accessible and points to a supported video format.");
    });

    loadTimer = setTimeout(() => {
      if (disposed || failed || announcedReady) return;
      fail(kind === "hls"
        ? "The HLS stream took too long to load. The playlist may be expired, inaccessible, or malformed."
        : "The video URL took too long to load. Check that the link is accessible and points to a supported video format.");
    }, 15000);
    video.pause();
    video.removeAttribute("src");
    video.load();

    if (kind === "url") {
      video.preload = "auto";
      video.src = url;
      video.load();
    } else {
      const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") ||
        video.canPlayType("application/x-mpegURL");
      const attachNative = () => {
        if (disposed) return;
        video.preload = "auto";
        video.src = url;
        video.load();
      };
      // HLS.js exposes quality, alternate audio and subtitle tracks when MSE is available;
      // native HLS remains the fallback for browsers without MSE or when the chunk cannot load.
      import("hls.js").then(({ default: Hls }) => {
        if (disposed) return;
        if (!Hls.isSupported()) {
          if (nativeHls) attachNative();
          else fail("HLS playback is not supported in this browser.");
          return;
        }
        hls = new Hls({
          maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30, capLevelToPlayerSize: true,
        });
        hlsRef.current = hls;
        let liveRejected = false;
        let networkRetries = 0;
        let mediaRetries = 0;
        hls.on(Hls.Events.MANIFEST_PARSED, updateHlsState);
        hls.on(Hls.Events.LEVEL_SWITCHED, updateHlsState);
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, updateHlsState);
        hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, updateHlsState);
        hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, updateHlsState);
        hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, updateHlsState);
        hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
          if (!data?.details?.live || liveRejected || disposed) return;
          liveRejected = true;
          fail("Live HLS playlists are not supported yet. Choose a video-on-demand HLS playlist with a shared timeline.");
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (disposed || failed) return;
          if (data?.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR) {
            fail("The HLS playlist is malformed or has no playable levels.");
            return;
          }
          if (!data?.fatal) return;
          if (data.type === Hls.ErrorTypes.KEY_SYSTEM_ERROR) {
            fail("This HLS stream is DRM-protected, which SyncWatch does not support.");
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            const status = data.response?.code;
            if ([401, 403, 404, 410].includes(status)) {
              fail(`The HLS stream is expired or inaccessible (HTTP ${status}).`);
              return;
            }
            if (networkRetries < 2) {
              networkRetries++;
              retryTimer = setTimeout(() => {
                if (!disposed && hls) hls.startLoad();
              }, 350 * networkRetries);
              return;
            }
            fail("Unable to load the HLS stream. Check your connection or try a different stream.");
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
            mediaRetries++;
            hls.recoverMediaError();
            return;
          }
          fail(hlsUnavailableMessage(data.details));
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      }).catch(() => {
        if (disposed) return;
        if (nativeHls) attachNative();
        else fail("The HLS player could not be loaded. Check your connection and try again.");
      });
    }

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      clearTimeout(loadTimer);
      for (const cleanup of cleanups) cleanup();
      if (hls) {
        try { hls.destroy(); } catch { /* Already destroyed on failure. */ }
      }
      if (hlsRef.current === hls) hlsRef.current = null;
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch { /* Media element may already be detached. */ }
    };
  }, [active, kind, url, revision, videoRef]);

  const selectLevel = useCallback((index) => {
    const hls = hlsRef.current;
    if (!hls) return;
    hls.currentLevel = Number(index);
  }, []);

  const selectAudio = useCallback((id) => {
    if (!String(id).startsWith("hls-")) {
      const video = videoRef.current;
      const list = video?.audioTracks;
      if (!list) return;
      const index = Number(String(id).replace("native-", ""));
      Array.from(list).forEach((track, trackIndex) => { track.enabled = trackIndex === index; });
      return;
    }
    const hls = hlsRef.current;
    if (!hls) return;
    const match = (hls.audioTracks || []).find((track) => `hls-${track.id}` === id);
    if (match) hls.audioTrack = match.id;
  }, [videoRef]);

  const selectHlsSubtitle = useCallback((id) => {
    const hls = hlsRef.current;
    if (!hls) return;
    if (!id) {
      hls.subtitleTrack = -1;
      return;
    }
    const match = (hls.subtitleTracks || []).find((track) => `hls-sub-${track.id}` === id);
    if (match) {
      hls.subtitleTrack = match.id;
      hls.subtitleDisplay = true;
    }
  }, []);

  const recoverMedia = useCallback(() => {
    const hls = hlsRef.current;
    if (hls) hls.startLoad();
  }, []);

  return {
    ...state,
    active: Boolean(active && ["url", "hls"].includes(kind)),
    kind,
    selectLevel,
    selectAudio,
    selectHlsSubtitle,
    recoverMedia,
  };
}
