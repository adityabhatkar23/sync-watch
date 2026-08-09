import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Camera, CameraOff, Headphones, Mic, MicOff, Settings2, SwitchCamera } from "lucide-react";

const action = "min-h-9 px-2 text-ice-blue enabled:hover:bg-deep-navy disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ice-blue";

function CameraPreview({ stream }) {
  const ref = useRef(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return undefined;
    video.srcObject = stream;
    video.play().catch(() => {});
    return () => { if (video.srcObject === stream) video.srcObject = null; };
  }, [stream]);
  return <video ref={ref} className="camera-preview video-mirror mt-1 border border-accent-white/30 bg-black"
    aria-label="Local camera preview" autoPlay playsInline muted />;
}

export function VoiceControls({ voice, connected }) {
  const state = useSyncExternalStore(voice.subscribe, voice.getSnapshot);
  const [settings, setSettings] = useState(false);
  const hold = (event) => {
    event.preventDefault();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Synthetic pointer has no capture. */ }
    voice.setPttHeld(true);
  };
  const release = () => voice.setPttHeld(false);
  const micState = state.deafened ? "Deafened" : state.muted ? "Microphone muted" :
    state.pttEnabled ? (state.pttHeld ? "Push-to-talk active" : `Push-to-talk · Hold ${state.pttKey.replace("Key", "")}`) : "Microphone on";
  const atLimit = !state.cameraOn && state.cameraCount >= state.cameraLimit;
  const cameraState = state.cameraPending ? "Starting camera…" : state.cameraSwitching ? "Switching camera…" :
    state.cameraOn ? `Camera on · ${state.cameraQuality === "low" ? "Low 360p" : state.cameraQuality === "standard" ? "Standard 480p" : "High 720p"}` :
      atLimit ? `Camera off · room camera limit reached (${state.cameraCount}/${state.cameraLimit})` : "Camera off";
  const cameraDisabled = !state.joined || state.cameraPending || state.cameraSwitching;
  const facing = state.cameraFacing;
  const flipSupported = state.cameraOn && (facing === "user" || facing === "environment");

  return <section aria-label="Room voice" className="mx-3 mt-2 max-h-64 overflow-y-auto border-b border-accent-white/30 pb-2 text-xs [scrollbar-width:thin]">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <span className="inline-flex items-center gap-1 font-semibold text-ice-blue"><Mic size={14} />VOICE{state.joined && ` · ${state.peers.length + 1}/6`}</span>
      <button type="button" className={action} disabled={!connected && !state.joined && !state.pending}
        onClick={state.joined || state.pending ? voice.leave : voice.join}>
        {state.joined ? "Leave voice" : state.pending ? "Cancel voice join" : "Join voice"}
      </button>
    </div>
    <p role="status" aria-label="Voice status" className="text-zinc-300">{state.status}{state.joined && ` · ${micState}${state.localSpeaking ? " · Speaking" : ""}`}</p>
    {state.joined && <p role="status" aria-label="Camera status" className="text-zinc-300">{cameraState}{state.cameraOn && state.cameraCount > 0 ? ` · ${state.cameraCount}/${state.cameraLimit} room cameras` : ""}</p>}
    {state.joined && <>
      <div className="flex flex-wrap gap-1 py-1">
        <button type="button" className={action} aria-pressed={state.muted} onClick={voice.toggleMute} aria-label={state.muted ? "Unmute microphone" : "Mute microphone"}>
          {state.muted ? <MicOff size={16} /> : <Mic size={16} />}
        </button>
        <button type="button" className={action} aria-pressed={state.deafened} onClick={voice.toggleDeafen} aria-label={state.deafened ? "Undeafen" : "Deafen"}><Headphones size={16} /></button>
        <button type="button" className={action} aria-pressed={state.cameraOn} aria-label={state.cameraOn ? "Turn camera off" : "Turn camera on"}
          disabled={cameraDisabled} onClick={state.cameraOn ? voice.disableCamera : voice.enableCamera}>
          {state.cameraOn ? <Camera size={16} /> : <CameraOff size={16} />}
        </button>
        <button type="button" className={action} aria-expanded={settings} aria-label="Voice settings" onClick={() => setSettings(!settings)}><Settings2 size={16} /></button>
        {state.pttEnabled && <button type="button" className={`${action} touch-none`} aria-label="Push to talk" aria-pressed={state.pttHeld}
          onPointerDown={hold} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onPointerLeave={release}
          onKeyDown={(event) => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); if (!event.repeat) voice.setPttHeld(true); } }}
          onKeyUp={(event) => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); voice.setPttHeld(false); } }}
          onBlur={release}><Mic size={16} /></button>}
      </div>
      {settings && <div className="my-1 border border-accent-white/30 p-2" onKeyDown={(event) => {
        if (event.key === "Escape") { setSettings(false); event.currentTarget.previousElementSibling?.querySelector('[aria-label="Voice settings"]')?.focus(); }
      }}>
        <p className="font-semibold uppercase tracking-wide text-ice-blue">Microphone</p>
        <label className="block">Microphone device
          <select aria-label="Microphone device" className="mt-1 min-h-9 w-full bg-near-black border border-ice-blue px-1" disabled={state.switching} value={state.deviceId} onChange={(event) => voice.switchMicrophone(event.target.value)}>
            <option value="">System default</option>
            {state.devices.filter((device) => device.deviceId !== "default").map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${index + 1}`}</option>)}
          </select>
        </label>
        <label className="mt-2 flex min-h-9 items-center gap-2">
          <input type="checkbox" aria-label="Enable push-to-talk" className="h-4 w-4 accent-ice-blue" checked={state.pttEnabled} onChange={voice.togglePtt} />
          Enable push-to-talk
        </label>
        <label className="mt-1 block">Push-to-talk shortcut
          <select aria-label="Push-to-talk shortcut" className="mt-1 min-h-9 w-full bg-near-black border border-ice-blue px-1" value={state.pttKey} onChange={(event) => voice.setPttKey(event.target.value)}>
            {["KeyV", "KeyB", "KeyT", "KeyG"].map((code) => <option key={code} value={code}>{code.replace("Key", "")}</option>)}
          </select>
        </label>
        <p className="mt-1 text-zinc-300">{state.switching ? "Switching microphone…" : state.pttEnabled ? "Hold the shortcut or button to talk. Release, window blur or hiding the page stops transmission." : "Voice volume is separate from movie volume. Use your system settings to choose speakers."}</p>
        <div className="mt-2 border-t border-accent-white/30 pt-2">
          <p className="font-semibold uppercase tracking-wide text-ice-blue">Camera</p>
          {state.cameraOn && state.cameraStream && <CameraPreview stream={state.cameraStream} />}
          <label className="mt-2 block">Camera device
            <select aria-label="Camera device" className="mt-1 min-h-9 w-full bg-near-black border border-ice-blue px-1"
              disabled={state.cameraPending || state.cameraSwitching} value={state.cameraDeviceId}
              onChange={(event) => voice.selectCamera(event.target.value)}>
              <option value="">System default</option>
              {state.cameraDevices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Camera ${index + 1}`}</option>)}
            </select>
          </label>
          <label className="mt-2 block">Camera quality
            <select aria-label="Camera quality" className="mt-1 min-h-9 w-full bg-near-black border border-ice-blue px-1"
              disabled={state.cameraPending || state.cameraSwitching} value={state.cameraQuality}
              onChange={(event) => voice.setCameraQuality(event.target.value)}>
              <option value="low">Low · 360p</option>
              <option value="standard">Standard · 480p</option>
              <option value="high">High · 720p</option>
            </select>
          </label>
          {flipSupported && <button type="button" className={`${action} mt-1 w-full border border-accent-white/30`}
            disabled={state.cameraSwitching} onClick={voice.flipCamera}><SwitchCamera size={16} />
            {facing === "user" ? "Switch to rear camera" : "Switch to front camera"}
          </button>}
          <p className="mt-1 text-zinc-300">
            {state.cameraPending ? "Requesting camera access…" :
              state.cameraSwitching ? "Switching camera… Keep the current camera if it fails." :
                atLimit ? `All ${state.cameraLimit} room camera slots are in use. Voice stays active.` :
                  "Camera stays off until you turn it on. The room allows up to four camera publishers; quality adapts to your device and network."}
          </p>
        </div>
      </div>}
    </>}
    {state.cameraError && <p role="alert" className="mt-1 text-red-300">{state.cameraError}</p>}
    {state.peers.length > 0 && <ul aria-label="Voice connections" className="mt-1 max-h-40 overflow-y-auto text-zinc-300">
      {state.peers.map((peer) => <li key={peer.connectionId} className={`border-t border-accent-white/15 py-1 ${peer.speaking ? "border-l-2 border-l-ice-blue pl-1" : ""}`}>
        <div className="flex justify-between gap-2"><bdi className="min-w-0 truncate">{peer.name}</bdi><span>{peer.status}{peer.speaking && " · Speaking"}{peer.camera && " · Camera"}</span></div>
        <div className="flex items-center gap-2">
          <button type="button" className={action} aria-pressed={peer.locallyMuted} aria-label={`${peer.locallyMuted ? "Unmute" : "Mute"} ${peer.name} locally`} onClick={() => voice.togglePeerMute(peer.userId)}>{peer.locallyMuted ? <MicOff size={14} /> : <Mic size={14} />}</button>
          <input type="range" aria-label={`Voice volume for ${peer.name}`} className="min-h-9 min-w-0 w-full accent-ice-blue" min="0" max="1" step="0.05" value={peer.volume} onChange={(event) => voice.setPeerVolume(peer.userId, Number(event.target.value))} />
        </div>
      </li>)}
    </ul>}
    {state.error && <p role="alert" className="mt-1 text-red-300">{state.error}</p>}
    {state.blocked && <button type="button" className={action} onClick={voice.retryPlayback}>Enable voice audio</button>}
    {!state.joined && !state.pending && <p className="text-zinc-300">Optional peer-to-peer voice. Peers may learn your network address.</p>}
  </section>;
}
