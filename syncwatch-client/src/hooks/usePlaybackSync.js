import { useCallback, useEffect, useRef, useState } from "react";
import {
  autoplayBlockedMessage, driftThresholds, expectedPlaybackTime, newerPlaybackState, playbackCorrection,
  validPlaybackState, youtubeDriftThresholds, youtubePlaybackCorrection,
} from "../lib/playbackSync";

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

export function usePlaybackSync(socketRef, roomId, isHost, { clientNow, serverNow, estimateRef, sourceRevisionRef, sourceKindRef }) {
  const videoRef = useRef(null);
  const externalPlayerRef = useRef(null);
  const playerRef = useRef(null);
  if (!playerRef.current) {
    const active = () => externalPlayerRef.current || videoRef.current;
    playerRef.current = {
      get currentTime() { return active()?.currentTime ?? 0; },
      set currentTime(value) { const player = active(); if (player) player.currentTime = value; },
      get duration() { return active()?.duration ?? NaN; },
      get paused() { return active()?.paused ?? true; },
      get seeking() { return active()?.seeking ?? false; },
      get readyState() { return active()?.readyState ?? 0; },
      get error() { return active()?.error ?? null; },
      get errorMessage() { return active()?.errorMessage || ""; },
      get sourceKind() { return active()?.sourceKind || sourceKindRef?.current || ""; },
      get seekLeadSeconds() { return active()?.seekLeadSeconds ?? 0; },
      get playbackRate() { return active()?.playbackRate ?? 1; },
      set playbackRate(value) { const player = active(); if (player) player.playbackRate = value; },
      get volume() { return active()?.volume ?? 1; },
      set volume(value) { const player = active(); if (player) player.volume = value; },
      get muted() { return active()?.muted ?? false; },
      set muted(value) { const player = active(); if (player) player.muted = value; },
      play() { const player = active(); return player ? player.play() : Promise.reject(new Error("No media player")); },
      pause() { active()?.pause?.(); },
      poll() { active()?.poll?.(); },
    };
  }
  const syncingRef = useRef({});
  const pendingSyncRef = useRef(null);
  const authoritativeRef = useRef(null);
  const sessionRef = useRef({ accepting: true, roomId: "", generation: null, hostEpoch: 0, sourceRevision: 0, awaiting: false });
  const obsoleteGenerationsRef = useRef([]);
  const commandRef = useRef({ sequence: 0, pending: false, sentAt: 0 });
  const correctionRef = useRef({ force: false, lastSeekAt: -Infinity, playBlocked: false, seekBlocked: false });
  const bufferingRef = useRef(false);
  const switchingRef = useRef(false);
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

  const onVideoReady = useCallback((periodic = false, message = "") => {
    const player = playerRef.current;
    const state = pendingSyncRef.current;
    if (!player) return;
    const session = sessionRef.current;
    if (session.resumeKey && !freshPause(state, clientNow(), serverNow())) invalidateResume();
    mediaRef.current = player;
    if (periodic === "sourcechange") {
      switchingRef.current = true;
      playAttemptRef.current++;
      syncingRef.current = {};
      bufferingRef.current = true;
      syncDiagnostics.current.mode = "waiting";
      return;
    }
    if (periodic === "filechange" || periodic === "sourceready") {
      switchingRef.current = false;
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
    if (switchingRef.current) return;
    if (session.resumeKey && session.loadingFile && (periodic === "canplay" || periodic === "sourceready") &&
      player.readyState >= 3 && player.paused && !player.seeking && !player.error && player.currentTime <= 0.03) {
      session.loadingFile = false;
      setResumeKey(session.resumeKey);
    }
    if (periodic === "stalled" && player.readyState >= 3) return;
    if (["waiting", "stalled", "emptied", "error"].includes(periodic)) {
      bufferingRef.current = true;
      if (player.playbackRate !== nominalRateRef.current) {
        syncingRef.current.rate = nominalRateRef.current;
        player.playbackRate = nominalRateRef.current;
      }
      syncDiagnostics.current.mode = "waiting";
      if (periodic === "emptied" || periodic === "error") {
        playAttemptRef.current++;
        correctionRef.current.force = true;
        correctionRef.current.playBlocked = periodic === "error";
      }
      if (periodic === "error") {
        setPlaybackError(message || player.errorMessage || "Unable to play this video. Check the media file and try again.");
      }
      return;
    }
    if (["metadata", "canplay", "playing"].includes(periodic)) bufferingRef.current = false;
    if (["metadata", "canplay"].includes(periodic)) correctionRef.current.seekBlocked = false;
    if (player.readyState === 0 || !state || bufferingRef.current) return;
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

    const targetTime = expectedPlaybackTime(state, serverTime, clientNow(), player.duration);
    const drift = targetTime - player.currentTime;
    Object.assign(syncDiagnostics.current, {
      rtt: estimateRef.current?.rtt ?? null,
      clockOffset: estimateRef.current?.offset ?? null,
      drift,
      revision: state.revision ?? null,
    });
    const nominalRate = state.playbackRate || 1;
    const alignReconnect = session.reconnecting && !needsClock;
    const isYouTube = sourceKindRef?.current === "youtube";
    const thresholds = isYouTube ? youtubeDriftThresholds : driftThresholds;
    const correction = state.generation ? (isYouTube ? youtubePlaybackCorrection({
      drift,
      mode: syncDiagnostics.current.mode,
      isPlaying: state.isPlaying,
      nominalRate,
      ready: player.readyState >= 2,
      buffering: bufferingRef.current,
      seeking: player.seeking,
      force: correctionRef.current.force || (alignReconnect && Math.abs(drift) > thresholds.tolerance),
      seekCooldown: clientNow() - correctionRef.current.lastSeekAt < 1500,
    }, thresholds) : playbackCorrection({
      drift,
      mode: syncDiagnostics.current.mode,
      isPlaying: state.isPlaying,
      nominalRate,
      ready: player.readyState >= 2,
      buffering: bufferingRef.current,
      seeking: player.seeking,
      force: correctionRef.current.force || (alignReconnect && Math.abs(drift) > thresholds.tolerance),
    }, thresholds)) : { mode: "idle", rate: nominalRate, seek: Math.abs(drift) > 0.5 && !player.seeking };
    syncDiagnostics.current.mode = correction.mode;
    if (player.playbackRate !== correction.rate) {
      syncingRef.current.rate = correction.rate;
      player.playbackRate = correction.rate;
    }
    if (correction.seek && (correctionRef.current.force || clientNow() - correctionRef.current.lastSeekAt >= 1000)) {
      // YouTube seeks can take seconds to rebuild buffered media; seek ahead by the observed recovery time.
      const lead = player.sourceKind === "youtube" && drift > 0 && !correctionRef.current.force
        ? Math.max(0, Number(player.seekLeadSeconds) || 0) : 0;
      const maxTime = Number.isFinite(player.duration) ? player.duration : Infinity;
      const seekTime = Math.max(0, Math.min(maxTime, targetTime + lead));
      syncingRef.current.seek = seekTime;
      try {
        player.currentTime = seekTime;
      } catch {
        delete syncingRef.current.seek;
        correctionRef.current.seekBlocked = true;
        syncDiagnostics.current.mode = "waiting";
        setPlaybackError(player.errorMessage || "Unable to seek this video. Check the media file and try again.");
        return;
      }
      syncDiagnostics.current.hardSeeks++;
      correctionRef.current.force = false;
      correctionRef.current.lastSeekAt = clientNow();
    }
    if (correction.seek || (alignReconnect && correction.mode !== "waiting")) session.reconnecting = false;
    if (Math.abs(drift) <= 0.03) correctionRef.current.force = false;

    const atEnd = Number.isFinite(player.duration) && targetTime >= player.duration;
    if (state.isPlaying === true && player.paused && !atEnd && !correctionRef.current.playBlocked) {
      const attempt = ++playAttemptRef.current;
      syncingRef.current.play = true;
      const handlePlayError = (err) => {
        if (pendingSyncRef.current !== state || playAttemptRef.current !== attempt) return;
        correctionRef.current.playBlocked = true;
        delete syncingRef.current.play;
        setPlaybackError(err?.name === "NotAllowedError"
          ? autoplayBlockedMessage
          : player.errorMessage || "Unable to play this video. Check the media file and try again.");
      };
      let result;
      try {
        result = player.play();
      } catch (err) {
        handlePlayError(err);
        return;
      }
      Promise.resolve(result).catch(handlePlayError);
    }

    if (state.isPlaying === false) {
      delete syncingRef.current.play;
      if (!player.paused) {
        syncingRef.current.pause = true;
        player.pause();
      }
    }
  }, [clientNow, serverNow, estimateRef, discardFutureSnapshot, invalidateResume, sourceKindRef]);

  const receiveVideoSync = useCallback((payload) => {
    if (!validPlaybackState(payload) || !sessionRef.current.accepting) return;
    const session = sessionRef.current;
    if (Number.isSafeInteger(payload.sourceRevision) && payload.sourceRevision < (session.sourceRevision || 0)) return;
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
      if (Number.isSafeInteger(payload.sourceRevision)) session.sourceRevision = payload.sourceRevision;
      const previous = authoritativeRef.current;
      const sourceAdvanced = Number.isSafeInteger(payload.sourceRevision) && previous?.sourceRevision !== undefined &&
        payload.sourceRevision > previous.sourceRevision;
      if (sourceAdvanced) {
        commandRef.current.pending = false;
        setPlaybackError("");
      }
      authoritativeRef.current = payload;
      if (!initialPause(payload)) invalidateResume();
      correctionRef.current.force ||= previous ? payload.revision > previous.revision && payload.type === "seek" : !session.reconnecting;
      if (payload.commandSocketId === socketRef.current?.id && !sourceAdvanced) {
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
    const player = playerRef.current;
    if (switchingRef.current) return;

    if (type === "play") {
      correctionRef.current.playBlocked = Boolean(player?.paused);
      setPlaybackError("");
    }
    if (!player || (type === "rate" && player.readyState === 0)) return;

    const expected = syncingRef.current[type];
    if (expected !== undefined) {
      delete syncingRef.current[type];
      if ((type === "rate" && Math.abs(player.playbackRate - expected) < 0.001) ||
        (type !== "rate" && (type !== "seek" || Math.abs(player.currentTime - expected) <= 0.5))) return;
    }

    if (type === "pause" && (bufferingRef.current || player.readyState < 2 || player.error)) return;

    if (!socket?.connected || !isHost || !roomId) return;
    const session = sessionRef.current;
    if (!session.accepting || session.awaiting || (session.roomId && session.roomId !== roomId)) return;
    if (session.reconnecting && session.confirmedAt === undefined) return;
    invalidateResume();
    session.reconnecting = false;
    if (type === "rate") nominalRateRef.current = player.playbackRate;
    else if (player.playbackRate !== nominalRateRef.current) {
      syncingRef.current.rate = nominalRateRef.current;
      player.playbackRate = nominalRateRef.current;
    }
    const command = commandRef.current;
    command.sequence++;
    command.pending = true;
    command.sentAt = clientNow();
    pendingSyncRef.current = {
      currentTime: player.currentTime,
      isPlaying: !player.paused,
      playbackRate: nominalRateRef.current,
      sourceRevision: session.sourceRevision,
      receivedAt: clientNow(),
    };
    socket.emit("video-event", {
      roomId, type: type === "rate" ? "seek" : type, currentTime: player.currentTime, playbackRate: nominalRateRef.current,
      ...(resume ? { resume: true } : {}),
      ...(session.generation ? {
        generation: session.generation, hostEpoch: session.hostEpoch, sequence: command.sequence,
        sourceRevision: session.sourceRevision ?? sourceRevisionRef?.current ?? 0,
      } : {}),
    });
  }, [socketRef, roomId, isHost, clientNow, invalidateResume, sourceRevisionRef]);

  function resumeHost(seek) {
    const session = sessionRef.current;
    const player = playerRef.current;
    if (!resumeKey || resumeKey !== session.resumeKey || !socketRef.current?.connected || !isHost || session.roomId !== roomId ||
      !freshPause(pendingSyncRef.current, clientNow(), serverNow()) || commandRef.current.sequence || switchingRef.current || bufferingRef.current ||
      !player?.paused || player.seeking || player.error || player.readyState < 2 || player.currentTime > 0.03) return false;
    if (!seek) return true;
    if (!seek()) return false;
    // Publish before the next sync tick, then suppress the native seeked echo.
    emitVideoEvent("seek", true);
    syncingRef.current.seek = player.currentTime;
    return true;
  }

  const resetPlayback = useCallback(() => {
    const player = playerRef.current;
    const nominalRate = nominalRateRef.current;
    if (player && player.playbackRate !== nominalRate) player.playbackRate = nominalRate;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingSyncRef.current = null;
    authoritativeRef.current = null;
    syncingRef.current = {};
    commandRef.current = { sequence: 0, pending: false, sentAt: 0 };
    correctionRef.current = { force: false, lastSeekAt: -Infinity, playBlocked: false, seekBlocked: false };
    bufferingRef.current = false;
    switchingRef.current = false;
    playAttemptRef.current++;
    const generation = sessionRef.current.generation;
    if (generation) obsoleteGenerationsRef.current = [...obsoleteGenerationsRef.current, generation].slice(-8);
    sessionRef.current = { accepting: false, roomId: "", generation: null, hostEpoch: 0, sourceRevision: 0, awaiting: false };
    setResumeKey(null);
    Object.assign(syncDiagnostics.current, { drift: null, mode: "idle", revision: null });
    setPlaybackError("");
  }, []);

  const startPlaybackSync = useCallback(() => {
    clearTimeout(timerRef.current);
    function tick() {
      if (!socketRef.current?.connected || !sessionRef.current.accepting) return;
      playerRef.current?.poll?.();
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
    const player = mediaRef.current;
    if (player && player.playbackRate !== nominalRateRef.current) player.playbackRate = nominalRateRef.current;
  }, []);

  const preparePlayback = useCallback((nextRoomId = "", reconnecting = false) => {
    resetPlayback();
    sessionRef.current = { accepting: true, roomId: nextRoomId, generation: null, hostEpoch: 0, sourceRevision: 0, awaiting: true, reconnecting };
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

  const noteSourceRevision = useCallback((revision) => {
    if (!Number.isSafeInteger(revision) || revision < 0) return;
    const session = sessionRef.current;
    const pending = authoritativeRef.current || pendingSyncRef.current;
    const known = Math.max(session.sourceRevision || 0, pending?.sourceRevision ?? 0);
    session.sourceRevision = revision;
    if (sourceRevisionRef) sourceRevisionRef.current = revision;
    if (known < revision) {
      pendingSyncRef.current = null;
      authoritativeRef.current = null;
      commandRef.current.pending = false;
      syncingRef.current = {};
      bufferingRef.current = true;
      switchingRef.current = true;
      playAttemptRef.current++;
      correctionRef.current.force = true;
      syncDiagnostics.current.mode = "waiting";
      setPlaybackError("");
    }
  }, [sourceRevisionRef]);

  const setExternalPlayer = useCallback((player) => {
    externalPlayerRef.current = player || null;
  }, []);

  return {
    videoRef,
    playerRef,
    setExternalPlayer,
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
    noteSourceRevision,
  };
}
