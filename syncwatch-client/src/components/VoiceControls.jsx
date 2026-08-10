import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Headphones, Settings2, SwitchCamera } from "lucide-react";
import { PixelIcon } from "./PixelChrome";

function CameraPreview({ stream }) {
  const ref = useRef(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return undefined;
    video.srcObject = stream;
    video.play().catch(() => {});
    return () => { if (video.srcObject === stream) video.srcObject = null; };
  }, [stream]);
  return <video ref={ref} className="camera-preview video-mirror" aria-label="Local camera preview" autoPlay playsInline muted />;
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

  return <section aria-label="Room voice" className="voice-panel">
    <div className="voice-head">
      <span className="voice-title"><PixelIcon name="mic" />Voice{state.joined && ` · ${state.peers.length + 1}/6`}</span>
      <button type="button" className="voice-join" disabled={!connected && !state.joined && !state.pending}
        onClick={state.joined || state.pending ? voice.leave : voice.join}>
        {state.joined ? "Leave voice" : state.pending ? "Cancel join" : "Join voice"}
      </button>
    </div>
    <p role="status" aria-label="Voice status" className="voice-status">{state.status}{state.joined && ` · ${micState}${state.localSpeaking ? " · Speaking" : ""}`}</p>
    {state.joined && <p role="status" aria-label="Camera status" className="voice-status">{cameraState}{state.cameraOn && state.cameraCount > 0 ? ` · ${state.cameraCount}/${state.cameraLimit} room cameras` : ""}</p>}
    {state.joined && <>
      <div className="voice-actions">
        <button type="button" className="voice-btn" aria-pressed={state.muted} onClick={voice.toggleMute} aria-label={state.muted ? "Unmute microphone" : "Mute microphone"}>
          <PixelIcon name={state.muted ? "micoff" : "mic"} />
        </button>
        <button type="button" className="voice-btn" aria-pressed={state.deafened} onClick={voice.toggleDeafen} aria-label={state.deafened ? "Undeafen" : "Deafen"}><Headphones size={16} /></button>
        <button type="button" className="voice-btn" aria-pressed={state.cameraOn} aria-label={state.cameraOn ? "Turn camera off" : "Turn camera on"}
          disabled={cameraDisabled} onClick={state.cameraOn ? voice.disableCamera : voice.enableCamera}>
          <PixelIcon name={state.cameraOn ? "cam" : "camoff"} />
        </button>
        <button type="button" className="voice-btn" aria-expanded={settings} aria-label="Voice settings" onClick={() => setSettings(!settings)}><Settings2 size={16} /></button>
        {state.pttEnabled && <button type="button" className="voice-btn voice-ptt" aria-label="Push to talk" aria-pressed={state.pttHeld}
          onPointerDown={hold} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onPointerLeave={release}
          onKeyDown={(event) => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); if (!event.repeat) voice.setPttHeld(true); } }}
          onKeyUp={(event) => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); voice.setPttHeld(false); } }}
          onBlur={release}><PixelIcon name="mic" /></button>}
      </div>
      {settings && <div className="voice-settings" onKeyDown={(event) => {
        if (event.key === "Escape") { setSettings(false); event.currentTarget.previousElementSibling?.querySelector('[aria-label="Voice settings"]')?.focus(); }
      }}>
        <p className="voice-section-title">Microphone</p>
        <label className="voice-field">Microphone device
          <select aria-label="Microphone device" disabled={state.switching} value={state.deviceId} onChange={(event) => voice.switchMicrophone(event.target.value)}>
            <option value="">System default</option>
            {state.devices.filter((device) => device.deviceId !== "default").map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${index + 1}`}</option>)}
          </select>
        </label>
        <label className="voice-check">
          <input type="checkbox" aria-label="Enable push-to-talk" checked={state.pttEnabled} onChange={voice.togglePtt} />
          Enable push-to-talk
        </label>
        <label className="voice-field">Push-to-talk shortcut
          <select aria-label="Push-to-talk shortcut" value={state.pttKey} onChange={(event) => voice.setPttKey(event.target.value)}>
            {["KeyV", "KeyB", "KeyT", "KeyG"].map((code) => <option key={code} value={code}>{code.replace("Key", "")}</option>)}
          </select>
        </label>
        <p className="voice-hint">{state.switching ? "Switching microphone…" : state.pttEnabled ? "Hold the shortcut or button to talk. Release, window blur or hiding the page stops transmission." : "Voice volume is separate from movie volume. Use your system settings to choose speakers."}</p>
        <div className="voice-camera-settings">
          <p className="voice-section-title">Camera</p>
          {state.cameraOn && state.cameraStream && <CameraPreview stream={state.cameraStream} />}
          <label className="voice-field">Camera device
            <select aria-label="Camera device" disabled={state.cameraPending || state.cameraSwitching} value={state.cameraDeviceId}
              onChange={(event) => voice.selectCamera(event.target.value)}>
              <option value="">System default</option>
              {state.cameraDevices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Camera ${index + 1}`}</option>)}
            </select>
          </label>
          <label className="voice-field">Camera quality
            <select aria-label="Camera quality" disabled={state.cameraPending || state.cameraSwitching} value={state.cameraQuality}
              onChange={(event) => voice.setCameraQuality(event.target.value)}>
              <option value="low">Low · 360p</option>
              <option value="standard">Standard · 480p</option>
              <option value="high">High · 720p</option>
            </select>
          </label>
          {flipSupported && <button type="button" className="voice-flip" disabled={state.cameraSwitching} onClick={voice.flipCamera}>
            <SwitchCamera size={16} />{facing === "user" ? "Switch to rear camera" : "Switch to front camera"}
          </button>}
          <p className="voice-hint">
            {state.cameraPending ? "Requesting camera access…" :
              state.cameraSwitching ? "Switching camera… Keep the current camera if it fails." :
                atLimit ? `All ${state.cameraLimit} room camera slots are in use. Voice stays active.` :
                  "Camera stays off until you turn it on. The room allows up to four camera publishers; quality adapts to your device and network."}
          </p>
        </div>
      </div>}
    </>}
    {state.cameraError && <p role="alert" className="voice-error">{state.cameraError}</p>}
    {state.peers.length > 0 && <ul aria-label="Voice connections" className="voice-peers">
      {state.peers.map((peer) => <li key={peer.connectionId} className={`voice-peer ${peer.speaking ? "speaking" : ""}`}>
        <div className="voice-peer-head"><bdi>{peer.name}</bdi><span>{peer.status}{peer.speaking && " · Speaking"}{peer.camera && " · Camera"}</span></div>
        <div className="voice-peer-controls">
          <button type="button" className="voice-btn" aria-pressed={peer.locallyMuted} aria-label={`${peer.locallyMuted ? "Unmute" : "Mute"} ${peer.name} locally`} onClick={() => voice.togglePeerMute(peer.userId)}>
            <PixelIcon name={peer.locallyMuted ? "micoff" : "mic"} size={14} />
          </button>
          <input type="range" aria-label={`Voice volume for ${peer.name}`} min="0" max="1" step="0.05" value={peer.volume} onChange={(event) => voice.setPeerVolume(peer.userId, Number(event.target.value))} />
        </div>
      </li>)}
    </ul>}
    {state.error && <p role="alert" className="voice-error">{state.error}</p>}
    {state.blocked && <button type="button" className="voice-join" onClick={voice.retryPlayback}>Enable voice audio</button>}
    {!state.joined && !state.pending && <p className="voice-hint">Optional peer-to-peer voice. Peers may learn your network address.</p>}
  </section>;
}
