import { useCallback, useRef, useState } from "react";

export function usePlaybackSync(socketRef, roomId, isHost) {
  const videoRef = useRef(null);
  const syncingRef = useRef({});
  const pendingSyncRef = useRef(null);
  const [playbackError, setPlaybackError] = useState("");

  const onVideoReady = useCallback(() => {
    const video = videoRef.current;
    const state = pendingSyncRef.current;
    if (!video || video.readyState === 0 || !state) return;
    setPlaybackError("");

    const currentTime = state.currentTime +
      (state.isPlaying ? (Date.now() - state.receivedAt) / 1000 : 0);
    const targetTime = Number.isFinite(video.duration)
      ? Math.min(currentTime, video.duration)
      : currentTime;

    if (Math.abs(video.currentTime - targetTime) > 0.5) {
      syncingRef.current.seek = targetTime;
      video.currentTime = targetTime;
    }

    if (state.isPlaying === true && video.paused) {
      syncingRef.current.play = true;
      video.play().catch((err) => {
        if (pendingSyncRef.current !== state) return;
        delete syncingRef.current.play;
        setPlaybackError(err.name === "NotAllowedError"
          ? "Playback was blocked by your browser. Press play to continue."
          : "Unable to play this video. Check the media file and try again.");
      });
    }

    if (state.isPlaying === false) {
      delete syncingRef.current.play;
      if (!video.paused) syncingRef.current.pause = true;
      video.pause();
    }
  }, []);

  const receiveVideoSync = useCallback(({ type, currentTime }) => {
    pendingSyncRef.current = {
      currentTime,
      isPlaying: type === "seek" ? pendingSyncRef.current?.isPlaying : type === "play",
      receivedAt: Date.now(),
    };
    onVideoReady();
  }, [onVideoReady]);

  const emitVideoEvent = useCallback((type) => {
    const socket = socketRef.current;
    const video = videoRef.current;

    if (type === "play") setPlaybackError("");
    if (!video) return;

    const expected = syncingRef.current[type];
    if (expected !== undefined) {
      delete syncingRef.current[type];
      if (type !== "seek" || Math.abs(video.currentTime - expected) <= 0.5) return;
    }

    if (!socket?.connected || !isHost || !roomId) return;

    pendingSyncRef.current = {
      currentTime: video.currentTime,
      isPlaying: !video.paused,
      receivedAt: Date.now(),
    };
    socket.emit("video-event", { roomId, type, currentTime: video.currentTime });
  }, [socketRef, roomId, isHost]);

  const resetPlayback = useCallback(() => {
    pendingSyncRef.current = null;
    syncingRef.current = {};
    setPlaybackError("");
  }, []);

  return {
    videoRef,
    playbackError,
    onVideoReady,
    receiveVideoSync,
    emitVideoEvent,
    resetPlayback,
  };
}
