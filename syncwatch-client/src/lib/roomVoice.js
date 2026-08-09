const pttKeys = ["KeyV", "KeyB", "KeyT", "KeyG"];
const prefKey = "syncwatch-voice-preferences";
const empty = { joined: false, pending: false, status: "Not in voice", error: "", peers: [], blocked: false, muted: false, deafened: false, devices: [], deviceId: "", switching: false, localSpeaking: false, pttEnabled: false, pttKey: "KeyV", pttHeld: false };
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
const errors = {
  "already-owned": "Voice is already open in another tab. Leave voice there before joining here.",
  "voice-full": "Voice is full (6 accounts). Try again after someone leaves.",
  "rate-limited": "Too many voice requests. Wait a moment and try again.",
};

function captureError(error) {
  if (error?.name === "NotAllowedError" || error?.name === "SecurityError") return "Microphone permission denied. Allow microphone access in your browser and try again.";
  if (error?.name === "NotFoundError") return "No microphone found. Connect a microphone and try again.";
  if (error?.name === "NotReadableError" || error?.name === "AbortError") return "Microphone is busy or unavailable. Close other microphone apps and try again.";
  return "Could not capture microphone audio. Check your microphone and try again.";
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
  let muted = preferences.muted, deafened = preferences.deafened;
  let pttEnabled = preferences.pttEnabled, pttKey = preferences.pttKey, pttHeld = false;
  let localSpeaking = false;
  let deviceId = "";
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
  const transmitting = () => !muted && !deafened && (!pttEnabled || pttHeld);

  function refresh() {
    const rows = [...peers.values()].map((peer) => ({ name: peer.name, userId: peer.userId, connectionId: peer.connectionId, status: peer.status,
      speaking: peer.speaking === true, volume: volumes.get(peer.userId)?.volume ?? 1, locallyMuted: volumes.get(peer.userId)?.muted ?? false }));
    const status = rows.some((peer) => peer.status === "Failed") ? "Failed" :
      rows.some((peer) => peer.status === "Reconnecting") ? "Reconnecting" :
        rows.some((peer) => peer.status !== "Connected") ? "Connecting" : rows.length ? "Connected" : "Waiting for others";
    update({ peers: rows, status, blocked: [...peers.values()].some((peer) => peer.blocked),
      muted, deafened, pttEnabled, pttKey, pttHeld, localSpeaking });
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

  function closePeer(peer) {
    peer.closed = true;
    peer.speaking = false;
    clearTimeout(peer.timer);
    peer.queue.length = 0;
    peer.ice.length = 0;
    peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    if (peer.audio) {
      peer.audio.pause();
      peer.audio.srcObject = null;
      peer.audio.remove();
    }
  }

  function stop(message = "Not in voice", error = "") {
    attempt++;
    deviceAttempt++;
    detachPtt();
    stopAnalysis();
    pttHeld = false;
    localSpeaking = false;
    const previous = connectionId;
    connectionId = null;
    iceServers = [];
    sequence = -1;
    for (const peer of peers.values()) closePeer(peer);
    peers.clear();
    stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    stream = null;
    if (previous && socket?.connected) request("voice-action", { ...scope, action: "leave", connectionId: previous });
    navigator.mediaDevices?.removeEventListener("devicechange", listDevices);
    update({ ...empty, muted, deafened, deviceId, pttEnabled, pttKey, pttHeld: false, localSpeaking: false, status: message, error });
  }

  function leave(message = "Not in voice", error = "") {
    desired = false;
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
    refresh();
  }

  async function listDevices() {
    const token = attempt;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (token === attempt && stream) update({ devices: devices.filter((device) => device.kind === "audioinput") });
    } catch { if (token === attempt && stream) update({ error: "Could not list microphones. Check browser device permissions." }); }
  }

  function capture(id) {
    const supported = navigator.mediaDevices.getSupportedConstraints?.() || {};
    const audio = {};
    for (const key of ["echoCancellation", "noiseSuppression", "autoGainControl"]) if (supported[key]) audio[key] = true;
    if (id) audio.deviceId = { exact: id };
    return navigator.mediaDevices.getUserMedia({ audio, video: false });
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
          // Recreate inconsistent transports while retaining the working microphone.
          for (const peer of peers.values()) recover(peer);
        }
        update({ error: error?.name && error.name !== "Error" ? captureError(error) : "Could not switch microphone. The previous microphone is still selected." });
      }
    } finally {
      replacement?.getTracks().forEach((track) => track.stop());
      if (token === deviceAttempt) update({ switching: false });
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

  function enqueue(peer, task) {
    if (!alive(peer)) return;
    if (peer.queue.length >= 80) return recover(peer);
    peer.queue.push(task);
    if (peer.running) return;
    peer.running = true;
    (async () => {
      try {
        while (alive(peer) && peer.queue.length) await peer.queue.shift()();
      } catch {
        if (alive(peer)) recover(peer);
      } finally { peer.running = false; }
    })();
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

  function addPeer(info) {
    const pc = new RTCPeerConnection({ iceServers: iceServers.map((entry) => ({ ...entry, urls: Array.isArray(entry.urls) ? [...entry.urls] : entry.urls })) });
    const peer = { ...info, pc, queue: [], ice: [], running: false, closed: false, status: "Connecting", sentIce: 0, receivedIce: 0, createdAt: Date.now(), connectedAt: 0 };
    peers.set(info.connectionId, peer);
    for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !alive(peer)) return;
      if (++peer.sentIce > 64 || JSON.stringify(candidate).length > 2048) return recover(peer);
      enqueue(peer, () => send(peer, { type: "ice", candidate: candidate.toJSON() }));
    };
    pc.ontrack = ({ track }) => {
      if (!alive(peer) || track.kind !== "audio" || peer.audio) return;
      const audio = document.createElement("audio");
      audio.dataset.voicePeer = peer.connectionId;
      audio.setAttribute("aria-label", `Voice audio from ${peer.name}`);
      audio.srcObject = new MediaStream([track]);
      peer.audio = audio;
      applyAudio();
      document.body.append(audio);
      play(peer);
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
    if (peer.offerer) enqueue(peer, async () => {
      await pc.setLocalDescription(await pc.createOffer());
      if (alive(peer)) await send(peer, { type: "offer", sdp: pc.localDescription.sdp });
    });
  }

  function receivePeers(data) {
    if (!current(data) || !stream || !Number.isSafeInteger(data.sequence) || data.sequence <= sequence ||
      !Array.isArray(data.peers) || data.peers.length > 5 || !data.peers.every((info) =>
        typeof info.connectionId === "string" && typeof info.pairId === "string" && typeof info.name === "string" && typeof info.offerer === "boolean") ||
      new Set(data.peers.map((peer) => peer.connectionId)).size !== data.peers.length) return;
    sequence = data.sequence;
    for (const [id, peer] of peers) {
      if (data.peers.some((info) => info.connectionId === id && info.pairId === peer.pairId)) continue;
      closePeer(peer);
      peers.delete(id);
    }
    try {
      for (const info of data.peers) if (!peers.has(info.connectionId)) addPeer(info);
      refresh();
    } catch { leave("Failed", "Could not start voice connections. Try joining again."); }
  }

  function receiveSignal(data) {
    if (!current(data)) return;
    const peer = peers.get(data.senderId);
    if (!peer || peer.pairId !== data.pairId) return;
    const { pc } = peer;
    if (data.type === "ice") {
      if (++peer.receivedIce > 64 || !data.candidate || JSON.stringify(data.candidate).length > 2048) return recover(peer);
      enqueue(peer, async () => {
        if (!pc.remoteDescription) peer.ice.push(data.candidate);
        else await pc.addIceCandidate(data.candidate);
      });
      return;
    }
    if (!["offer", "answer"].includes(data.type) || typeof data.sdp !== "string" || data.sdp.length > 24576 ||
      (data.type === "offer") === peer.offerer || peer.descriptionReceived) return;
    peer.descriptionReceived = true;
    enqueue(peer, async () => {
      await pc.setRemoteDescription({ type: data.type, sdp: data.sdp });
      if (!alive(peer)) return;
      for (const candidate of peer.ice.splice(0)) {
        if (!alive(peer)) return;
        await pc.addIceCandidate(candidate);
      }
      if (data.type === "offer" && alive(peer)) {
        await pc.setLocalDescription(await pc.createAnswer());
        if (alive(peer)) await send(peer, { type: "answer", sdp: pc.localDescription.sdp });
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
    const codec = inbound ? report.get(inbound.codecId) : null;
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
      receivePeers({ ...membership, connectionId, ...ready });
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
    stop("Disconnected");
    detachSignaling();
    socket = scope = null;
  }

  function suspend() {
    const remember = desired;
    stop("Disconnected");
    desired = remember;
    detachSignaling();
  }

  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => state,
    connect(connection, { roomId, generation }) {
      const resume = desired && scope?.roomId === roomId && scope.generation === generation;
      if (connectionId || stream || peers.size || analysis || state.pending) stop("Not in voice");
      detachSignaling();
      if (!resume) desired = false;
      socket = connection;
      scope = { roomId, generation };
      attachSignaling();
      update({ ...empty, muted, deafened, deviceId, pttEnabled, pttKey, pttHeld: false, localSpeaking: false, status: resume ? "Joining voice" : "Not in voice" });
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
    async getDiagnostics() {
      const rows = await Promise.all([...peers.values()].filter(alive).map(peerDiagnostics));
      return rows.filter(Boolean);
    },
    retryPlayback() { for (const peer of peers.values()) if (peer.audio && peer.blocked) play(peer); },
  };
}
