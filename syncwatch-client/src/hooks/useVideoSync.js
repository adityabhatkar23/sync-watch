import { useCallback, useEffect, useRef, useState } from "react";
import { useSocketConnection } from "./useSocketConnection";
import { usePlaybackSync } from "./usePlaybackSync";
import { useSocketClock } from "./useSocketClock";
import { createRoomChat } from "../lib/roomChat";
import { createRoomVoice } from "../lib/roomVoice";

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
  const [roomChat] = useState(createRoomChat);
  const [roomVoice] = useState(createRoomVoice);

  const [roomId, setRoomId] = useState(savedRoom);

  const [joined, setJoined] = useState(false);
  const [isHost, setIsHost] = useState(false);
  const [mediaRoom, setMediaRoom] = useState(null);
  const mediaRevision = useRef(0);
  const {
    videoRef,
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
      roomVoice.suspend();
      roomChat.disconnect();
      stopClockSync();
      resetPlayback();
      setMediaRoom(null);
      setIsHost(false);
    }

    function onHostInfo(info) {
      if (!receiveHostInfo(info)) return;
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
    socket.on("room-joined", onRoomEstablished);
    socket.on("room-created", onRoomEstablished);
    socket.on("room-error", onRoomError);
    socket.on("room-removed", onRemoved);

    return () => {
      roomVoice.disconnect();
      roomChat.clear();
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("host-info", onHostInfo);
      socket.off("room-readiness", onReadiness);
      socket.off("sync-video", receiveVideoSync);
      socket.off("room-joined", onRoomEstablished);
      socket.off("room-created", onRoomEstablished);
      socket.off("room-error", onRoomError);
      socket.off("room-removed", onRemoved);
    };
  }, [receiveVideoSync, receiveHostInfo, resetPlayback, preparePlayback, startPlaybackSync, establishPlayback, socketRef, startClockSync, stopClockSync, roomChat, roomVoice]);

  const createRoom = () => {
    roomVoice.disconnect();
    setMediaRoom(null);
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

    roomVoice.disconnect();
    setMediaRoom(null);
    stopClockSync();
    preparePlayback(id.trim());
    socket.emit("join-room", {
      roomId: id.trim(),
    });
  }, [socketRef, preparePlayback, stopClockSync, roomVoice]);

  const leaveRoom = () => {
    roomVoice.disconnect();
    const socket = socketRef.current;

    socket.emit("leave-room", { roomId });
    roomChat.clear();

    rememberRoom();
    setMediaRoom(null);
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
    connectSocket,
    disconnectSocket,
  };
};
