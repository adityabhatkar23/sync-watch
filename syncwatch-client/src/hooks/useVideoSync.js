import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";

export const useVideoSync = () => {
  const socketRef = useRef(null);
  const videoRef = useRef(null);

  const syncingRef = useRef({});
  const pendingSyncRef = useRef(null);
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

  useEffect(() => {
    const socket = io(import.meta.env.VITE_BACKEND_URL, {
      withCredentials: true,
      autoConnect: false,
    });

    socketRef.current = socket;

    function onConnect() {
      if (activeRoomRef.current) {
        socket.emit("join-room", { roomId: activeRoomRef.current });
      }
    }

    function onDisconnect() {
      setIsHost(false);
    }

    function onHostInfo({ isHost }) {
      setIsHost(isHost);
    }

    function onSyncVideo({ type, currentTime }) {
      pendingSyncRef.current = {
        currentTime,
        isPlaying: type === "seek" ? pendingSyncRef.current?.isPlaying : type === "play",
        receivedAt: Date.now(),
      };
      onVideoReady();
    }

    function onRoomJoined({ roomId }) {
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

    function onRoomCreated({ roomId }) {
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
      pendingSyncRef.current = null;
      syncingRef.current = {};
      setJoined(false);
      setIsHost(false);
      setRoomId("");
      setPlaybackError("");
      localStorage.removeItem("roomId");
      window.history.replaceState(null, "", window.location.pathname);
      alert(message);
    }

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("host-info", onHostInfo);
    socket.on("sync-video", onSyncVideo);
    socket.on("room-joined", onRoomJoined);
    socket.on("room-created", onRoomCreated);
    socket.on("room-error", onRoomError);

    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("host-info", onHostInfo);
      socket.off("sync-video", onSyncVideo);
      socket.off("room-joined", onRoomJoined);
      socket.off("room-created", onRoomCreated);
      socket.off("room-error", onRoomError);

      socket.disconnect();
    };
  }, [onVideoReady]);

  const emitVideoEvent = (type) => {
    const socket = socketRef.current;
    const video = videoRef.current;

    if (type === "play") setPlaybackError("");
    if (!video) return;

    const expected = syncingRef.current[type];
    if (expected !== undefined) {
      delete syncingRef.current[type];
      if (type !== "seek" || Math.abs(video.currentTime - expected) <= 0.5) return;
    }

    if (
      !socket ||
      !socket.connected ||
      !isHost ||
      !roomId
    ) {
      return;
    }

    pendingSyncRef.current = {
      currentTime: video.currentTime,
      isPlaying: !video.paused,
      receivedAt: Date.now(),
    };
    socket.emit("video-event", {
      roomId,
      type,
      currentTime: video.currentTime,
    });
  };

  const createRoom = () => {
    socketRef.current?.emit("create-room");
  };

  const joinRoom = useCallback((id) => {
    const socket = socketRef.current;

    if (!id?.trim()) {
      alert("Room name is required");
      return;
    }

    socket.emit("join-room", {
      roomId: id.trim(),
    });
  }, []);

  const leaveRoom = () => {
    const socket = socketRef.current;

    socket.emit("leave-room", { roomId });

    localStorage.removeItem("roomId");
    pendingSyncRef.current = null;
    syncingRef.current = {};
    activeRoomRef.current = "";

    setJoined(false);
    setIsHost(false);
    setRoomId("");
    setPlaybackError("");

    window.history.replaceState(
      null,
      "",
      window.location.pathname
    );
  };

  const connectSocket = useCallback(() => {
    socketRef.current?.connect();
  }, []);

  const disconnectSocket = useCallback(() => {
    socketRef.current?.disconnect();
  }, []);

  return {
    videoRef,
    roomId,
    setRoomId,
    joined,
    isHost,
    playbackError,
    joinRoom,
    leaveRoom,
    emitVideoEvent,
    onVideoReady,
    createRoom,
    connectSocket,
    disconnectSocket,
  };
};
