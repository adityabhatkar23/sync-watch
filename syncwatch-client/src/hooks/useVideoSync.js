import { useCallback, useEffect, useRef, useState } from "react";
import { useSocketConnection } from "./useSocketConnection";
import { usePlaybackSync } from "./usePlaybackSync";
import { useSocketClock } from "./useSocketClock";
import { createRoomChat } from "../lib/roomChat";
import { createRoomVoice } from "../lib/roomVoice";
import { sourceRequestError, validateMediaSource } from "../lib/mediaSources";

export function savedRoom() {
  const room = new URLSearchParams(window.location.search).get("room");
  if (room) return room;
  try { return localStorage.getItem("roomId") || ""; } catch { return ""; }
}

function rememberRoom(roomId) {
  try {
    if (roomId) localStorage.setItem("roomId", roomId);
    else localStorage.removeItem("roomId");
  } catch { /* Storage may be disabled. */ }
}

export const useVideoSync = () => {
  const { socketRef, connectSocket, disconnectSocket } = useSocketConnection();
  const { startClockSync, stopClockSync, clientNow, serverNow, estimateRef } = useSocketClock(socketRef);
  const activeRoomRef = useRef("");
  const roomScopeRef = useRef(null);
  const sourceRevisionRef = useRef(0);
  const sourceKindRef = useRef("local");
  const [roomChat] = useState(createRoomChat);
  const [roomVoice] = useState(createRoomVoice);

  const [roomId, setRoomId] = useState(savedRoom);

  const [joined, setJoined] = useState(false);
  const [isHost, setIsHost] = useState(false);
  const [mediaRoom, setMediaRoom] = useState(null);
  const [mediaSource, setMediaSourceState] = useState({ kind: "local", revision: 0 });
  const mediaRevision = useRef(0);
  const {
    videoRef,
    playerRef,
    setExternalPlayer,
    playbackError,
    resumeHost,
    onVideoReady,
    receiveVideoSync,
    emitVideoEvent,
    resetPlayback,
    preparePlayback,
    receiveHostInfo,
    syncDiagnostics,
    startPlaybackSync,
    establishPlayback,
    noteSourceRevision,
  } = usePlaybackSync(socketRef, roomId, isHost, {
    clientNow, serverNow, estimateRef, sourceRevisionRef, sourceKindRef,
  });

  const resetMediaSource = useCallback(() => {
    roomScopeRef.current = null;
    sourceRevisionRef.current = 0;
    sourceKindRef.current = "local";
    setMediaSourceState({ kind: "local", revision: 0 });
  }, []);

  const onMediaSource = useCallback((data) => {
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    const scope = roomScopeRef.current;
    if (!scope || data.roomId !== scope.roomId || data.generation !== scope.generation) return;
    if (!Number.isSafeInteger(data.revision) || data.revision < 0 ||
      !Number.isSafeInteger(data.hostEpoch) || data.hostEpoch < 0) return;
    if (data.hostEpoch < scope.hostEpoch || data.revision <= scope.sourceRevision) return;
    const source = data.source;
    const validated = validateMediaSource(source) ||
      (source?.kind === "peer" && !source.session && typeof source.name === "string" && Number.isSafeInteger(source.size)
        ? { kind: "peer", name: source.name, size: source.size } : null) ||
      (["url", "hls"].includes(source?.kind) && source.unavailable === true ? { kind: source.kind, unavailable: true } : null);
    if (!validated) return;
    scope.hostEpoch = data.hostEpoch;
    scope.sourceRevision = data.revision;
    sourceRevisionRef.current = data.revision;
    sourceKindRef.current = validated.kind;
    noteSourceRevision(data.revision);
    setMediaSourceState({ ...validated, revision: data.revision });
  }, [noteSourceRevision]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!socket) return undefined;

    function onConnect() {
      if (activeRoomRef.current) {
        preparePlayback(activeRoomRef.current, true);
        socket.emit("join-room", { roomId: activeRoomRef.current });
      }
    }

    function onDisconnect() {
      roomVoice.suspend();
      roomChat.disconnect();
      stopClockSync();
      resetPlayback();
      resetMediaSource();
      setMediaRoom(null);
      setIsHost(false);
    }

    function onHostInfo(info) {
      if (!receiveHostInfo(info)) return;
      const scope = roomScopeRef.current;
      if (scope && scope.generation === info.generation && Number.isSafeInteger(info.hostEpoch) && info.hostEpoch > scope.hostEpoch) {
        scope.hostEpoch = info.hostEpoch;
      }
      setIsHost(info.isHost);
      setMediaRoom((current) => current && current.session.generation === info.generation && info.hostEpoch > current.session.hostEpoch
        ? { session: { ...current.session, hostEpoch: info.hostEpoch } } : current);
    }

    function onReadiness(data) {
      if (!Array.isArray(data?.participants) || !Number.isSafeInteger(data.sequence) ||
        !Number.isSafeInteger(data.ready) || data.ready < 0 || data.ready > data.participants.length) return;
      setMediaRoom((current) => {
        const session = current?.session;
        if (!session || data.roomId !== session.roomId || data.generation !== session.generation ||
          data.hostEpoch !== session.hostEpoch || data.sequence <= (current.readiness?.sequence || 0)) return current;
        return { session, readiness: data };
      });
    }

    function onRoomEstablished(info) {
      if (!establishPlayback(info)) return;
      const { roomId, generation, hostEpoch } = info;
      if (generation && Number.isSafeInteger(hostEpoch)) {
        roomChat.connect(socket, info);
        roomVoice.connect(socket, info);
        roomScopeRef.current = {
          roomId, generation, hostEpoch, sourceRevision: -1,
        };
        setMediaRoom({ session: { socket, roomId, generation, hostEpoch, nextRevision: () => ++mediaRevision.current } });
      }
      startClockSync();
      startPlaybackSync();
      activeRoomRef.current = roomId;
      setRoomId(roomId);
      setJoined(true);

      rememberRoom(roomId);

      window.history.replaceState(
        null,
        "",
        `?room=${roomId}`
      );
    }

    function onRoomError({ message }) {
      activeRoomRef.current = "";
      onDisconnect();
      roomVoice.disconnect();
      roomChat.clear();
      setJoined(false);
      setRoomId("");
      rememberRoom();
      window.history.replaceState(null, "", window.location.pathname);
      alert(message);
    }

    function onRemoved(info) {
      const current = roomChat.getSnapshot();
      if (info?.roomId === activeRoomRef.current && info.generation === current.generation) onRoomError(info);
    }

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("host-info", onHostInfo);
    socket.on("room-readiness", onReadiness);
    socket.on("sync-video", receiveVideoSync);
    socket.on("media-source", onMediaSource);
    socket.on("room-joined", onRoomEstablished);
    socket.on("room-created", onRoomEstablished);
    const onSaveError = ({ message }) => alert(message);
    socket.on("room-error", onRoomError);
    socket.on("saved-room-error", onSaveError);
    socket.on("room-removed", onRemoved);

    return () => {
      roomVoice.disconnect();
      roomChat.clear();
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("host-info", onHostInfo);
      socket.off("room-readiness", onReadiness);
      socket.off("sync-video", receiveVideoSync);
      socket.off("media-source", onMediaSource);
      socket.off("room-joined", onRoomEstablished);
      socket.off("room-created", onRoomEstablished);
      socket.off("room-error", onRoomError);
      socket.off("saved-room-error", onSaveError);
      socket.off("room-removed", onRemoved);
    };
  }, [receiveVideoSync, receiveHostInfo, resetPlayback, resetMediaSource, onMediaSource, preparePlayback, startPlaybackSync, establishPlayback, socketRef, startClockSync, stopClockSync, roomChat, roomVoice]);

  const createRoom = (settings) => {
    roomVoice.disconnect();
    setMediaRoom(null);
    stopClockSync();
    resetMediaSource();
    preparePlayback();
    socketRef.current?.emit("create-room", settings);
  };

  const requestSavedRooms = useCallback((event, payload) => {
    const socket = socketRef.current;
    const args = payload ? [payload] : [];
    return socket?.timeout(4000).emitWithAck(event, ...args) ?? Promise.reject(new Error("Disconnected"));
  }, [socketRef]);

  const joinRoom = useCallback((id) => {
    const socket = socketRef.current;

    if (!id?.trim()) {
      alert("Room name is required");
      return;
    }

    roomVoice.disconnect();
    setMediaRoom(null);
    stopClockSync();
    resetMediaSource();
    preparePlayback(id.trim());
    socket.emit("join-room", {
      roomId: id.trim(),
    });
  }, [socketRef, preparePlayback, resetMediaSource, stopClockSync, roomVoice]);

  const leaveRoom = () => {
    roomVoice.disconnect();
    const socket = socketRef.current;

    socket.emit("leave-room", { roomId, generation: roomScopeRef.current?.generation });
    roomChat.clear();

    rememberRoom();
    setMediaRoom(null);
    stopClockSync();
    resetPlayback();
    resetMediaSource();
    activeRoomRef.current = "";

    setJoined(false);
    setIsHost(false);
    setRoomId("");

    window.history.replaceState(
      null,
      "",
      window.location.pathname
    );
  };

  const changeMediaSource = useCallback((source) => {
    const socket = socketRef.current;
    const scope = roomScopeRef.current;
    const validated = validateMediaSource(source);
    if (!validated) return Promise.resolve({ ok: false, error: "invalid-source" });
    if (!isHost || !scope || !socket?.connected) return Promise.resolve({ ok: false, error: "not-host" });
    return new Promise((resolve) => {
      socket.timeout(4000).emit("media-source-change", {
        roomId: scope.roomId, generation: scope.generation,
        hostEpoch: scope.hostEpoch, sourceRevision: scope.sourceRevision, source: validated,
      }, (timeoutError, response) => {
        if (timeoutError) resolve({ ok: false, error: "timeout" });
        else resolve(response || { ok: false, error: "invalid-source" });
      });
    });
  }, [isHost, socketRef]);

  return {
    videoRef,
    playerRef,
    setExternalPlayer,
    mediaSource,
    changeMediaSource,
    sourceRequestError,
    roomId,
    setRoomId,
    joined,
    roomChat,
    roomVoice,
    isHost,
    mediaSession: mediaRoom?.session,
    readiness: mediaRoom?.readiness,
    playbackError,
    resumeHost,
    syncDiagnostics,
    joinRoom,
    leaveRoom,
    emitVideoEvent,
    onVideoReady,
    createRoom,
    requestSavedRooms,
    connectSocket,
    disconnectSocket,
  };
};
