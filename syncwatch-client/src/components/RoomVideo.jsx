import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Camera, Mic, MicOff, Minimize2, PictureInPicture2, Star, VideoOff } from "lucide-react";

function VideoSurface({ stream, muted, mirrored, label }) {
  const ref = useRef(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return undefined;
    if (video.srcObject !== stream) video.srcObject = stream;
    video.play().catch(() => {});
    return () => {
      if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, [stream]);
  return <video ref={ref} className={`video-surface ${mirrored ? "video-mirror" : ""}`} aria-label={label}
    autoPlay playsInline muted={muted} />;
}

function VideoTile({ row }) {
  const container = useRef(null);
  const [pipError, setPipError] = useState("");
  const pipSupported = typeof document !== "undefined" && document.pictureInPictureEnabled &&
    typeof HTMLVideoElement !== "undefined" && Boolean(HTMLVideoElement.prototype.requestPictureInPicture);
  const active = row.stream && row.cameraOn;
  const status = row.voiceStatus && row.voiceStatus !== "Connected" ? row.voiceStatus : row.status;
  const recover = row.voiceStatus && ["Reconnecting", "Connecting"].includes(row.voiceStatus);
  const label = row.self ? "Your camera preview" : `${row.name} camera video`;

  async function togglePictureInPicture() {
    const video = container.current?.querySelector("video");
    if (!video || !pipSupported) {
      setPipError("Picture-in-picture is not available in this browser.");
      return;
    }
    try {
      if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
      setPipError("");
    } catch {
      setPipError("Picture-in-picture is unavailable right now.");
    }
  }

  return <article ref={container} className={`video-tile ${row.speaking ? "video-speaking" : ""}`}
    aria-label={`${row.name}${row.self ? " (you)" : ""} video tile`}>
    <div className="video-frame">
      {active ? <VideoSurface stream={row.stream} muted label={label} mirrored={row.self} /> :
        <div className="video-off" aria-label={`${row.name} camera disabled`}>
          <VideoOff size={18} />
          <span>{row.self && row.status.startsWith("Starting") ? "Starting camera…" : "Camera off"}</span>
        </div>}
      <div className="video-badges">
        {row.host && <span className="video-badge" title="Host"><Star size={11} fill="currentColor" />Host</span>}
        {row.self && <span className="video-badge">You</span>}
      </div>
      {active && <button type="button" className="video-pip" disabled={!pipSupported}
        aria-label={`${document.pictureInPictureElement ? "Exit" : "Open"} picture-in-picture for ${row.self ? "your camera" : row.name}`}
        title={pipSupported ? "Picture-in-picture" : "Picture-in-picture is not available in this browser"}
        onClick={(event) => { event.stopPropagation(); togglePictureInPicture(); }}>
        <PictureInPicture2 size={14} />
      </button>}
      {recover && <span className="video-recovery" role="status">{row.voiceStatus}…</span>}
    </div>
    <div className="video-meta">
      <bdi className="min-w-0 truncate font-semibold">{row.name}</bdi>
      <span className={`video-status ${row.speaking ? "text-ice-blue" : "text-zinc-300"}`}>
        <span className="inline-flex items-center gap-1" aria-label={row.micOn ? "Microphone on" : "Microphone muted"}>
          {row.micOn ? <Mic size={12} /> : <MicOff size={12} />}
        </span>
        {row.speaking ? "Speaking" : status}
      </span>
    </div>
    {pipError && <p role="alert" className="video-error">{pipError}</p>}
  </article>;
}

export function RoomVideo({ voice, user, isHost, readiness, open, onClose }) {
  const state = useSyncExternalStore(voice.subscribe, voice.getSnapshot);
  if (!open) return null;
  const hostIds = new Set((readiness?.participants || []).filter((participant) => participant.role === "host").map((participant) => participant.id));
  const rows = [];
  if (state.joined || state.cameraOn || state.cameraPending) {
    const localStatus = state.cameraPending ? "Starting camera…" : state.cameraSwitching ? "Switching camera…" :
      state.cameraOn ? "Camera on" : "Camera off";
    rows.push({
      key: "local", name: user?.username || "You", self: true, host: isHost,
      cameraOn: state.cameraOn, stream: state.cameraStream, speaking: state.localSpeaking,
      micOn: !(state.muted || state.deafened || (state.pttEnabled && !state.pttHeld)),
      status: localStatus, voiceStatus: state.status,
    });
  }
  for (const peer of state.peers) {
    const remoteStatus = peer.status !== "Connected" ? peer.status :
      peer.camera ? (peer.videoStream ? "Camera on" : "Connecting video…") : "Camera off";
    rows.push({
      key: peer.connectionId, name: peer.name, self: false, host: hostIds.has(peer.userId),
      cameraOn: peer.camera, stream: peer.videoStream, speaking: peer.speaking, micOn: peer.mic,
      status: remoteStatus, voiceStatus: peer.status,
    });
  }
  return <section className="video-panel" id="room-video" aria-label="Room video">
    <div className="video-panel-head">
      <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wide text-ice-blue">
        <Camera size={14} />Video
        <span className="font-normal text-zinc-300">{state.cameraCount}/{state.cameraLimit}</span>
      </span>
      <span role="status" className="min-w-0 truncate text-xs text-zinc-300">
        {!state.joined ? "Join voice to use your camera" :
          state.cameraError ? "Camera needs attention" :
            state.cameraPending ? "Starting camera…" :
              state.cameraSwitching ? "Switching camera…" :
                state.status !== "Connected" ? state.status : state.cameraOn ? "Camera on" : "Camera off"}
      </span>
      <button type="button" className="video-minimize" aria-label="Minimize video panel" onClick={onClose}><Minimize2 size={15} /></button>
    </div>
    {!state.joined && !state.cameraOn ? <p className="p-3 text-xs text-zinc-300">
      Camera stays off until you turn it on during voice. Opening this panel neither enables the camera nor changes voice.
    </p> : <div className="video-tiles" aria-label="Participant video tiles">
      {rows.map((row) => <VideoTile key={row.key} row={row} />)}
    </div>}
    {state.cameraError && <p className="px-3 pb-2 text-xs text-red-300">{state.cameraError}</p>}
  </section>;
}
