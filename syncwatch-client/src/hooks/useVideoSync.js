import { useCallback, useEffect, useRef, useState } from "react";
import { useSocketConnection } from "./useSocketConnection";
import { usePlaybackSync } from "./usePlaybackSync";
import { useSocketClock } from "./useSocketClock";

export const useVideoSync = () => {
  const { socketRef, connectSocket, disconnectSocket } = useSocketConnection();
  const { startClockSync, stopClockSync, clientNow, serverNow, estimateRef } = useSocketClock(socketRef);
  const activeRoomRef = useRef("");

  const [roomId, setRoomId] = useState(() => {
    const params = new URLSearchParams(window.location.search);

    return (
      params.get("room") ||
      localStorage.getItem("roomId") ||
      ""
    );
  });

  const [joined, setJoined] = useState(false);
  const [isHost, setIsHost] = useState(false);
  const [mediaSession, setMediaSession] = useState(null);
  const mediaRevision = useRef(0);
  const {
    videoRef,
    playbackError,
    onVideoReady,
    receiveVideoSync,
    emitVideoEvent,
    resetPlayback,
    preparePlayback,
    receiveHostInfo,
    syncDiagnostics,
    startPlaybackSync,
    establishPlayback,
  } = usePlaybackSync(socketRef, roomId, isHost, { clientNow, serverNow, estimateRef });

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
      stopClockSync();
      resetPlayback();
      setMediaSession(null);
      setIsHost(false);
    }

    function onHostInfo(info) {
      if (!receiveHostInfo(info)) return;
      setIsHost(info.isHost);
      setMediaSession((current) => current && current.generation === info.generation && info.hostEpoch > current.hostEpoch
        ? { ...current, hostEpoch: info.hostEpoch } : current);
    }

    function onRoomEstablished(info) {
      if (!establishPlayback(info)) return;
      const { roomId, generation, hostEpoch } = info;
      if (generation && Number.isSafeInteger(hostEpoch)) {
        setMediaSession({ socket, roomId, generation, hostEpoch, nextRevision: () => ++mediaRevision.current });
      }
      startClockSync();
      startPlaybackSync();
      activeRoomRef.current = roomId;
      setRoomId(roomId);
      setJoined(true);

      localStorage.setItem("roomId", roomId);

      window.history.replaceState(
        null,
        "",
        `?room=${roomId}`
      );
    }

    function onRoomError({ message }) {
      activeRoomRef.current = "";
      onDisconnect();
      setJoined(false);
      setRoomId("");
      localStorage.removeItem("roomId");
      window.history.replaceState(null, "", window.location.pathname);
      alert(message);
    }

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("host-info", onHostInfo);
    socket.on("sync-video", receiveVideoSync);
    socket.on("room-joined", onRoomEstablished);
    socket.on("room-created", onRoomEstablished);
    socket.on("room-error", onRoomError);

    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("host-info", onHostInfo);
      socket.off("sync-video", receiveVideoSync);
      socket.off("room-joined", onRoomEstablished);
      socket.off("room-created", onRoomEstablished);
      socket.off("room-error", onRoomError);
    };
  }, [receiveVideoSync, receiveHostInfo, resetPlayback, preparePlayback, startPlaybackSync, establishPlayback, socketRef, startClockSync, stopClockSync]);

  const createRoom = () => {
    setMediaSession(null);
    stopClockSync();
    preparePlayback();
    socketRef.current?.emit("create-room");
  };

  const joinRoom = useCallback((id) => {
    const socket = socketRef.current;

    if (!id?.trim()) {
      alert("Room name is required");
      return;
    }

    setMediaSession(null);
    stopClockSync();
    preparePlayback(id.trim());
    socket.emit("join-room", {
      roomId: id.trim(),
    });
  }, [socketRef, preparePlayback, stopClockSync]);

  const leaveRoom = () => {
    const socket = socketRef.current;

    socket.emit("leave-room", { roomId });

    localStorage.removeItem("roomId");
    setMediaSession(null);
    stopClockSync();
    resetPlayback();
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

  return {
    videoRef,
    roomId,
    setRoomId,
    joined,
    isHost,
    mediaSession,
    playbackError,
    syncDiagnostics,
    joinRoom,
    leaveRoom,
    emitVideoEvent,
    onVideoReady,
    createRoom,
    connectSocket,
    disconnectSocket,
  };
};
