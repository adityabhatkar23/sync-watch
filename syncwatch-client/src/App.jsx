import { useState, useEffect } from "react";
import { savedRoom, useVideoSync } from "./hooks/useVideoSync";
import { useAuth } from "./hooks/useAuth";
import { UsernameScreen } from "./components/UsernameScreen";
import { JoinRoomScreen } from "./components/JoinRoomScreen";
import { VideoPlayer } from "./components/VideoPlayer";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL;

const loadingMessages = [
  "Waking up the Render server...",
  "Render free tier puts inactive servers to sleep...",
  "Starting backend services...",
  "Reconnecting real-time sockets...",
  "Restoring your session securely...",
  "Cold starts can take around 20–60 seconds...",
  "Almost ready...",
];

function App() {
  const { user, authLoading, login, register, logout } = useAuth();
  const [serverReady, setServerReady] = useState(false);
  const [messageIndex, setMessageIndex] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => {
      setMessageIndex((prev) =>
        (prev + 1) % loadingMessages.length
      );
    }, 2500);

    return () => clearInterval(interval);
  }, []);

  const {
    videoRef,
    setExternalPlayer,
    mediaSource,
    changeMediaSource,
    roomId,
    setRoomId,
    joined,
    roomChat,
    roomVoice,
    isHost,
    mediaSession,
    readiness,
    resumeHost,
    playbackError,
    joinRoom,
    leaveRoom,
    emitVideoEvent,
    onVideoReady,
    createRoom,
    requestSavedRooms,
    connectSocket,
    disconnectSocket,
  } = useVideoSync();
  useEffect(() => {
    let interval;

    async function checkHealth() {
      try {
        const res = await fetch(`${BACKEND_URL}/health`);

        if (res.ok) {
          setServerReady(true);
          clearInterval(interval);
        }
      } catch {
        console.log("Server sleeping...");
      }
    }

    checkHealth();

    interval = setInterval(checkHealth, 2000);

    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (user) connectSocket();
  }, [user, connectSocket]);

  useEffect(() => {
    if (!user || joined) return;
    const saved = savedRoom();
    if (saved) joinRoom(saved);
  }, [user, joined, joinRoom]);

  async function handleLogout() {
    if (joined) leaveRoom();
    disconnectSocket();
    await logout();
  }

  if (!serverReady) {
    return (
      <div className="sw boot-screen">

        <svg
          style={{
            position: "absolute",
            width: 0,
            height: 0,
          }}
        >
          <filter id="goo">
            <feGaussianBlur
              in="SourceGraphic"
              stdDeviation="12"
            />

            <feColorMatrix
              values="
                1 0 0 0 0
                0 1 0 0 0
                0 0 1 0 0
                0 0 0 48 -7
              "
            />
          </filter>
        </svg>

        <div className="loader"></div>

        <div className="boot-message">
          <p key={messageIndex} className="animate-fade">
            {loadingMessages[messageIndex]}
          </p>
        </div>
      </div>
    );
  }

  if (authLoading) {
    return (
      <div className="sw boot-screen">
        <p className="boot-auth">Authenticating...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <UsernameScreen
        onLogin={login}
        onRegister={register}
      />
    );
  }

  if (!joined) {
    return (
      <JoinRoomScreen
        roomId={roomId}
        setRoomId={setRoomId}
        onJoin={joinRoom}
        onCreate={createRoom}
        requestSavedRooms={requestSavedRooms}
        user={user}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <VideoPlayer
      videoRef={videoRef}
      setExternalPlayer={setExternalPlayer}
      mediaSource={mediaSource}
      changeMediaSource={changeMediaSource}
      roomId={roomId}
      roomChat={roomChat}
      roomVoice={roomVoice}
      isHost={isHost}
      mediaSession={mediaSession}
      readiness={readiness}
      resumeHost={resumeHost}
      playbackError={playbackError}
      onLeave={leaveRoom}
      onEvent={emitVideoEvent}
      onReady={onVideoReady}
      user={user}
      onLogout={handleLogout}
    />
  );
}

export default App;
