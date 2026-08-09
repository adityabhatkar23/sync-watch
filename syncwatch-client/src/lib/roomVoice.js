const pttKeys = ["KeyV", "KeyB", "KeyT", "KeyG"];
const prefKey = "syncwatch-voice-preferences";
const cameraPrefKey = "syncwatch-camera-preferences";
const qualities = { low: 360, standard: 480, high: 720 };
const videoBitrates = { low: 1500000, standard: 2500000, high: 4000000 };
const cameraLimitDefault = 4;
const empty = {
  joined: false, pending: false, status: "Not in voice", error: "", peers: [], blocked: false,
  muted: false, deafened: false, devices: [], deviceId: "", switching: false, localSpeaking: false,
  pttEnabled: false, pttKey: "KeyV", pttHeld: false,
  cameraOn: false, cameraPending: false, cameraSwitching: false, cameraStream: null,
  cameraDevices: [], cameraDeviceId: "", cameraFacing: "", cameraQuality: "low",
  cameraError: "", cameraCount: 0, cameraLimit: cameraLimitDefault,
};
function loadPreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(prefKey) || "{}");
    return {
      muted: stored.muted === true,
      deafened: stored.deafened === true,
      pttEnabled: stored.pttEnabled === true,
      pttKey: pttKeys.includes(stored.pttKey) ? stored.pttKey : "KeyV",
    };
  } catch { return { muted: false, deafened: false, pttEnabled: false, pttKey: "KeyV" }; }
}
function loadCameraPreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(cameraPrefKey) || "{}");
    return {
      deviceId: typeof stored.deviceId === "string" ? stored.deviceId.slice(0, 256) : "",
      quality: Object.hasOwn(qualities, stored.quality) ? stored.quality : "low",
    };
  } catch { return { deviceId: "", quality: "low" }; }
}
const errors = {
  "already-owned": "Voice is already open in another tab. Leave voice there before joining here.",
  "voice-full": "Voice is full (6 accounts). Try again after someone leaves.",
  "rate-limited": "Too many voice requests. Wait a moment and try again.",
  "camera-full": "Camera limit reached (4 cameras). Turn off another camera and try again.",
};

function captureError(error) {
  if (error?.name === "NotAllowedError" || error?.name === "SecurityError") return "Microphone permission denied. Allow microphone access in your browser and try again.";
  if (error?.name === "NotFoundError") return "No microphone found. Connect a microphone and try again.";
  if (error?.name === "NotReadableError" || error?.name === "AbortError") return "Microphone is busy or unavailable. Close other microphone apps and try again.";
  return "Could not capture microphone audio. Check your microphone and try again.";
}
function cameraCaptureError(error, switching = false) {
  if (error?.name === "NotAllowedError" || error?.name === "SecurityError") return "Camera permission denied. Allow camera access in your browser and try again.";
  if (error?.name === "NotFoundError") return "No camera found. Connect a camera and try again.";
  if (error?.name === "NotReadableError" || error?.name === "AbortError") return "Camera is already in use or unavailable. Close other camera apps and try again.";
  if (error?.name === "OverconstrainedError" || error?.name === "ConstraintNotSatisfiedError") return "This camera does not support the requested settings. Choose another camera or quality.";
  if (error?.name === "NotSupportedError" || error?.name === "TypeError") return "This browser does not support camera capture.";
  return switching ? "Could not switch camera. The previous camera is still active." : "Could not capture camera video. Check your camera and try again.";
}
function safeIceServers(value) {
  if (!Array.isArray(value) || value.length > 4) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const urls = typeof entry.urls === "string" ? [entry.urls] : entry.urls;
    if (!Array.isArray(urls) || !urls.length || urls.length > 8 ||
      !urls.every((url) => typeof url === "string" && url.length <= 512 && /^(stuns?:|turns?:)/i.test(url))) return [];
    const result = { urls };
    if (typeof entry.username === "string" && entry.username.length <= 256) result.username = entry.username;
    if (typeof entry.credential === "string" && entry.credential.length <= 512) result.credential = entry.credential;
    if (result.username && !result.credential || result.credential && !result.username) return [];
    return [result];
  });
}

export function createRoomVoice() {
  let socket, scope, connectionId, stream, iceServers = [];
  let desired = false;
  let attempt = 0;
  let sequence = -1;
  let deviceAttempt = 0;
  const preferences = loadPreferences();
  const cameraPreferences = loadCameraPreferences();
  let muted = preferences.muted, deafened = preferences.deafened;
  let pttEnabled = preferences.pttEnabled, pttKey = preferences.pttKey, pttHeld = false;
  let localSpeaking = false;
  let deviceId = "";
  let cameraDeviceId = cameraPreferences.deviceId;
  let cameraQuality = cameraPreferences.quality;
  let cameraFacing = "";
  let cameraDesired = false;
  let cameraStream = null;
  let cameraToken = 0;
  let cameraGate = null, resolveCameraGate = null;
  let cameraOffRetry = null, cameraOffAttempts = 0;
  let lastMicTransmitting = null;
  let analysis, speakingTimer, polling = false;
  const localActivity = { aboveSince: 0, speaking: false };
  const volumes = new Map();
  let state = empty;
  const listeners = new Set();
  const peers = new Map();
  const update = (changes) => {
    state = { ...state, ...changes };
    for (const listener of listeners) listener();
  };
  const current = (data) => scope && data?.roomId === scope.roomId && data.generation === scope.generation && data.connectionId === connectionId;
  const alive = (peer) => peers.get(peer.connectionId) === peer && !peer.closed;
  const request = (event, payload, connection = socket) => connection?.connected
    ? connection.timeout(5000).emitWithAck(event, payload).catch(() => null) : Promise.resolve(null);

  function savePreferences() {
    try { localStorage.setItem(prefKey, JSON.stringify({ muted, deafened, pttEnabled, pttKey })); } catch { /* Storage may be disabled. */ }
  }
  function saveCameraPreferences() {
    try { localStorage.setItem(cameraPrefKey, JSON.stringify({ deviceId: cameraDeviceId, quality: cameraQuality })); } catch { /* Storage may be disabled. */ }
  }
  const transmitting = () => !muted && !deafened && (!pttEnabled || pttHeld);

  function publishMicState(force = false) {
    if (!state.joined || !connectionId || !socket?.connected || !scope) return;
    const active = transmitting();
    if (!force && lastMicTransmitting === active) return;
    lastMicTransmitting = active;
    request("voice-action", { ...scope, action: "mic-state", connectionId, mic: active });
  }

  function refresh() {
    const rows = [...peers.values()].map((peer) => ({
      name: peer.name, userId: peer.userId, connectionId: peer.connectionId, status: peer.status,
      speaking: peer.speaking === true, volume: volumes.get(peer.userId)?.volume ?? 1,
      locallyMuted: volumes.get(peer.userId)?.muted ?? false,
      camera: peer.camera === true, mic: peer.mic !== false,
      videoStream: peer.camera === true && peer.videoStream ? peer.videoStream : null,
    }));
    const status = rows.some((peer) => peer.status === "Failed") ? "Failed" :
      rows.some((peer) => peer.status === "Reconnecting") ? "Reconnecting" :
        rows.some((peer) => peer.status !== "Connected") ? "Connecting" : rows.length ? "Connected" : "Waiting for others";
    update({
      peers: rows, status, blocked: [...peers.values()].some((peer) => peer.blocked),
      muted, deafened, pttEnabled, pttKey, pttHeld, localSpeaking,
      cameraOn: Boolean(cameraStream), cameraStream, cameraFacing,
    });
  }

  function editableTarget(target) {
    if (!(target instanceof Element)) return false;
    return target.matches("input, textarea, select, [contenteditable='true'], [role='textbox']") ||
      Boolean(target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']"));
  }

  function stopAnalysis() {
    clearInterval(speakingTimer);
    speakingTimer = null;
    polling = false;
    localSpeaking = false;
    localActivity.aboveSince = 0;
    localActivity.speaking = false;
    if (analysis) {
      try { analysis.source.disconnect(); analysis.analyser.disconnect(); } catch { /* Already closed. */ }
      analysis.context.close().catch(() => {});
      analysis = null;
    }
  }

  function startAnalysis(sourceStream) {
    stopAnalysis();
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    try {
      const context = new Context();
      const source = context.createMediaStreamSource(sourceStream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.3;
      source.connect(analyser);
      analysis = { context, source, analyser, samples: new Float32Array(analyser.fftSize) };
      context.resume?.().catch(() => {});
    } catch { analysis = null; }
    speakingTimer = setInterval(pollSpeaking, 200);
  }

  async function pollSpeaking() {
    if (polling || !state.joined) return;
    polling = true;
    try {
      let changed = false;
      const now = performance.now();
      let nextLocal = false;
      if (analysis && transmitting() && state.joined) {
        analysis.analyser.getFloatTimeDomainData(analysis.samples);
        let sum = 0;
        for (const sample of analysis.samples) sum += sample * sample;
        const rms = Math.sqrt(sum / analysis.samples.length);
        if (rms >= 0.008) localActivity.aboveSince = now;
        if (rms >= 0.008 || (localActivity.speaking && now - localActivity.aboveSince < 250 && rms > 0.003)) nextLocal = true;
        localActivity.speaking = nextLocal;
      }
      if (nextLocal !== localSpeaking) { localSpeaking = nextLocal; changed = true; }
      const active = [...peers.values()].filter(alive);
      await Promise.all(active.map(async (peer) => {
        let next = false;
        if (!deafened && !volumes.get(peer.userId)?.muted && peer.status === "Connected" && peer.audio && !peer.audio.muted) {
          try {
            const report = await peer.pc.getStats();
            const inbound = [...report.values()].find((entry) => entry.type === "inbound-rtp" && (entry.kind || entry.mediaType) === "audio");
            const level = inbound?.audioLevel;
            if (Number.isFinite(level)) {
              if (level >= 0.006) peer.aboveAt = performance.now();
              if (level >= 0.006 || (peer.speaking && performance.now() - (peer.aboveAt || 0) < 400 && level > 0.0015)) next = true;
            }
          } catch { next = false; }
        }
        if (!alive(peer)) return;
        if (next !== Boolean(peer.speaking)) { peer.speaking = next; changed = true; }
      }));
      if (changed) refresh();
    } finally { polling = false; }
  }

  function setPttHeld(held) {
    const next = Boolean(held) && state.joined && pttEnabled && !muted && !deafened;
    pttHeld = next;
    if (!transmitting()) localSpeaking = false;
    applyAudio();
  }

  function onPttKeyDown(event) {
    if (!state.joined || !pttEnabled || event.code !== pttKey || event.repeat || editableTarget(event.target)) return;
    if (!transmitting() && (muted || deafened)) return;
    event.preventDefault();
    setPttHeld(true);
  }
  function onPttKeyUp(event) {
    if (event.code === pttKey && pttHeld) setPttHeld(false);
  }
  function stopPtt() { if (pttHeld) setPttHeld(false); }
  function onVisibilityChange() { if (document.hidden) stopPtt(); }
  function attachPtt() {
    window.addEventListener("keydown", onPttKeyDown);
    window.addEventListener("keyup", onPttKeyUp);
    window.addEventListener("blur", stopPtt);
    window.addEventListener("pagehide", stopPtt);
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  function detachPtt() {
    window.removeEventListener("keydown", onPttKeyDown);
    window.removeEventListener("keyup", onPttKeyUp);
    window.removeEventListener("blur", stopPtt);
    window.removeEventListener("pagehide", stopPtt);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }

  function stopTrack(track) {
    if (!track) return;
    track.onended = null;
    try { track.stop(); } catch { /* Already stopped. */ }
  }
  function releaseLocalCamera() {
    const previous = cameraStream;
    cameraStream = null;
    cameraFacing = "";
    if (previous) for (const track of previous.getTracks()) stopTrack(track);
  }
  function attachCameraHandlers(source) {
    const track = source.getVideoTracks()[0];
    if (!track) return;
    track.onended = () => {
      if (cameraStream !== source) return;
      cameraDesired = false;
      cancelCameraGate();
      cameraToken++;
      releaseLocalCamera();
      update({
        cameraOn: false, cameraPending: false, cameraSwitching: false, cameraStream: null,
        cameraFacing: "", cameraError: "Camera disconnected. Check your device, then turn the camera on again.",
      });
      refresh();
      syncCameraToPeers();
      const previousConnection = connectionId;
      if (previousConnection && socket?.connected) reportCameraOff(previousConnection);
    };
  }
  function openCameraGate() {
    cancelCameraGate();
    cameraGate = new Promise((resolve) => { resolveCameraGate = resolve; });
  }
  function cancelCameraGate() {
    const resolve = resolveCameraGate;
    resolveCameraGate = null;
    cameraGate = null;
    resolve?.();
  }
  async function waitCameraGate() {
    const gate = cameraGate;
    if (gate) await gate;
  }

  function stop(message = "Not in voice", error = "") {
    attempt++;
    cameraToken++;
    cancelCameraGate();
    clearTimeout(cameraOffRetry);
    cameraOffRetry = null;
    cameraOffAttempts = 0;
    detachPtt();
    stopAnalysis();
    pttHeld = false;
    localSpeaking = false;
    lastMicTransmitting = null;
    const previous = connectionId;
    connectionId = null;
    iceServers = [];
    sequence = -1;
    for (const peer of peers.values()) closePeer(peer);
    peers.clear();
    releaseLocalCamera();
    stream?.getTracks().forEach(stopTrack);
    stream = null;
    if (previous && socket?.connected) request("voice-action", { ...scope, action: "leave", connectionId: previous });
    navigator.mediaDevices?.removeEventListener("devicechange", listDevices);
    update({
      ...empty, muted, deafened, deviceId, pttEnabled, pttKey, pttHeld: false, localSpeaking: false,
      cameraDeviceId, cameraQuality, cameraFacing: "", cameraError: "", status: message, error,
    });
  }

  function leave(message = "Not in voice", error = "") {
    desired = false;
    cameraDesired = false;
    stop(message, error);
  }

  function applyAudio() {
    for (const track of stream?.getAudioTracks() || []) track.enabled = transmitting();
    if (!transmitting()) localSpeaking = false;
    for (const peer of peers.values()) if (peer.audio) {
      const preference = volumes.get(peer.userId);
      peer.audio.muted = deafened || Boolean(preference?.muted);
      peer.audio.volume = preference?.volume ?? 1;
      if (deafened || preference?.muted) peer.speaking = false;
    }
    publishMicState();
    refresh();
  }

  async function listDevices() {
    const token = attempt;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (token === attempt && stream) {
        update({
          devices: devices.filter((device) => device.kind === "audioinput"),
          cameraDevices: devices.filter((device) => device.kind === "videoinput" && device.deviceId !== "default"),
        });
      }
    } catch {
      if (token === attempt && stream) update({ error: "Could not list microphones. Check browser device permissions." });
    }
  }

  function capture(id) {
    const supported = navigator.mediaDevices.getSupportedConstraints?.() || {};
    const audio = {};
    for (const key of ["echoCancellation", "noiseSuppression", "autoGainControl"]) if (supported[key]) audio[key] = true;
    if (id) audio.deviceId = { exact: id };
    return navigator.mediaDevices.getUserMedia({ audio, video: false });
  }

  function cameraConstraints({ deviceId: preferredId = "", facingMode = "", quality = cameraQuality } = {}) {
    const height = qualities[quality] || qualities.low;
    const video = {
      width: { ideal: Math.round(height * 16 / 9) },
      height: { ideal: height },
      frameRate: { ideal: 24 },
    };
    if (preferredId) video.deviceId = { exact: preferredId };
    else if (facingMode) video.facingMode = { ideal: facingMode };
    return video;
  }
  function captureCamera(options) {
    return navigator.mediaDevices.getUserMedia({ audio: false, video: cameraConstraints(options) });
  }
  async function captureInitialCamera() {
    try {
      return await captureCamera({ deviceId: cameraDeviceId, quality: cameraQuality });
    } catch (error) {
      if (cameraDeviceId && (error?.name === "OverconstrainedError" || error?.name === "NotFoundError")) {
        cameraDeviceId = "";
        saveCameraPreferences();
        update({ cameraDeviceId });
        return captureCamera({ deviceId: "", quality: cameraQuality });
      }
      throw error;
    }
  }

  async function applyVideoEncoding(sender) {
    if (!sender?.track || sender.track.kind !== "video" || typeof sender.getParameters !== "function" || typeof sender.setParameters !== "function") return;
    try {
      const parameters = sender.getParameters();
      if (!Array.isArray(parameters.encodings) || !parameters.encodings.length) return;
      const maxBitrate = videoBitrates[cameraQuality] || videoBitrates.low;
      // Setting maxFramerate through setParameters made Chromium throttle to ~10 fps; the capture track owns the 24 fps target.
      for (const encoding of parameters.encodings) encoding.maxBitrate = maxBitrate;
      await sender.setParameters(parameters);
    } catch { /* Optional encoding constraints vary by browser. */ }
  }

  async function syncVideoTransceiver(peer) {
    if (!alive(peer)) return;
    const { pc } = peer;
    const track = cameraStream?.getVideoTracks?.().find((item) => item.readyState === "live") || null;
    const local = Boolean(track);
    let transceiver = pc.getTransceivers().find((item) => item.receiver?.track?.kind === "video" || item.sender?.track?.kind === "video");
    if (!transceiver) {
      if (!peer.offerer) return;
      if (local) {
        pc.addTrack(track, cameraStream);
        transceiver = pc.getTransceivers().find((item) => item.sender?.track === track || item.receiver?.track?.kind === "video");
      } else if (peer.camera) {
        pc.addTransceiver("video", { direction: "recvonly" });
        transceiver = pc.getTransceivers().find((item) => item.receiver?.track?.kind === "video");
      }
    }
    if (!transceiver) return;
    if (local) {
      if (transceiver.sender.track !== track) await transceiver.sender.replaceTrack(track);
      await applyVideoEncoding(transceiver.sender);
    } else if (transceiver.sender.track) {
      await transceiver.sender.replaceTrack(null);
    }
    let wanted;
    if (peer.offerer) wanted = local ? (peer.camera ? "sendrecv" : "sendonly") : (peer.camera ? "recvonly" : "inactive");
    else wanted = local ? "sendrecv" : "recvonly";
    if (transceiver.direction !== wanted) transceiver.direction = wanted;
  }

  function enqueue(peer, task) {
    return new Promise((resolve) => {
      if (!alive(peer)) return resolve(undefined);
      if (peer.queue.length >= 80) { recover(peer); return resolve(undefined); }
      peer.queue.push({ task, resolve });
      if (peer.running) return;
      peer.running = true;
      (async () => {
        try {
          while (alive(peer) && peer.queue.length) {
            const item = peer.queue.shift();
            try { item.resolve(await item.task()); } catch { item.resolve(undefined); if (alive(peer)) recover(peer); }
          }
        } finally { peer.running = false; }
      })();
    });
  }
  async function syncCameraToPeers() {
    const active = [...peers.values()].filter(alive);
    await Promise.all(active.map((peer) => enqueue(peer, () => syncVideoTransceiver(peer))));
  }
  function queueNegotiation(peer) {
    if (!alive(peer) || !peer.offerer) return;
    peer.negotiateNeeded = true;
    if (peer.negotiating || peer.negotiationQueued) return;
    peer.negotiationQueued = true;
    enqueue(peer, async () => {
      peer.negotiationQueued = false;
      if (!alive(peer) || !peer.negotiateNeeded || peer.negotiating) return;
      await waitCameraGate();
      if (!alive(peer) || !peer.negotiateNeeded || peer.negotiating || peer.pc.signalingState !== "stable") return;
      peer.negotiateNeeded = false;
      peer.negotiating = true;
      try {
        await syncVideoTransceiver(peer);
        if (!alive(peer)) return;
        if (peer.pc.signalingState !== "stable") {
          peer.negotiating = false;
          peer.negotiateNeeded = true;
          return;
        }
        const offer = await peer.pc.createOffer();
        if (!alive(peer) || peer.pc.signalingState !== "stable") {
          peer.negotiating = false;
          peer.negotiateNeeded = true;
          return;
        }
        await peer.pc.setLocalDescription(offer);
        if (!await send(peer, { type: "offer", sdp: peer.pc.localDescription.sdp }) && alive(peer)) peer.negotiating = false;
      } catch {
        peer.negotiating = false;
        if (alive(peer)) recover(peer);
      }
    });
  }
  function queueNegotiationAll() {
    for (const peer of [...peers.values()]) if (alive(peer) && peer.offerer) queueNegotiation(peer);
  }

  async function reportCameraOff(previousConnection) {
    if (!previousConnection || !socket?.connected || !scope) return;
    cameraOffAttempts = 0;
    await attemptCameraOff(previousConnection);
  }
  async function attemptCameraOff(previousConnection) {
    if (!socket?.connected || !scope) return;
    const result = await request("voice-action", { ...scope, action: "camera-off", connectionId: previousConnection });
    if (result?.ok) {
      cameraOffAttempts = 0;
      if (connectionId === previousConnection) queueNegotiationAll();
    } else if (result?.error === "rate-limited" && cameraOffAttempts < 2 && !cameraOffRetry) {
      cameraOffAttempts++;
      cameraOffRetry = setTimeout(() => {
        cameraOffRetry = null;
        attemptCameraOff(previousConnection);
      }, 1500 * cameraOffAttempts);
    }
  }

  async function switchMicrophone(id) {
    if (!stream || state.switching || typeof id !== "string") return;
    const token = ++deviceAttempt, original = stream;
    let replacement;
    const replaced = [];
    update({ switching: true, error: "" });
    try {
      replacement = await capture(id);
      const track = replacement.getAudioTracks()[0];
      if (!track) throw new Error("No audio track");
      track.enabled = transmitting();
      if (token !== deviceAttempt || stream !== original) return;
      // Peers can arrive during replacement; rescan until every live sender uses the new track.
      while (true) {
        const senders = [...peers.values()].filter(alive).flatMap((peer) => peer.pc.getSenders())
          .filter((sender) => original.getAudioTracks().includes(sender.track) && !replaced.includes(sender));
        if (!senders.length) break;
        for (const sender of senders) {
          await sender.replaceTrack(track);
          replaced.push(sender);
          if (token !== deviceAttempt || stream !== original) return;
        }
      }
      stream = replacement;
      replacement = null;
      deviceId = id;
      for (const old of original.getTracks()) { old.onended = null; old.stop(); }
      track.onended = () => leave("Not in voice", "Microphone disconnected. Check your device and join again.");
      applyAudio();
      update({ deviceId });
    } catch (error) {
      const old = original.getAudioTracks()[0];
      const rollback = await Promise.allSettled(replaced.map((sender) => sender.replaceTrack(old)));
      if (token === deviceAttempt) {
        if (rollback.some((result) => result.status === "rejected")) {
          for (const peer of peers.values()) recover(peer);
        }
        update({ error: error?.name && error.name !== "Error" ? captureError(error) : "Could not switch microphone. The previous microphone is still selected." });
      }
    } finally {
      replacement?.getTracks().forEach((track) => track.stop());
      if (token === deviceAttempt) update({ switching: false });
    }
  }

  async function enableCamera() {
    if (!state.joined || state.cameraPending || state.cameraSwitching || cameraStream) return;
    if (!window.isSecureContext) {
      cameraDesired = false;
      update({ cameraError: "Camera access requires a secure HTTPS connection or localhost." });
      return;
    }
    if (typeof navigator.mediaDevices?.getUserMedia !== "function" || typeof window.RTCPeerConnection !== "function") {
      cameraDesired = false;
      update({ cameraError: "This browser does not support camera calls." });
      return;
    }
    cameraDesired = true;
    const token = ++cameraToken;
    update({ cameraPending: true, cameraError: "" });
    let captured = null;
    let authorized = false;
    const requestConnection = connectionId;
    try {
      captured = await captureInitialCamera();
      if (token !== cameraToken || !state.joined) {
        captured?.getTracks().forEach(stopTrack);
        return;
      }
      const track = captured.getVideoTracks()[0];
      if (!track) throw new Error("No video track");
      openCameraGate();
      let result;
      try {
        result = await request("voice-action", { ...scope, action: "camera-on", connectionId: requestConnection });
      } finally {
        cancelCameraGate();
      }
      if (token !== cameraToken || !state.joined) {
        if (result?.ok && requestConnection && socket?.connected) reportCameraOff(requestConnection);
        captured.getTracks().forEach(stopTrack);
        return;
      }
      if (!result?.ok) {
        captured.getTracks().forEach(stopTrack);
        cameraDesired = false;
        update({ cameraPending: false, cameraError: errors[result?.error] || "Could not enable camera. Check your camera and try again." });
        return;
      }
      authorized = true;
      cameraStream = captured;
      attachCameraHandlers(cameraStream);
      captured = null;
      const settings = cameraStream.getVideoTracks()[0].getSettings?.() || {};
      cameraDeviceId = settings.deviceId || cameraDeviceId;
      cameraFacing = settings.facingMode || "";
      saveCameraPreferences();
      update({
        cameraPending: false, cameraError: "", cameraStream, cameraOn: true,
        cameraDeviceId, cameraFacing, cameraQuality, cameraSwitching: false,
      });
      refresh();
      listDevices();
      await syncCameraToPeers();
      queueNegotiationAll();
    } catch (error) {
      captured?.getTracks().forEach(stopTrack);
      if (authorized && requestConnection && socket?.connected) reportCameraOff(requestConnection);
      if (authorized && cameraStream) releaseLocalCamera();
      if (token === cameraToken) {
        cameraDesired = false;
        await syncCameraToPeers();
        update({
          cameraPending: false, cameraOn: false, cameraStream: null, cameraSwitching: false,
          cameraFacing: "", cameraError: cameraCaptureError(error),
        });
        refresh();
      }
    }
  }

  async function disableCamera() {
    if (!state.joined && !cameraStream && !state.cameraPending) return;
    cameraDesired = false;
    cameraToken++;
    releaseLocalCamera();
    update({ cameraPending: false, cameraOn: false, cameraStream: null, cameraSwitching: false, cameraFacing: "", cameraError: "" });
    refresh();
    if (!state.joined || !connectionId) return;
    const previousConnection = connectionId;
    const result = await request("voice-action", { ...scope, action: "camera-off", connectionId: previousConnection });
    if (result?.error === "rate-limited") {
      cameraOffAttempts = 0;
      scheduleCameraOffRetry(previousConnection);
    }
    await syncCameraToPeers();
    if (result?.ok) queueNegotiationAll();
    refresh();
  }
  function scheduleCameraOffRetry(previousConnection) {
    if (cameraOffRetry) return;
    cameraOffAttempts++;
    if (cameraOffAttempts > 2) return;
    cameraOffRetry = setTimeout(() => {
      cameraOffRetry = null;
      if (!socket?.connected || connectionId !== previousConnection) return;
      request("voice-action", { ...scope, action: "camera-off", connectionId: previousConnection }).then((result) => {
        if (result?.ok) queueNegotiationAll();
        else if (result?.error === "rate-limited") scheduleCameraOffRetry(previousConnection);
      });
    }, 1500 * cameraOffAttempts);
  }

  async function replaceCamera(options = {}) {
    if (!state.joined || state.cameraSwitching) return;
    if (!cameraStream) {
      if (typeof options.deviceId === "string") cameraDeviceId = options.deviceId;
      if (Object.hasOwn(qualities, options.quality)) cameraQuality = options.quality;
      saveCameraPreferences();
      update({ cameraDeviceId, cameraQuality });
      return;
    }
    const token = ++cameraToken;
    const voiceAttempt = attempt;
    const original = cameraStream;
    const oldTrack = original.getVideoTracks()[0];
    const deviceIdOption = typeof options.deviceId === "string" ? options.deviceId : undefined;
    const facingOption = typeof options.facingMode === "string" ? options.facingMode : "";
    const qualityOption = Object.hasOwn(qualities, options.quality) ? options.quality : cameraQuality;
    let replacement = null;
    const replaced = [];
    let committed = false;
    update({ cameraSwitching: true, cameraError: "" });
    const aborted = () => token !== cameraToken || voiceAttempt !== attempt || cameraStream !== original;
    try {
      replacement = await captureCamera({ deviceId: deviceIdOption ?? cameraDeviceId, facingMode: facingOption, quality: qualityOption });
      const track = replacement.getVideoTracks()[0];
      if (!track) throw new Error("No video track");
      if (aborted()) return;
      while (true) {
        const senders = [...peers.values()].filter(alive).flatMap((peer) => peer.pc.getSenders())
          .filter((sender) => sender.track === oldTrack && !replaced.includes(sender));
        if (!senders.length) break;
        for (const sender of senders) {
          if (aborted()) return;
          await sender.replaceTrack(track);
          replaced.push(sender);
          if (aborted()) return;
          await applyVideoEncoding(sender);
        }
      }
      cameraStream = replacement;
      replacement = null;
      committed = true;
      attachCameraHandlers(cameraStream);
      for (const old of original.getTracks()) stopTrack(old);
      for (const sender of [...peers.values()].filter(alive).flatMap((peer) => peer.pc.getSenders()).filter((item) => item.track === track)) await applyVideoEncoding(sender);
      const settings = track.getSettings?.() || {};
      cameraDeviceId = settings.deviceId || deviceIdOption || (facingOption ? "" : cameraDeviceId);
      cameraQuality = qualityOption;
      cameraFacing = settings.facingMode || facingOption || "";
      saveCameraPreferences();
      update({ cameraSwitching: false, cameraError: "", cameraStream, cameraDeviceId, cameraFacing, cameraQuality });
      refresh();
      listDevices();
    } catch (error) {
      if (!aborted()) {
        const rollback = await Promise.allSettled(replaced.map((sender) => sender.replaceTrack(oldTrack)));
        if (rollback.some((result) => result.status === "rejected")) {
          for (const peer of peers.values()) recover(peer);
        }
        update({ cameraSwitching: false, cameraError: cameraCaptureError(error, true) });
      }
    } finally {
      replacement?.getTracks().forEach(stopTrack);
      if (token === cameraToken) update({ cameraSwitching: false });
      if (!committed && aborted()) {
        await syncCameraToPeers();
        refresh();
      } else refresh();
    }
  }
  function selectCamera(deviceIdValue) {
    if (typeof deviceIdValue !== "string") return;
    return replaceCamera({ deviceId: deviceIdValue });
  }
  function setCameraQuality(quality) {
    if (!Object.hasOwn(qualities, quality)) return;
    return replaceCamera({ quality });
  }
  function flipCamera() {
    if (!cameraStream || !["user", "environment"].includes(cameraFacing)) return;
    return replaceCamera({ deviceId: "", facingMode: cameraFacing === "user" ? "environment" : "user" });
  }

  function closePeer(peer) {
    peer.closed = true;
    peer.speaking = false;
    clearTimeout(peer.timer);
    for (const item of peer.queue) item.resolve(undefined);
    peer.queue.length = 0;
    peer.ice.length = 0;
    peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    if (peer.audio) {
      peer.audio.pause();
      peer.audio.srcObject = null;
      peer.audio.remove();
    }
    if (peer.videoTrack) {
      stopTrack(peer.videoTrack);
      peer.videoTrack = null;
      peer.videoStream = null;
    }
  }

  async function recover(peer) {
    if (!alive(peer) || peer.recovering) return;
    peer.recovering = true;
    peer.speaking = false;
    peer.status = "Reconnecting";
    refresh();
    const result = await request("voice-action", { ...scope, action: "recover", connectionId, targetId: peer.connectionId, pairId: peer.pairId });
    if (!alive(peer)) return;
    if (!result?.ok) {
      closePeer(peer);
      peer.status = "Failed";
      refresh();
      update({ error: "Voice connection failed. Leave voice and rejoin to try again." });
    }
  }

  function arm(peer, delay) {
    clearTimeout(peer.timer);
    peer.timer = setTimeout(() => recover(peer), delay);
  }

  async function send(peer, content) {
    if (!alive(peer)) return false;
    const result = await request("voice-signal", { ...scope, connectionId, targetId: peer.connectionId, pairId: peer.pairId, ...content });
    if (!alive(peer)) return false;
    if (!result?.ok) { recover(peer); return false; }
    return true;
  }

  async function play(peer) {
    try {
      await peer.audio.play();
      if (alive(peer)) { peer.blocked = false; refresh(); }
    } catch {
      if (alive(peer)) { peer.blocked = true; refresh(); }
    }
  }

  function setRemoteVideo(peer, track) {
    if (!alive(peer) || track.kind !== "video") return;
    if (peer.videoTrack && peer.videoTrack !== track) stopTrack(peer.videoTrack);
    peer.videoTrack = track;
    peer.videoStream = new MediaStream([track]);
    track.onended = () => {
      if (peer.videoTrack !== track) return;
      peer.videoTrack = null;
      peer.videoStream = null;
      refresh();
    };
    refresh();
  }
  async function flushIce(peer) {
    const { pc } = peer;
    for (const candidate of peer.ice.splice(0)) {
      if (!alive(peer)) return;
      try { await pc.addIceCandidate(candidate); } catch { /* Obsolete candidate from an earlier negotiation. */ }
    }
  }

  function addPeer(info) {
    const pc = new RTCPeerConnection({ iceServers: iceServers.map((entry) => ({ ...entry, urls: Array.isArray(entry.urls) ? [...entry.urls] : entry.urls })) });
    const peer = {
      ...info, camera: info.camera === true, mic: info.mic !== false, pc, queue: [], ice: [], running: false,
      closed: false, status: "Connecting", sentIce: 0, receivedIce: 0, createdAt: Date.now(), connectedAt: 0,
      audio: null, videoTrack: null, videoStream: null, negotiating: false, negotiateNeeded: false, negotiationQueued: false,
    };
    peers.set(info.connectionId, peer);
    for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    if (peer.offerer) {
      const videoTrack = cameraStream?.getVideoTracks?.().find((track) => track.readyState === "live");
      if (videoTrack) pc.addTrack(videoTrack, cameraStream);
      else if (peer.camera) pc.addTransceiver("video", { direction: "recvonly" });
    }
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !alive(peer)) return;
      if (++peer.sentIce > 128 || JSON.stringify(candidate).length > 2048) return recover(peer);
      enqueue(peer, () => send(peer, { type: "ice", candidate: candidate.toJSON() }));
    };
    pc.ontrack = ({ track }) => {
      if (!alive(peer)) return;
      if (track.kind === "audio") {
        if (peer.audio) return;
        const audio = document.createElement("audio");
        audio.dataset.voicePeer = peer.connectionId;
        audio.setAttribute("aria-label", `Voice audio from ${peer.name}`);
        audio.srcObject = new MediaStream([track]);
        peer.audio = audio;
        applyAudio();
        document.body.append(audio);
        play(peer);
      } else if (track.kind === "video") {
        setRemoteVideo(peer, track);
      }
    };
    pc.onconnectionstatechange = () => {
      if (!alive(peer)) return;
      const transport = pc.connectionState;
      if (transport === "connected") {
        clearTimeout(peer.timer);
        peer.status = "Connected";
        if (!peer.connectedAt) peer.connectedAt = Date.now();
      } else if (transport === "disconnected") {
        peer.status = "Reconnecting";
        arm(peer, 6000);
      } else if (transport === "failed") {
        recover(peer);
        return;
      } else peer.status = "Connecting";
      if (transport !== "connected") peer.speaking = false;
      refresh();
    };
    arm(peer, 15000);
    enqueue(peer, () => syncVideoTransceiver(peer));
    if (peer.offerer) queueNegotiation(peer);
  }

  function receivePeers(data) {
    if (!current(data) || !stream || !Number.isSafeInteger(data.sequence) || data.sequence <= sequence ||
      !Array.isArray(data.peers) || data.peers.length > 5 || !data.peers.every((info) =>
        typeof info.connectionId === "string" && typeof info.pairId === "string" && typeof info.name === "string" &&
        typeof info.offerer === "boolean" && (info.camera === undefined || typeof info.camera === "boolean") &&
        (info.mic === undefined || typeof info.mic === "boolean")) ||
      new Set(data.peers.map((peer) => peer.connectionId)).size !== data.peers.length) return;
    sequence = data.sequence;
    update({
      cameraCount: Number.isSafeInteger(data.cameraCount) && data.cameraCount >= 0 ? data.cameraCount : state.cameraCount,
      cameraLimit: Number.isSafeInteger(data.cameraLimit) && data.cameraLimit > 0 && data.cameraLimit <= 8 ? data.cameraLimit : state.cameraLimit,
    });
    for (const [id, peer] of peers) {
      if (data.peers.some((info) => info.connectionId === id && info.pairId === peer.pairId)) continue;
      closePeer(peer);
      peers.delete(id);
    }
    try {
      for (const info of data.peers) {
        const existing = peers.get(info.connectionId);
        if (existing) {
          const cameraChanged = existing.camera !== (info.camera === true);
          existing.name = info.name;
          existing.userId = info.userId;
          existing.camera = info.camera === true;
          existing.mic = info.mic !== false;
          if (cameraChanged) {
            enqueue(existing, () => syncVideoTransceiver(existing));
            if (existing.offerer) queueNegotiation(existing);
          }
        } else addPeer(info);
      }
      refresh();
    } catch { leave("Failed", "Could not start voice connections. Try joining again."); }
  }

  function receiveSignal(data) {
    if (!current(data)) return;
    const peer = peers.get(data.senderId);
    if (!peer || peer.pairId !== data.pairId) return;
    const { pc } = peer;
    if (data.type === "ice") {
      if (++peer.receivedIce > 128 || !data.candidate || JSON.stringify(data.candidate).length > 2048) return recover(peer);
      enqueue(peer, async () => {
        if (!alive(peer)) return;
        if (!pc.remoteDescription || pc.signalingState === "have-local-offer") {
          if (peer.ice.length < 128) peer.ice.push(data.candidate);
          return;
        }
        try { await pc.addIceCandidate(data.candidate); } catch {
          if (peer.ice.length < 128) peer.ice.push(data.candidate);
        }
      });
      return;
    }
    if (!["offer", "answer"].includes(data.type) || typeof data.sdp !== "string" || data.sdp.length > 24576 ||
      (data.type === "offer") === peer.offerer) return;
    enqueue(peer, async () => {
      await waitCameraGate();
      if (!alive(peer)) return;
      if (data.type === "offer") {
        if (pc.signalingState !== "stable") return;
        await syncVideoTransceiver(peer);
        await pc.setRemoteDescription({ type: "offer", sdp: data.sdp });
        if (!alive(peer)) return;
        await flushIce(peer);
        await syncVideoTransceiver(peer);
        for (const sender of pc.getSenders()) if (sender.track?.kind === "video") await applyVideoEncoding(sender);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (alive(peer)) await send(peer, { type: "answer", sdp: pc.localDescription.sdp });
      } else {
        if (pc.signalingState !== "have-local-offer") return;
        await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
        if (!alive(peer)) return;
        await flushIce(peer);
        for (const sender of pc.getSenders()) if (sender.track?.kind === "video") await applyVideoEncoding(sender);
        peer.negotiating = false;
        if (peer.negotiateNeeded) queueNegotiation(peer);
      }
    });
  }

  function ended(data) {
    if (current(data)) leave("Not in voice", "Voice session ended. Join again when ready.");
  }

  function memory() {
    const value = performance.memory;
    return value ? { usedJSHeapBytes: value.usedJSHeapSize, totalJSHeapBytes: value.totalJSHeapSize } : null;
  }

  async function peerDiagnostics(peer) {
    const started = performance.now();
    let report;
    try { report = await peer.pc.getStats(); } catch { return null; }
    if (!alive(peer)) return null;
    const stats = [...report.values()];
    const transport = stats.find((entry) => entry.type === "transport");
    const pairs = stats.filter((entry) => entry.type === "candidate-pair");
    // Prefer the transport's selected pair; fall back to nominated/succeeded traffic only while settling.
    const pair = report.get(transport?.selectedCandidatePairId) ||
      pairs.find((entry) => entry.nominated && entry.state === "succeeded") ||
      pairs.sort((a, b) => (b.bytesReceived || 0) + (b.bytesSent || 0) - (a.bytesSent || 0) - (a.bytesReceived || 0))[0];
    const local = pair ? report.get(pair.localCandidateId) : null;
    const remote = pair ? report.get(pair.remoteCandidateId) : null;
    const inbound = stats.find((entry) => entry.type === "inbound-rtp" && (entry.kind || entry.mediaType) === "audio");
    const outbound = stats.find((entry) => entry.type === "outbound-rtp" && (entry.kind || entry.mediaType) === "audio");
    const inboundVideo = stats.find((entry) => entry.type === "inbound-rtp" && (entry.kind || entry.mediaType) === "video");
    const outboundVideo = stats.find((entry) => entry.type === "outbound-rtp" && (entry.kind || entry.mediaType) === "video");
    const codec = inbound ? report.get(inbound.codecId) : null;
    const videoCodec = inboundVideo ? report.get(inboundVideo.codecId) : null;
    const outboundVideoCodec = outboundVideo ? report.get(outboundVideo.codecId) : null;
    const jitterBufferSeconds = inbound?.jitterBufferEmittedCount > 0 ? inbound.jitterBufferDelay / inbound.jitterBufferEmittedCount : null;
    const rttSeconds = pair?.currentRoundTripTime ?? remote?.roundTripTime ?? null;
    const relayed = local && remote ? local.candidateType === "relay" || remote.candidateType === "relay" : null;
    return {
      connectionId: peer.connectionId,
      userId: peer.userId,
      name: peer.name,
      state: peer.pc.connectionState,
      establishmentMs: peer.connectedAt ? peer.connectedAt - peer.createdAt : null,
      candidatePair: local && remote ? {
        localType: local.candidateType,
        remoteType: remote.candidateType,
        protocol: pair.protocol || local.protocol || remote.protocol,
        relayProtocol: local.relayProtocol || remote.relayProtocol || null,
        relayed,
        direct: !relayed,
      } : null,
      rttMs: Number.isFinite(rttSeconds) ? rttSeconds * 1000 : null,
      inbound: {
        codec: codec?.mimeType || null,
        bytesReceived: inbound?.bytesReceived ?? 0,
        packetsReceived: inbound?.packetsReceived ?? 0,
        packetsLost: inbound?.packetsLost ?? 0,
        fractionLost: inbound?.fractionLost ?? 0,
        jitterMs: inbound?.jitter !== undefined ? inbound.jitter * 1000 : null,
        jitterBufferMs: jitterBufferSeconds !== null ? jitterBufferSeconds * 1000 : null,
        concealedSamples: inbound?.concealedSamples ?? 0,
        totalSamplesReceived: inbound?.totalSamplesReceived ?? 0,
        audioLevel: inbound?.audioLevel ?? null,
      },
      outbound: {
        bytesSent: outbound?.bytesSent ?? 0,
        packetsSent: outbound?.packetsSent ?? 0,
        retransmittedPacketsSent: outbound?.retransmittedPacketsSent ?? 0,
      },
      video: {
        inbound: {
          codec: videoCodec?.mimeType || null,
          bytesReceived: inboundVideo?.bytesReceived ?? 0,
          packetsReceived: inboundVideo?.packetsReceived ?? 0,
          packetsLost: inboundVideo?.packetsLost ?? 0,
          fractionLost: inboundVideo?.fractionLost ?? 0,
          jitterMs: inboundVideo?.jitter !== undefined ? inboundVideo.jitter * 1000 : null,
          framesDecoded: inboundVideo?.framesDecoded ?? 0,
          framesDropped: inboundVideo?.framesDropped ?? 0,
          framesPerSecond: inboundVideo?.framesPerSecond ?? null,
          width: inboundVideo?.frameWidth ?? null,
          height: inboundVideo?.frameHeight ?? null,
          freezeCount: inboundVideo?.freezeCount ?? 0,
          totalFreezesDurationMs: (inboundVideo?.totalFreezesDuration ?? 0) * 1000,
          totalDecodeTimeMs: (inboundVideo?.totalDecodeTime ?? 0) * 1000,
          nackCount: inboundVideo?.nackCount ?? 0,
          pliCount: inboundVideo?.pliCount ?? 0,
        },
        outbound: {
          codec: outboundVideoCodec?.mimeType || null,
          bytesSent: outboundVideo?.bytesSent ?? 0,
          packetsSent: outboundVideo?.packetsSent ?? 0,
          retransmittedPacketsSent: outboundVideo?.retransmittedPacketsSent ?? 0,
          framesEncoded: outboundVideo?.framesEncoded ?? 0,
          framesPerSecond: outboundVideo?.framesPerSecond ?? null,
          width: outboundVideo?.frameWidth ?? null,
          height: outboundVideo?.frameHeight ?? null,
          totalEncodeTimeMs: (outboundVideo?.totalEncodeTime ?? 0) * 1000,
          qualityLimitationReason: outboundVideo?.qualityLimitationReason ?? null,
          nackCount: outboundVideo?.nackCount ?? 0,
        },
      },
      memory: memory(),
      sampleDurationMs: Math.round((performance.now() - started) * 10) / 10,
    };
  }

  async function join() {
    if (!socket?.connected || !scope || state.joined || state.pending) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return update({ error: "Microphone access requires a secure HTTPS connection or localhost." });
    if (!window.RTCPeerConnection) return update({ error: "This browser does not support voice calls." });
    desired = true;
    const token = ++attempt, membership = scope, connection = socket;
    update({ pending: true, error: "", status: "Joining voice" });
    const result = await request("voice-action", { ...membership, action: "join" }, connection);
    if (token !== attempt) {
      if (result?.ok) request("voice-action", { ...membership, action: "leave", connectionId: result.connectionId }, connection);
      return;
    }
    if (!result?.ok) {
      desired = false;
      cameraDesired = false;
      return update({ pending: false, status: "Not in voice", error: errors[result?.error] || "Could not join voice. Wait a moment and try again." });
    }
    iceServers = safeIceServers(result.iceServers);
    connectionId = result.connectionId;
    update({ status: "Waiting for microphone" });
    try {
      const captured = await capture(deviceId);
      if (token !== attempt) { captured.getTracks().forEach((track) => track.stop()); return; }
      stream = captured;
      if (!stream.getAudioTracks().length) throw new Error("No audio track");
      for (const track of stream.getTracks()) track.onended = () => leave("Not in voice", "Microphone disconnected. Check your device and join again.");
      applyAudio();
      startAnalysis(stream);
      attachPtt();
      navigator.mediaDevices.addEventListener("devicechange", listDevices);
      listDevices();
      update({ joined: true, pending: false, status: "Connecting" });
      const ready = await request("voice-action", { ...membership, action: "ready", connectionId });
      if (token !== attempt) return;
      if (!ready?.ok) return leave("Failed", "Voice join expired. Try again.");
      lastMicTransmitting = null;
      publishMicState(true);
      receivePeers({ ...membership, connectionId, cameraCount: state.cameraCount, cameraLimit: state.cameraLimit, ...ready });
      if (cameraDesired) enableCamera();
    } catch (error) {
      if (token === attempt) leave("Not in voice", captureError(error));
    }
  }

  function detachSignaling() {
    socket?.off("voice-peers", receivePeers);
    socket?.off("voice-signal", receiveSignal);
    socket?.off("voice-ended", ended);
  }

  function attachSignaling() {
    socket.on("voice-peers", receivePeers);
    socket.on("voice-signal", receiveSignal);
    socket.on("voice-ended", ended);
  }

  function disconnect() {
    desired = false;
    cameraDesired = false;
    stop("Disconnected");
    detachSignaling();
    socket = scope = null;
  }

  function suspend() {
    const remember = desired;
    const resumeCamera = remember && state.joined && Boolean(cameraStream) && !state.cameraPending;
    stop("Disconnected");
    desired = remember;
    cameraDesired = resumeCamera;
    detachSignaling();
  }

  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => state,
    connect(connection, { roomId, generation }) {
      const resume = desired && scope?.roomId === roomId && scope.generation === generation;
      if (connectionId || stream || peers.size || analysis || state.pending || cameraStream) stop("Not in voice");
      detachSignaling();
      if (!resume) { desired = false; cameraDesired = false; }
      socket = connection;
      scope = { roomId, generation };
      attachSignaling();
      update({
        ...empty, muted, deafened, deviceId, pttEnabled, pttKey, pttHeld: false, localSpeaking: false,
        cameraDeviceId, cameraQuality, status: resume ? "Joining voice" : "Not in voice",
      });
      if (resume) join();
    },
    disconnect, suspend, leave: () => leave(), join,
    toggleMute() {
      muted = !muted;
      if (muted) pttHeld = false;
      savePreferences();
      applyAudio();
    },
    toggleDeafen() {
      deafened = !deafened;
      if (deafened) pttHeld = false;
      savePreferences();
      applyAudio();
    },
    togglePtt() {
      pttEnabled = !pttEnabled;
      pttHeld = false;
      savePreferences();
      applyAudio();
    },
    setPttKey(code) {
      if (!pttKeys.includes(code)) return;
      pttKey = code;
      pttHeld = false;
      savePreferences();
      applyAudio();
    },
    setPttHeld,
    setPeerVolume(userId, volume) {
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) return;
      volumes.set(userId, { ...volumes.get(userId), volume });
      applyAudio();
    },
    togglePeerMute(userId) { const previous = volumes.get(userId); volumes.set(userId, { ...previous, muted: !previous?.muted }); applyAudio(); },
    switchMicrophone,
    enableCamera, disableCamera, selectCamera, setCameraQuality, flipCamera,
    async getDiagnostics() {
      const rows = await Promise.all([...peers.values()].filter(alive).map(peerDiagnostics));
      return rows.filter(Boolean);
    },
    retryPlayback() { for (const peer of peers.values()) if (peer.audio && peer.blocked) play(peer); },
  };
}
