const { randomUUID } = require("crypto");
const { createRateLimit } = require("./rateLimit");
const { isValidRoomId } = require("./roomCode");
const { buildIceServers } = require("./ice");

const limitActions = createRateLimit(20, 10000);
const limitSignals = createRateLimit(160, 10000);
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const identity = (value) => typeof value === "string" && value.length <= 64 && value.length > 0;

function voiceState(room) {
  return room.voice ||= { members: new Map(), pairs: new Map(), sequence: 0 };
}

function peers(room, member) {
  const voice = voiceState(room);
  return [...voice.pairs.values()].filter((pair) => pair.a === member || pair.b === member).map((pair) => {
    const remote = pair.a === member ? pair.b : pair.a;
    return { connectionId: remote.id, userId: remote.userId, name: remote.name, pairId: pair.id, offerer: pair.a === member };
  });
}

function publishVoice(io, roomId, room) {
  const voice = voiceState(room);
  voice.sequence++;
  for (const member of voice.members.values()) {
    io.to(member.socketId).emit("voice-peers", { roomId, generation: room.generation, connectionId: member.id,
      sequence: voice.sequence, peers: peers(room, member) });
  }
}

function leaveVoice(io, roomId, room, socketId) {
  const voice = room.voice;
  const member = voice?.members.get(socketId);
  if (!member) return;
  clearTimeout(member.timer);
  voice.members.delete(socketId);
  for (const [id, pair] of voice.pairs) if (pair.a === member || pair.b === member) voice.pairs.delete(id);
  io.to(socketId).emit("voice-ended", { roomId, generation: room.generation, connectionId: member.id });
  publishVoice(io, roomId, room);
}

function newPair(voice, a, b, attempts = 0) {
  const pair = { id: randomUUID(), a, b, attempts, offered: false, answered: false, ice: new Map(), createdAt: Date.now() };
  voice.pairs.set(pair.id, pair);
  return pair;
}

function registerVoiceHandlers(socket, rooms, io, ice) {
  const userId = socket.user.id;
  function scope(payload) {
    if (!object(payload) || !isValidRoomId(payload.roomId) || !identity(payload.generation)) return null;
    const room = rooms[payload.roomId];
    return room && room.generation === payload.generation && socket.data.roomId === payload.roomId &&
      socket.rooms.has(payload.roomId) && room.users[socket.id] === userId ? room : null;
  }

  socket.on("voice-action", (payload, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    const reject = (error) => acknowledge({ ok: false, error });
    const room = scope(payload);
    if (!room) return reject("wrong-room");
    if (limitActions(userId)) return reject("rate-limited");
    const { action, connectionId, targetId, pairId, roomId } = payload;
    if (!["join", "ready", "leave", "discover", "recover"].includes(action) ||
      Object.keys(payload).length !== (action === "join" ? 3 : action === "recover" ? 6 : 4)) return reject("invalid-action");
    const voice = voiceState(room);
    let member = voice.members.get(socket.id);
    if (action === "join") {
      if (member || Object.values(rooms).some((entry) => entry.voice &&
        [...entry.voice.members.values()].some((owner) => owner.userId === userId))) return reject("already-owned");
      if (voice.members.size >= 6) return reject("voice-full");
      member = { id: randomUUID(), socketId: socket.id, userId, name: room.names[socket.id], ready: false };
      voice.members.set(socket.id, member);
      member.timer = setTimeout(() => leaveVoice(io, roomId, room, socket.id), 45000);
      member.timer.unref();
      return acknowledge({ ok: true, connectionId: member.id, iceServers: buildIceServers(ice, userId) });
    }
    if (!member || member.id !== connectionId) return reject("stale-connection");
    if (action === "leave") {
      leaveVoice(io, roomId, room, socket.id);
      return acknowledge({ ok: true });
    }
    if (action === "ready" && !member.ready) {
      member.ready = true;
      clearTimeout(member.timer);
      for (const remote of voice.members.values()) if (remote !== member && remote.ready) newPair(voice, remote, member);
      publishVoice(io, roomId, room);
    }
    if (!member.ready) return reject("not-ready");
    if (action === "recover") {
      const pair = voice.pairs.get(pairId);
      if (!pair || !(pair.a === member && pair.b.id === targetId || pair.b === member && pair.a.id === targetId)) return reject("stale-pair");
      if (pair.attempts >= 2) return reject("recovery-limit");
      if (Date.now() - pair.createdAt < 2000) return reject("rate-limited");
      voice.pairs.delete(pair.id);
      newPair(voice, pair.a, pair.b, pair.attempts + 1);
      publishVoice(io, roomId, room);
    }
    acknowledge({ ok: true, sequence: voice.sequence, peers: peers(room, member) });
  });

  socket.on("voice-signal", (payload, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    const reject = (error) => acknowledge({ ok: false, error });
    const room = scope(payload);
    if (!room) return reject("wrong-room");
    if (limitSignals(userId)) return reject("rate-limited");
    const { connectionId, pairId, targetId, type, sdp, candidate, roomId, generation } = payload;
    if (Object.keys(payload).length !== 7 || !identity(connectionId) || !identity(pairId) || !identity(targetId) ||
      !["offer", "answer", "ice"].includes(type)) return reject("invalid-signal");
    if (Buffer.byteLength(JSON.stringify(payload)) > 30 * 1024) return reject("invalid-signal");
    if (type !== "ice" ? typeof sdp !== "string" || !sdp.startsWith("v=0") || Buffer.byteLength(sdp) > 24576 || /(?:^|[\r\n])m=(?!audio\s)/.test(sdp) :
      !object(candidate) || Object.keys(candidate).some((key) => !["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"].includes(key)) ||
      typeof candidate.candidate !== "string" || Buffer.byteLength(JSON.stringify(candidate)) > 2048 ||
      !(candidate.sdpMid === null || typeof candidate.sdpMid === "string" && candidate.sdpMid.length <= 64) ||
      !(candidate.sdpMLineIndex === null || Number.isInteger(candidate.sdpMLineIndex) && candidate.sdpMLineIndex >= 0 && candidate.sdpMLineIndex < 8) ||
      !(candidate.usernameFragment == null || typeof candidate.usernameFragment === "string" && candidate.usernameFragment.length <= 256)) return reject("invalid-signal");
    const voice = voiceState(room);
    const member = voice.members.get(socket.id);
    if (!member?.ready || member.id !== connectionId) return reject("stale-connection");
    const pair = voice.pairs.get(pairId);
    if (!pair || !(pair.a === member && pair.b.id === targetId || pair.b === member && pair.a.id === targetId)) return reject("stale-pair");
    const remote = pair.a === member ? pair.b : pair.a;
    const target = io.sockets.sockets.get(remote.socketId);
    if (!target?.connected || voice.members.get(remote.socketId) !== remote || room.users[remote.socketId] !== remote.userId ||
      target.data.roomId !== roomId || !target.rooms.has(roomId)) return reject("stale-pair");
    if (type === "offer") {
      if (pair.a !== member) return reject("not-offerer");
      if (pair.offered) return reject("duplicate-signal");
      pair.offered = true;
    } else if (type === "answer") {
      if (pair.b !== member || !pair.offered) return reject("unexpected-answer");
      if (pair.answered) return reject("duplicate-signal");
      pair.answered = true;
    } else {
      const count = pair.ice.get(member.id) || 0;
      if (count >= 64) return reject("signal-limit");
      pair.ice.set(member.id, count + 1);
    }
    target.emit("voice-signal", { roomId, generation, connectionId: remote.id, senderId: member.id, pairId, type,
      ...(type === "ice" ? { candidate } : { sdp }) });
    acknowledge({ ok: true });
  });
}

module.exports = { registerVoiceHandlers, leaveVoice };
