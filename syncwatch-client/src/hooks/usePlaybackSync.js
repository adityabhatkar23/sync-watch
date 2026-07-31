import { useCallback, useRef, useState } from "react";
import { expectedPlaybackTime, newerPlaybackState, validPlaybackState } from "../lib/playbackSync";

export function usePlaybackSync(socketRef, roomId, isHost, { clientNow, serverNow, estimateRef }) {
  const videoRef = useRef(null);
  const syncingRef = useRef({});
  const pendingSyncRef = useRef(null);
  const authoritativeRef = useRef(null);
  const sessionRef = useRef({ accepting: true, roomId: "", generation: null, hostEpoch: 0 });
  const commandRef = useRef({ sequence: 0, pending: false });
  const syncDiagnostics = useRef({ rtt: null, clockOffset: null, drift: null, mode: "idle", hardSeeks: 0, revision: null });
  const [playbackError, setPlaybackError] = useState("");

  const onVideoReady = useCallback(() => {
    const video = videoRef.current;
    const state = pendingSyncRef.current;
    if (!video || video.readyState === 0 || !state) return;
    setPlaybackError("");

    const targetTime = expectedPlaybackTime(state, serverNow(), clientNow(), video.duration);
    const drift = targetTime - video.currentTime;
    Object.assign(syncDiagnostics.current, {
      rtt: estimateRef.current?.rtt ?? null,
      clockOffset: estimateRef.current?.offset ?? null,
      drift,
      revision: state.revision ?? null,
    });
    if (Math.abs(drift) > (state.type === "seek" && state.generation ? 0.03 : 0.5) && !video.seeking) {
      syncingRef.current.seek = targetTime;
      video.currentTime = targetTime;
      syncDiagnostics.current.hardSeeks++;
    }
    const nominalRate = state.playbackRate || 1;
    if (video.playbackRate !== nominalRate) {
      syncingRef.current.rate = nominalRate;
      video.playbackRate = nominalRate;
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
  }, [socketRef, clientNow, serverNow, estimateRef]);

  const receiveVideoSync = useCallback((payload) => {
    if (!validPlaybackState(payload) || !sessionRef.current.accepting) return;
    const session = sessionRef.current;
    if (payload.generation) {
      if ((session.roomId && session.roomId !== payload.roomId) ||
        (session.generation && session.generation !== payload.generation) ||
        payload.hostEpoch < session.hostEpoch || !newerPlaybackState(authoritativeRef.current, payload)) return;
      const now = serverNow();
      if (now !== null && payload.updatedAt > now + 5000) return;
      session.roomId = payload.roomId;
      session.generation = payload.generation;
      session.hostEpoch = payload.hostEpoch;
      authoritativeRef.current = payload;
      if (payload.commandSocketId === socketRef.current?.id) {
        if (payload.commandSequence < commandRef.current.sequence) return;
        commandRef.current.pending = false;
      } else if (commandRef.current.pending) {
        return;
      }
    } else if (session.generation) return;

    pendingSyncRef.current = {
      ...payload,
      isPlaying: payload.isPlaying ?? (payload.type === "seek" ? pendingSyncRef.current?.isPlaying : payload.type === "play"),
      receivedAt: clientNow(),
    };
    onVideoReady();
  }, [onVideoReady, socketRef, serverNow, clientNow]);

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
    const session = sessionRef.current;
    if (!session.accepting) return;
    const command = commandRef.current;
    command.sequence++;
    command.pending = true;
    pendingSyncRef.current = {
      currentTime: video.currentTime,
      isPlaying: !video.paused,
      playbackRate: video.playbackRate,
      receivedAt: clientNow(),
    };
    socket.emit("video-event", {
      roomId, type, currentTime: video.currentTime, playbackRate: video.playbackRate,
      ...(session.generation ? { generation: session.generation, hostEpoch: session.hostEpoch, sequence: command.sequence } : {}),
    });
  }, [socketRef, roomId, isHost, clientNow]);

  const resetPlayback = useCallback(() => {
    const video = videoRef.current;
    const nominalRate = pendingSyncRef.current?.playbackRate || 1;
    if (video && video.playbackRate !== nominalRate) video.playbackRate = nominalRate;
    pendingSyncRef.current = null;
    authoritativeRef.current = null;
    syncingRef.current = {};
    commandRef.current = { sequence: 0, pending: false };
    sessionRef.current = { accepting: false, roomId: "", generation: null, hostEpoch: 0 };
    Object.assign(syncDiagnostics.current, { drift: null, mode: "idle", revision: null });
    setPlaybackError("");
  }, []);

  const preparePlayback = useCallback((nextRoomId = "") => {
    resetPlayback();
    sessionRef.current = { accepting: true, roomId: nextRoomId, generation: null, hostEpoch: 0 };
  }, [resetPlayback]);

  const receiveHostInfo = useCallback(({ generation, hostEpoch }) => {
    const session = sessionRef.current;
    if (session.generation && generation !== session.generation) return;
    if (Number.isSafeInteger(hostEpoch) && hostEpoch > session.hostEpoch) {
      session.hostEpoch = hostEpoch;
      commandRef.current.pending = false;
    }
  }, []);

  return {
    videoRef,
    playbackError,
    syncDiagnostics,
    onVideoReady,
    receiveVideoSync,
    emitVideoEvent,
    resetPlayback,
    preparePlayback,
    receiveHostInfo,
  };
}
