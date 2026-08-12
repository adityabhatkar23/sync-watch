import { useEffect, useRef, useState } from "react";
import { youtubeErrorMessage } from "../lib/mediaSources";
import { youtubeSeekPending, youtubeSeekSettled } from "../lib/playbackSync";

let youtubeApiPromise = null;

export function loadYouTubeApi() {
  if (typeof window === "undefined") return Promise.reject(new Error("YouTube is unavailable."));
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeApiPromise) return youtubeApiPromise;
  youtubeApiPromise = new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        youtubeApiPromise = null;
        reject(error);
      } else if (window.YT?.Player) {
        resolve(window.YT);
      } else {
        youtubeApiPromise = null;
        reject(new Error("The YouTube IFrame API did not initialize."));
      }
    };
    const timer = setTimeout(() => finish(new Error("The YouTube player timed out while loading.")), 15000);
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previous === "function") {
        try { previous(); } catch { /* Existing callback failure is not ours. */ }
      }
      finish();
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => {
      script.remove();
      finish(new Error("Unable to load the YouTube IFrame Player API."));
    };
    document.head.appendChild(script);
  });
  return youtubeApiPromise;
}

const supportedRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function nearestRate(value) {
  return supportedRates.reduce((best, rate) =>
    Math.abs(rate - value) < Math.abs(best - value) ? rate : best, 1);
}

const initial = { loading: "", error: "", status: "loading", duration: null };

export function useYouTubeMedia({ source, active, containerRef, setExternalPlayer, onReady, emitEvent, isHost }) {
  const [state, setState] = useState(initial);
  const onReadyRef = useRef(onReady);
  const emitEventRef = useRef(emitEvent);
  const isHostRef = useRef(isHost);
  useEffect(() => { onReadyRef.current = onReady; }, [onReady]);
  useEffect(() => { emitEventRef.current = emitEvent; }, [emitEvent]);
  useEffect(() => { isHostRef.current = isHost; }, [isHost]);

  const videoId = source?.videoId;
  const revision = source?.revision;

  useEffect(() => {
    if (!active || !videoId) {
      setExternalPlayer(null);
      setState(initial);
      return undefined;
    }
    const wrapper = containerRef.current;
    if (!wrapper) return undefined;
    const patch = (update) => setState((previous) => ({ ...previous, ...update }));

    setState({ ...initial, loading: "Loading YouTube player…", status: "loading" });
    onReadyRef.current("sourcechange");

    let disposed = false;
    let ytPlayer = null;
    let ytState = -1;
    let ready = false;
    let buffering = false;
    let bufferedFromPlaying = false;
    let announcedReady = false;
    let error = null;
    let destroyed = false;
    let pendingSeekUntil = 0;
    let pendingSeekAt = 0;
    let pendingSeekTarget = 0;
    let pendingSeekRetryUntil = 0;
    let bufferStartedAt = 0;
    let lastBufferDurationMs = 0;
    let lastBufferEndedAt = 0;
    let lastSeekRecoveryMs = 0;
    let lastSeekCompletedAt = 0;
    let lastPollTime = performance.now();
    let lastPollPosition = 0;
    const pendingPlays = [];

    function clearPendingSeek() {
      pendingSeekAt = 0;
      pendingSeekTarget = 0;
      pendingSeekUntil = 0;
    }

    function seekPending(now = performance.now()) {
      if (!pendingSeekAt) return false;
      if (!youtubeSeekPending(pendingSeekAt, pendingSeekUntil, now)) {
        clearPendingSeek();
        pendingSeekRetryUntil = now + 1500;
        return false;
      }
      return true;
    }

    function settlePendingSeek(position, now = performance.now()) {
      if (!youtubeSeekSettled(pendingSeekAt, pendingSeekTarget, position, now, ytState)) return false;
      lastSeekRecoveryMs = now - pendingSeekAt;
      lastSeekCompletedAt = now;
      clearPendingSeek();
      return true;
    }

    function currentTime() {
      try {
        const value = ytPlayer?.getCurrentTime?.();
        return Number.isFinite(value) && value >= 0 ? value : 0;
      } catch { return 0; }
    }

    function duration() {
      try {
        const value = ytPlayer?.getDuration?.();
        return Number.isFinite(value) && value > 0 ? value : NaN;
      } catch { return NaN; }
    }

    function settlePlays(ok, reason) {
      while (pendingPlays.length) {
        const pending = pendingPlays.shift();
        clearTimeout(pending.timer);
        if (ok) pending.resolve();
        else pending.reject(reason);
      }
    }

    const adapter = {
      get currentTime() { return currentTime(); },
      set currentTime(value) {
        if (!ready || error || !ytPlayer || !Number.isFinite(value)) return;
        const now = performance.now();
        const target = Math.max(0, value);
        pendingSeekAt = now;
        pendingSeekTarget = target;
        pendingSeekUntil = now + 4000;
        pendingSeekRetryUntil = 0;
        try { ytPlayer.seekTo(target, true); } catch { /* Player is disposing. */ }
      },
      get duration() { return duration(); },
      get paused() { return !(ytState === 1 || ytState === 3); },
      get seeking() {
        const now = performance.now();
        return seekPending(now) || pendingSeekRetryUntil > now;
      },
      get readyState() {
        if (error || !ready) return 0;
        return buffering ? 2 : 4;
      },
      get error() { return error ? { code: error.code } : null; },
      get errorMessage() { return error?.message || ""; },
      get seekLeadSeconds() {
        const now = performance.now();
        const recentBuffer = lastBufferEndedAt && now - lastBufferEndedAt <= 5000 ? lastBufferDurationMs : 0;
        const recentSeek = lastSeekCompletedAt && now - lastSeekCompletedAt <= 8000
          ? lastSeekRecoveryMs * Math.max(0, 1 - (now - lastSeekCompletedAt) / 8000) : 0;
        return Math.min(6, Math.max(0, recentBuffer, recentSeek) / 1000);
      },
      get playbackRate() {
        try {
          const rate = ytPlayer?.getPlaybackRate?.();
          return Number.isFinite(rate) && rate > 0 ? rate : 1;
        } catch { return 1; }
      },
      set playbackRate(value) {
        if (!ready || error || !ytPlayer || !Number.isFinite(value)) return;
        const rate = nearestRate(value);
        try {
          if (Math.abs((ytPlayer.getPlaybackRate?.() || 1) - rate) > 0.001) ytPlayer.setPlaybackRate(rate);
        } catch { /* Player is disposing. */ }
      },
      get volume() {
        try {
          const value = ytPlayer?.getVolume?.();
          return Number.isFinite(value) ? Math.max(0, Math.min(1, value / 100)) : 1;
        } catch { return 1; }
      },
      set volume(value) {
        if (!ready || error || !ytPlayer || !Number.isFinite(value)) return;
        try { ytPlayer.setVolume(Math.round(Math.max(0, Math.min(1, value)) * 100)); } catch { /* Disposing. */ }
      },
      get muted() {
        try { return Boolean(ytPlayer?.isMuted?.()); } catch { return false; }
      },
      set muted(value) {
        if (!ready || error || !ytPlayer) return;
        try { if (value) ytPlayer.mute(); else ytPlayer.unMute(); } catch { /* Disposing. */ }
      },
      play() {
        if (destroyed || error) return Promise.reject(new Error(error?.message || "YouTube player is unavailable."));
        if (!ready || !ytPlayer) return Promise.reject(new Error("YouTube player is not ready."));
        if (ytState === 1 || ytState === 3) return Promise.resolve();
        return new Promise((resolve, reject) => {
          const pending = { resolve, reject, timer: null };
          pending.timer = setTimeout(() => {
            const index = pendingPlays.indexOf(pending);
            if (index >= 0) pendingPlays.splice(index, 1);
            reject(new DOMException("Playback was blocked by the YouTube player.", "NotAllowedError"));
          }, 1800);
          pendingPlays.push(pending);
          try { ytPlayer.playVideo(); } catch (err) {
            clearTimeout(pending.timer);
            pendingPlays.splice(pendingPlays.indexOf(pending), 1);
            reject(err);
          }
        });
      },
      pause() {
        if (!ready || !ytPlayer) return;
        try { ytPlayer.pauseVideo(); } catch { /* Disposing. */ }
      },
      poll() {
        if (destroyed || !ready || error || !ytPlayer) return;
        const now = performance.now();
        const position = currentTime();
        settlePendingSeek(position, now);
        const retrying = pendingSeekRetryUntil > 0;
        if (seekPending(now) || pendingSeekRetryUntil > now) {
          lastPollTime = now;
          lastPollPosition = position;
          return;
        }
        if (retrying) {
          pendingSeekRetryUntil = 0;
          lastPollTime = now;
          lastPollPosition = position;
          return;
        }
        if (isHostRef.current) {
          const elapsed = Math.max(0, (now - lastPollTime) / 1000);
          const expected = ytState === 1 ? lastPollPosition + elapsed * adapter.playbackRate : lastPollPosition;
          if ((ytState === 1 || ytState === 2 || ytState === 3) && Math.abs(position - expected) > 1.1) {
            emitEventRef.current?.("seek");
          }
        }
        lastPollTime = now;
        lastPollPosition = position;
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        settlePlays(false, new DOMException("YouTube player disposed.", "AbortError"));
        if (ytPlayer?.destroy) {
          try { ytPlayer.destroy(); } catch { /* Already detached. */ }
        }
        ytPlayer = null;
        wrapper.replaceChildren();
      },
    };

    setExternalPlayer(adapter);

    function failApi(message, code = 0) {
      if (disposed) return;
      error = { code, message };
      buffering = false;
      settlePlays(false, new Error(message));
      patch({ loading: "", error: message, status: "error" });
      onReadyRef.current("error", message);
    }

    function handleError(code) {
      failApi(youtubeErrorMessage(code), code);
    }

    function handleState(newState) {
      if (disposed) return;
      const previous = ytState;
      ytState = newState;
      const now = performance.now();
      settlePendingSeek(currentTime(), now);
      if (newState === 3) {
        buffering = true;
        bufferedFromPlaying = previous === 1;
        if (!bufferStartedAt) bufferStartedAt = now;
        patch({ status: "buffering" });
        onReadyRef.current("waiting");
        return;
      }
      if (bufferStartedAt) {
        const duration = now - bufferStartedAt;
        bufferStartedAt = 0;
        if (!pendingSeekAt) {
          lastBufferDurationMs = duration;
          lastBufferEndedAt = now;
        }
      }
      if (newState === 1) {
        buffering = false;
        const rebuffered = previous === 3 && bufferedFromPlaying;
        bufferedFromPlaying = false;
        settlePlays(true);
        patch({ loading: "", status: "ready", duration: Number.isFinite(duration()) ? duration() : null });
        if (previous !== 1 && !rebuffered) emitEventRef.current?.("play");
        onReadyRef.current("playing");
      } else if (newState === 2) {
        buffering = false;
        bufferedFromPlaying = false;
        patch({ loading: "", status: "ready", duration: Number.isFinite(duration()) ? duration() : null });
        if (previous === 1 || previous === 3) emitEventRef.current?.("pause");
        onReadyRef.current("canplay");
      } else if (newState === 0) {
        buffering = false;
        bufferedFromPlaying = false;
        patch({ status: "ready" });
        if (previous === 1 || previous === 3) emitEventRef.current?.("pause");
        onReadyRef.current("canplay");
      } else if (newState === 5) {
        buffering = false;
        bufferedFromPlaying = false;
        patch({ loading: "", status: "ready", duration: Number.isFinite(duration()) ? duration() : null });
        onReadyRef.current("metadata");
      }
      if (!announcedReady && ready && [1, 2, 5].includes(newState)) {
        announcedReady = true;
        onReadyRef.current("sourceready");
      }
    }

    function handleReady() {
      if (disposed) return;
      ready = true;
      const length = duration();
      patch({ loading: "", status: "ready", duration: Number.isFinite(length) ? length : null });
      onReadyRef.current("metadata");
      if (!announcedReady) {
        announcedReady = true;
        onReadyRef.current("sourceready");
      }
    }

    loadYouTubeApi().then((YT) => {
      if (disposed) return;
      const host = document.createElement("div");
      host.className = "youtube-player-host";
      wrapper.replaceChildren(host);
      try {
        ytPlayer = new YT.Player(host, {
        videoId,
        // Use the official default youtube.com widget host; youtube-nocookie breaks the IFrame API postMessage handshake.
        playerVars: {
          controls: 1, rel: 0, playsinline: 1, fs: 1, disablekb: 0, iv_load_policy: 3,
        },
        events: {
          onReady: handleReady,
          onStateChange: (event) => handleState(event?.data),
          onError: (event) => handleError(event?.data),
          onPlaybackRateChange: () => {
            if (!disposed && isHostRef.current) emitEventRef.current?.("rate");
          },
        },
        });
      } catch (err) {
        failApi(err?.message || "Unable to create the YouTube player.");
        return;
      }
      lastPollTime = performance.now();
      lastPollPosition = 0;
    }).catch((err) => {
      failApi(err?.message || "Unable to load the YouTube IFrame Player API.");
    });

    return () => {
      disposed = true;
      adapter.destroy();
      setExternalPlayer(null);
      setState(initial);
    };
  }, [active, videoId, revision, containerRef, setExternalPlayer]);

  return {
    ...state,
    active: Boolean(active && videoId),
  };
}
