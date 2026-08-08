const empty = { joined: false, pending: false, status: "Not in voice", error: "", peers: [], blocked: false, muted: false, deafened: false, devices: [], deviceId: "", switching: false };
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

export function createRoomVoice() {
  let socket, scope, connectionId, stream;
  let attempt = 0;
  let sequence = -1;
  let deviceAttempt = 0;
  let muted = false, deafened = false, deviceId = "";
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

  function refresh() {
    const rows = [...peers.values()].map((peer) => ({ name: peer.name, userId: peer.userId, connectionId: peer.connectionId, status: peer.status,
      volume: volumes.get(peer.userId)?.volume ?? 1, locallyMuted: volumes.get(peer.userId)?.muted ?? false }));
    const status = rows.some((peer) => peer.status === "Failed") ? "Failed" :
      rows.some((peer) => peer.status === "Reconnecting") ? "Reconnecting" :
        rows.some((peer) => peer.status !== "Connected") ? "Connecting" : rows.length ? "Connected" : "Waiting for others";
    update({ peers: rows, status, blocked: [...peers.values()].some((peer) => peer.blocked) });
  }

  function closePeer(peer) {
    peer.closed = true;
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

  function leave(message = "Not in voice", error = "") {
    attempt++;
    deviceAttempt++;
    const previous = connectionId;
    connectionId = null;
    sequence = -1;
    for (const peer of peers.values()) closePeer(peer);
    peers.clear();
    stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    stream = null;
    if (previous && socket?.connected) request("voice-action", { ...scope, action: "leave", connectionId: previous });
    navigator.mediaDevices?.removeEventListener("devicechange", listDevices);
    update({ ...empty, muted, deafened, deviceId, status: message, error });
  }

  function applyAudio() {
    for (const track of stream?.getAudioTracks() || []) track.enabled = !muted && !deafened;
    for (const peer of peers.values()) if (peer.audio) {
      const preference = volumes.get(peer.userId);
      peer.audio.muted = deafened || Boolean(preference?.muted);
      peer.audio.volume = preference?.volume ?? 1;
    }
    update({ muted, deafened });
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
      track.enabled = !muted && !deafened;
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
    // shortcut: STUN cannot cross every NAT; add authenticated TURN when relay infrastructure is available.
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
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
    const token = ++attempt, membership = scope, connection = socket;
    update({ pending: true, error: "", status: "Joining voice" });
    const result = await request("voice-action", { ...membership, action: "join" }, connection);
    if (token !== attempt) {
      if (result?.ok) request("voice-action", { ...membership, action: "leave", connectionId: result.connectionId }, connection);
      return;
    }
    if (!result?.ok) return update({ pending: false, status: "Not in voice", error: errors[result?.error] || "Could not join voice. Wait a moment and try again." });
    connectionId = result.connectionId;
    update({ status: "Waiting for microphone" });
    try {
      const captured = await capture(deviceId);
      if (token !== attempt) { captured.getTracks().forEach((track) => track.stop()); return; }
      stream = captured;
      if (!stream.getAudioTracks().length) throw new Error("No audio track");
      for (const track of stream.getTracks()) track.onended = () => leave("Not in voice", "Microphone disconnected. Check your device and join again.");
      applyAudio();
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

  function disconnect() {
    leave("Disconnected");
    socket?.off("voice-peers", receivePeers);
    socket?.off("voice-signal", receiveSignal);
    socket?.off("voice-ended", ended);
    socket = scope = null;
  }

  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => state,
    connect(connection, { roomId, generation }) {
      disconnect();
      socket = connection;
      scope = { roomId, generation };
      socket.on("voice-peers", receivePeers);
      socket.on("voice-signal", receiveSignal);
      socket.on("voice-ended", ended);
      update({ ...empty, muted, deafened, deviceId });
    },
    disconnect, leave: () => leave(), join,
    toggleMute() { muted = !muted; applyAudio(); },
    toggleDeafen() { deafened = !deafened; applyAudio(); },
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
