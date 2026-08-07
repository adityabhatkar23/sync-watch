import { useCallback, useEffect, useRef, useState } from "react";
import { autoplayBlockedMessage, driftThresholds, expectedPlaybackTime, newerPlaybackState, playbackCorrection, validPlaybackState } from "../lib/playbackSync";

function isFutureSnapshot(state, now) {
  return now !== null && state?.updatedAt > now + 5000;
}

function initialPause(state) {
  return state?.revision === 0 && state.hostEpoch === 0 && state.type === "pause" && !state.isPlaying &&
    state.currentTime === 0 && !state.commandSequence;
}

// Allow two five-second reconciliation intervals, including before clock sync.
function freshPause(state, clientTime, serverTime) {
  return initialPause(state) && clientTime - state.receivedAt <= 10000 &&
    (serverTime === null || (!isFutureSnapshot(state, serverTime) && serverTime - state.updatedAt <= 10000));
}

export function usePlaybackSync(socketRef, roomId, isHost, { clientNow, serverNow, estimateRef }) {
  const videoRef = useRef(null);
  const syncingRef = useRef({});
  const pendingSyncRef = useRef(null);
  const authoritativeRef = useRef(null);
  const sessionRef = useRef({ accepting: true, roomId: "", generation: null, hostEpoch: 0, awaiting: false });
  const obsoleteGenerationsRef = useRef([]);
  const commandRef = useRef({ sequence: 0, pending: false, sentAt: 0 });
  const correctionRef = useRef({ force: false, lastSeekAt: -Infinity, playBlocked: false, seekBlocked: false });
  const bufferingRef = useRef(false);
  const changingMediaRef = useRef(null);
  const playAttemptRef = useRef(0);
  const timerRef = useRef(null);
  const mediaRef = useRef(null);
  const nominalRateRef = useRef(1);
  const lastRequestRef = useRef(0);
  const syncDiagnostics = useRef({ rtt: null, clockOffset: null, drift: null, mode: "idle", hardSeeks: 0, revision: null });
  const [playbackError, setPlaybackError] = useState("");
  const [resumeKey, setResumeKey] = useState(null);

  const invalidateResume = useCallback(() => {
    sessionRef.current.resumeKey = null;
    setResumeKey(null);
  }, []);

  // A pre-clock snapshot can otherwise block valid revisions with earlier timestamps.
  const discardFutureSnapshot = useCallback((now) => {
    if (!sessionRef.current.reconnecting || !isFutureSnapshot(authoritativeRef.current, now)) return false;
    authoritativeRef.current = null;
    pendingSyncRef.current = null;
    return true;
  }, []);

  const onVideoReady = useCallback((periodic = false) => {
    const video = videoRef.current;
    const state = pendingSyncRef.current;
    if (!video) return;
    const session = sessionRef.current;
    if (session.resumeKey && !freshPause(state, clientNow(), serverNow())) invalidateResume();
    mediaRef.current = video;
    if (periodic === "sourcechange") {
      changingMediaRef.current = video;
      playAttemptRef.current++;
      syncingRef.current = {};
      bufferingRef.current = true;
      syncDiagnostics.current.mode = "waiting";
      return;
    }
    if (periodic === "filechange" || periodic === "sourceready") {
      changingMediaRef.current = null;
      bufferingRef.current = periodic === "filechange";
      correctionRef.current = { ...correctionRef.current, force: true, seekBlocked: false, playBlocked: false };
      setPlaybackError("");
      if (periodic === "filechange") {
        // A superseded load cancels the choice. A settled file can hand off an untouched room.
        if (session.loadingFile) invalidateResume();
        if (session.resumeKey) {
          session.loadingFile = true;
          session.resumeKey = {};
          setResumeKey(null);
        }
        playAttemptRef.current++;
        syncingRef.current = {};
        return;
      }
    }
    if (changingMediaRef.current === video) return;
    if (session.resumeKey && session.loadingFile && (periodic === "canplay" || periodic === "sourceready") &&
      video.readyState >= 3 && video.paused && !video.seeking && !video.error && video.currentTime <= 0.03) {
      session.loadingFile = false;
      setResumeKey(session.resumeKey);
    }
    if (periodic === "stalled" && video.readyState >= 3) return;
    if (["waiting", "stalled", "emptied", "error"].includes(periodic)) {
      bufferingRef.current = true;
      if (video.playbackRate !== nominalRateRef.current) {
        syncingRef.current.rate = nominalRateRef.current;
        video.playbackRate = nominalRateRef.current;
      }
      syncDiagnostics.current.mode = "waiting";
      if (periodic === "emptied" || periodic === "error") {
        playAttemptRef.current++;
        correctionRef.current.force = true;
        correctionRef.current.playBlocked = periodic === "error";
      }
      if (periodic === "error") setPlaybackError("Unable to play this video. Check the media file and try again.");
      return;
    }
    if (["metadata", "canplay", "playing"].includes(periodic)) bufferingRef.current = false;
    if (["metadata", "canplay"].includes(periodic)) correctionRef.current.seekBlocked = false;
    if (video.readyState === 0 || !state || bufferingRef.current) return;
    if (correctionRef.current.seekBlocked) return;
    if (periodic === false || periodic === "metadata" || periodic === "playing") {
      correctionRef.current.playBlocked = false;
      setPlaybackError("");
    } else if (periodic === "canplay" && !correctionRef.current.playBlocked) {
      setPlaybackError("");
    }
    if (commandRef.current.pending) return;

    const serverTime = serverNow();
    if (discardFutureSnapshot(serverTime)) return;
    const needsClock = state.isPlaying && serverTime === null;
    // The join snapshot precedes room confirmation and can already be behind the playing video.
    if (session.reconnecting && (session.confirmedAt === undefined || state.hostEpoch < session.hostEpoch ||
      (needsClock && clientNow() - session.confirmedAt < 1000))) return;

    const targetTime = expectedPlaybackTime(state, serverTime, clientNow(), video.duration);
    const drift = targetTime - video.currentTime;
    Object.assign(syncDiagnostics.current, {
      rtt: estimateRef.current?.rtt ?? null,
      clockOffset: estimateRef.current?.offset ?? null,
      drift,
      revision: state.revision ?? null,
    });
    const nominalRate = state.playbackRate || 1;
    const alignReconnect = session.reconnecting && !needsClock;
    const correction = state.generation ? playbackCorrection({
      drift,
      mode: syncDiagnostics.current.mode,
      isPlaying: state.isPlaying,
      nominalRate,
      ready: video.readyState >= 2,
      buffering: bufferingRef.current,
      seeking: video.seeking,
      force: correctionRef.current.force || (alignReconnect && Math.abs(drift) > driftThresholds.tolerance),
    }) : { mode: "idle", rate: nominalRate, seek: Math.abs(drift) > 0.5 && !video.seeking };
    syncDiagnostics.current.mode = correction.mode;
    if (video.playbackRate !== correction.rate) {
      syncingRef.current.rate = correction.rate;
      video.playbackRate = correction.rate;
    }
    if (correction.seek && (correctionRef.current.force || clientNow() - correctionRef.current.lastSeekAt >= 1000)) {
      syncingRef.current.seek = targetTime;
      try {
        video.currentTime = targetTime;
      } catch {
        delete syncingRef.current.seek;
        correctionRef.current.seekBlocked = true;
        syncDiagnostics.current.mode = "waiting";
        setPlaybackError("Unable to seek this video. Check the media file and try again.");
        return;
      }
      syncDiagnostics.current.hardSeeks++;
      correctionRef.current.force = false;
      correctionRef.current.lastSeekAt = clientNow();
    }
    if (correction.seek || (alignReconnect && correction.mode !== "waiting")) session.reconnecting = false;
    if (Math.abs(drift) <= 0.03) correctionRef.current.force = false;

    const atEnd = Number.isFinite(video.duration) && targetTime >= video.duration;
    if (state.isPlaying === true && video.paused && !atEnd && !correctionRef.current.playBlocked) {
      const attempt = ++playAttemptRef.current;
      syncingRef.current.play = true;
      video.play().catch((err) => {
        if (pendingSyncRef.current !== state || playAttemptRef.current !== attempt) return;
        correctionRef.current.playBlocked = true;
        delete syncingRef.current.play;
        setPlaybackError(err.name === "NotAllowedError"
          ? autoplayBlockedMessage
          : "Unable to play this video. Check the media file and try again.");
      });
    }

    if (state.isPlaying === false) {
      delete syncingRef.current.play;
      if (!video.paused) syncingRef.current.pause = true;
      video.pause();
    }
  }, [clientNow, serverNow, estimateRef, discardFutureSnapshot, invalidateResume]);

  const receiveVideoSync = useCallback((payload) => {
    if (!validPlaybackState(payload) || !sessionRef.current.accepting) return;
    const session = sessionRef.current;
    if (payload.generation) {
      if (session.awaiting || obsoleteGenerationsRef.current.includes(payload.generation) ||
        (session.roomId && session.roomId !== payload.roomId) ||
        (session.generation && session.generation !== payload.generation) ||
        payload.hostEpoch < session.hostEpoch) return;
      const now = serverNow();
      discardFutureSnapshot(now);
      if (isFutureSnapshot(payload, now) || !newerPlaybackState(authoritativeRef.current, payload)) return;
      session.roomId = payload.roomId;
      session.generation = payload.generation;
      session.hostEpoch = payload.hostEpoch;
      const previous = authoritativeRef.current;
      authoritativeRef.current = payload;
      if (!initialPause(payload)) invalidateResume();
      correctionRef.current.force ||= previous ? payload.revision > previous.revision && payload.type === "seek" : !session.reconnecting;
      if (payload.commandSocketId === socketRef.current?.id) {
        if (payload.commandSequence < commandRef.current.sequence &&
          (!payload.reconciliation || clientNow() - commandRef.current.sentAt < 3000)) return;
        commandRef.current.pending = false;
      } else if (commandRef.current.pending) {
        return;
      }
    } else if (session.generation) return;
    else commandRef.current.pending = false;

    const previous = pendingSyncRef.current;
    pendingSyncRef.current = {
      ...payload,
      isPlaying: payload.isPlaying ?? (payload.type === "seek" ? pendingSyncRef.current?.isPlaying : payload.type === "play"),
      receivedAt: clientNow(),
    };
    nominalRateRef.current = payload.playbackRate || 1;
    onVideoReady(Boolean(payload.reconciliation && previous?.revision === payload.revision));
  }, [onVideoReady, socketRef, serverNow, clientNow, discardFutureSnapshot, invalidateResume]);

  const emitVideoEvent = useCallback((type, resume = false) => {
    const socket = socketRef.current;
    const video = videoRef.current;
    if (changingMediaRef.current === video) return;

    if (type === "play") {
      correctionRef.current.playBlocked = Boolean(video?.paused);
      setPlaybackError("");
    }
    if (!video || (type === "rate" && video.readyState === 0)) return;

    const expected = syncingRef.current[type];
    if (expected !== undefined) {
      delete syncingRef.current[type];
      if ((type === "rate" && Math.abs(video.playbackRate - expected) < 0.001) ||
        (type !== "rate" && (type !== "seek" || Math.abs(video.currentTime - expected) <= 0.5))) return;
    }

    if (type === "pause" && (bufferingRef.current || video.readyState < 2 || video.error)) return;

    if (!socket?.connected || !isHost || !roomId) return;
    const session = sessionRef.current;
    if (!session.accepting || session.awaiting || (session.roomId && session.roomId !== roomId)) return;
    if (session.reconnecting && session.confirmedAt === undefined) return;
    invalidateResume();
    session.reconnecting = false;
    if (type === "rate") nominalRateRef.current = video.playbackRate;
    else if (video.playbackRate !== nominalRateRef.current) {
      syncingRef.current.rate = nominalRateRef.current;
      video.playbackRate = nominalRateRef.current;
    }
    const command = commandRef.current;
    command.sequence++;
    command.pending = true;
    command.sentAt = clientNow();
    pendingSyncRef.current = {
      currentTime: video.currentTime,
      isPlaying: !video.paused,
      playbackRate: nominalRateRef.current,
      receivedAt: clientNow(),
    };
    socket.emit("video-event", {
      roomId, type: type === "rate" ? "seek" : type, currentTime: video.currentTime, playbackRate: nominalRateRef.current,
      ...(resume ? { resume: true } : {}),
      ...(session.generation ? { generation: session.generation, hostEpoch: session.hostEpoch, sequence: command.sequence } : {}),
    });
  }, [socketRef, roomId, isHost, clientNow, invalidateResume]);

  function resumeHost(seek) {
    const session = sessionRef.current;
    const video = videoRef.current;
    if (!resumeKey || resumeKey !== session.resumeKey || !socketRef.current?.connected || !isHost || session.roomId !== roomId ||
      !freshPause(pendingSyncRef.current, clientNow(), serverNow()) || commandRef.current.sequence || changingMediaRef.current || bufferingRef.current ||
      !video?.paused || video.seeking || video.error || video.readyState < 2 || video.currentTime > 0.03) return false;
    if (!seek) return true;
    if (!seek()) return false;
    // Publish before the next sync tick, then suppress the native seeked echo.
    emitVideoEvent("seek", true);
    syncingRef.current.seek = video.currentTime;
    return true;
  }

  const resetPlayback = useCallback(() => {
    const video = videoRef.current;
    const nominalRate = nominalRateRef.current;
    if (video && video.playbackRate !== nominalRate) video.playbackRate = nominalRate;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingSyncRef.current = null;
    authoritativeRef.current = null;
    syncingRef.current = {};
    commandRef.current = { sequence: 0, pending: false, sentAt: 0 };
    correctionRef.current = { force: false, lastSeekAt: -Infinity, playBlocked: false, seekBlocked: false };
    bufferingRef.current = false;
    playAttemptRef.current++;
    const generation = sessionRef.current.generation;
    if (generation) obsoleteGenerationsRef.current = [...obsoleteGenerationsRef.current, generation].slice(-8);
    sessionRef.current = { accepting: false, roomId: "", generation: null, hostEpoch: 0, awaiting: false };
    setResumeKey(null);
    Object.assign(syncDiagnostics.current, { drift: null, mode: "idle", revision: null });
    setPlaybackError("");
  }, []);

  const startPlaybackSync = useCallback(() => {
    clearTimeout(timerRef.current);
    function tick() {
      if (!socketRef.current?.connected || !sessionRef.current.accepting) return;
      onVideoReady(true);
      const session = sessionRef.current;
      const now = clientNow();
      if (session.generation && now - lastRequestRef.current >= 5000) {
        lastRequestRef.current = now;
        socketRef.current.emit("sync-request", { roomId: session.roomId, generation: session.generation });
      }
      timerRef.current = setTimeout(tick, 250);
    }
    lastRequestRef.current = clientNow();
    timerRef.current = setTimeout(tick, 250);
  }, [socketRef, onVideoReady, clientNow]);

  useEffect(() => () => {
    clearTimeout(timerRef.current);
    playAttemptRef.current++;
    const video = mediaRef.current;
    if (video && video.playbackRate !== nominalRateRef.current) video.playbackRate = nominalRateRef.current;
  }, []);

  const preparePlayback = useCallback((nextRoomId = "", reconnecting = false) => {
    resetPlayback();
    sessionRef.current = { accepting: true, roomId: nextRoomId, generation: null, hostEpoch: 0, awaiting: true, reconnecting };
  }, [resetPlayback]);

  const receiveHostInfo = useCallback(({ generation, hostEpoch, roomId, isHost }) => {
    const session = sessionRef.current;
    if (!session.accepting || (roomId && session.roomId && roomId !== session.roomId)) return false;
    if (session.generation && generation !== session.generation) return false;
    if (session.awaiting && !session.roomId && obsoleteGenerationsRef.current.includes(generation)) return false;
    if (generation && !session.generation) {
      session.generation = generation;
      if (roomId) session.roomId = roomId;
      obsoleteGenerationsRef.current = obsoleteGenerationsRef.current.filter((value) => value !== generation);
    }
    if (hostEpoch < session.hostEpoch) return false;
    if (session.awaiting) session.initialHost = !session.reconnecting && isHost === true && hostEpoch === 0;
    session.awaiting = false;
    if (!isHost || hostEpoch !== 0) {
      session.initialHost = false;
      invalidateResume();
    }
    if (Number.isSafeInteger(hostEpoch) && hostEpoch > session.hostEpoch) {
      session.hostEpoch = hostEpoch;
      commandRef.current.pending = false;
    }
    return true;
  }, [invalidateResume]);

  const establishPlayback = useCallback(({ roomId, generation, hostEpoch }) => {
    const session = sessionRef.current;
    if (!session.accepting || session.confirmedAt !== undefined || (session.roomId && session.roomId !== roomId) ||
      (generation && session.generation !== generation)) return false;
    if (session.reconnecting && (!generation || hostEpoch !== session.hostEpoch)) return false;
    session.roomId = roomId;
    session.awaiting = false;
    obsoleteGenerationsRef.current = obsoleteGenerationsRef.current.filter((value) => value !== generation);
    if (session.reconnecting) {
      session.confirmedAt = clientNow();
      if (!pendingSyncRef.current?.isPlaying) onVideoReady();
    } else if (session.initialHost && generation && hostEpoch === 0 && !commandRef.current.sequence && freshPause(pendingSyncRef.current, clientNow(), serverNow())) {
      session.resumeKey = {};
      setResumeKey(session.resumeKey);
    }
    session.initialHost = false;
    return true;
  }, [clientNow, serverNow, onVideoReady]);

  return {
    videoRef,
    playbackError,
    resumeHost: resumeKey && isHost ? resumeHost : null,
    syncDiagnostics,
    onVideoReady,
    receiveVideoSync,
    emitVideoEvent,
    resetPlayback,
    preparePlayback,
    receiveHostInfo,
    startPlaybackSync,
    establishPlayback,
  };
}
