const { registerPeer, leavePeer } = require("./peer");
const { generateRoomCode, isValidRoomId } = require("./roomCode");
const { getPlaybackState } = require("./playback");
const { registerMediaHandler, updateMediaMatches } = require("./mediaMatch");
const { queueReadiness, registerReadinessHandler } = require("./readiness");
const { notifyMembership, registerChatHandler, sendChatHistory, stopTyping } = require("./chat");
const { serverNow } = require("./clock");
const { createRateLimit } = require("./rateLimit");
const { randomUUID } = require("crypto");
const { registerVoiceHandlers, leaveVoice } = require("./voice");
const { parseIceConfig } = require("./ice");
const { registerMediaSourceHandler } = require("./mediaSource");

const maxAccounts = 32;
const maxTabsPerAccount = 4;
const maxAccountRecords = 128;
const recoveryWindow = 120000;

function createRoomManager(io, { limitRoomCreation, limitRoomJoin }, { ice = parseIceConfig({}) } = {}) {
  const rooms = {};
  const limitManagement = createRateLimit(10, 10000);

  function changeHost(roomId, room, userId) {
    const snapshot = getPlaybackState(room.state, roomId, room.generation);
    room.hostUserId = userId;
    room.state.currentTime = snapshot.currentTime;
    room.state.updatedAt = snapshot.updatedAt;
    room.state.hostEpoch++;
    room.state.revision++;
    room.sourceMedia.clear();
    const { hostEpoch } = room.state;
    for (const [socketId, memberId] of Object.entries(room.users)) {
      io.to(socketId).emit("host-info", { isHost: memberId === userId, hostEpoch, generation: room.generation, roomId });
    }
    io.to(roomId).emit("sync-video", getPlaybackState(room.state, roomId, room.generation, snapshot.updatedAt));
    updateMediaMatches(io, roomId, room);
    queueReadiness(io, roomId, room);
    console.log(`[host-changed] room ${roomId} → new host ${userId}`);
  }

  function forgetRecovery(room, userId) {
    const entry = room.recovery.get(userId);
    if (!entry) return;
    clearTimeout(entry.timer);
    room.recovery.delete(userId);
  }

  function handleLeave(socket, roomId, disconnected = false) {
    const userId = socket.user.id;
    const room = rooms[roomId];
    if (!room || room.users[socket.id] !== userId) return;

    const name = room.names[socket.id];
    leaveVoice(io, roomId, room, socket.id);
    if (disconnected && room.peer?.provider === socket.id) {
      room.peer.recovery = { key: socket.data.sessionKey, until: Date.now() + 15000 };
    }
    leavePeer(io, room, socket.id);
    delete room.users[socket.id];
    delete room.names[socket.id];
    delete room.commandSequences[socket.id];
    room.media.delete(socket.id);
    room.sourceMedia.delete(socket.id);
    socket.leave(roomId);
    if (socket.data.roomId === roomId) delete socket.data.roomId;
    stopTyping(io, roomId, room, socket.id);

    const remaining = Object.entries(room.users);
    if (remaining.length === 0) {
      clearTimeout(room.readinessTimer);
      for (const id of room.recovery.keys()) forgetRecovery(room, id);
      delete rooms[roomId];
      console.log(`[room-deleted] ${roomId} — empty`);
      return;
    }

    const lastTab = !remaining.some(([, id]) => id === userId);
    if (lastTab) {
      if (disconnected && !room.removed.has(userId)) {
        const timer = setTimeout(() => {
          room.recovery.delete(userId);
          queueReadiness(io, roomId, room);
        }, recoveryWindow);
        timer.unref();
        room.recovery.set(userId, { name, timer, expiresAt: Date.now() + recoveryWindow });
      }
      notifyMembership(io, roomId, room, userId, name, "leave");
      if (room.hostUserId === userId) return changeHost(roomId, room, remaining[0][1]);
    }
    if (room.mediaHost === socket.id) updateMediaMatches(io, roomId, room);
    queueReadiness(io, roomId, room);
  }

  function leaveAllRooms(socket) {
    handleLeave(socket, socket.data.roomId, true);
  }

  function enterRoom(socket, roomId) {
    if (socket.data.roomId === roomId) return;
    handleLeave(socket, socket.data.roomId);
    const userId = socket.user.id;
    for (const id in rooms) {
      const room = rooms[id];
      if (!room.recovery.has(userId)) continue;
      forgetRecovery(room, userId);
      if (id !== roomId) queueReadiness(io, id, room);
    }
    socket.join(roomId);
    socket.data.roomId = roomId;
  }

  function registerRoomHandlers(socket) {
    const { id: userId, username } = socket.user;
    const name = typeof username === "string" && username ? username.slice(0, 64) : "Participant";
    registerMediaHandler(socket, rooms, io);
    registerReadinessHandler(socket, rooms, io);
    registerMediaSourceHandler(socket, rooms, io);
    registerPeer(socket, rooms, io, ice);
    registerChatHandler(socket, rooms, io);
    registerVoiceHandlers(socket, rooms, io, ice);

    socket.on("room-action", (...args) => {
      const acknowledge = args.pop();
      if (typeof acknowledge !== "function") return;
      const reject = (error) => acknowledge({ ok: false, error });
      if (limitManagement(userId)) return reject("rate-limited");
      const [payload] = args;
      if (args.length !== 1 || !payload || typeof payload !== "object" || Array.isArray(payload)) return reject("invalid-action");
      const { roomId, generation, hostEpoch, action, targetId } = payload;
      const targeted = action === "transfer" || action === "remove";
      if (!isValidRoomId(roomId) || typeof generation !== "string" || !Number.isSafeInteger(hostEpoch) || hostEpoch < 0 ||
        (!targeted && action !== "lock" && action !== "unlock") || Object.keys(payload).length !== (targeted ? 5 : 4) ||
        (targeted && !(Number.isSafeInteger(targetId) && targetId > 0 || typeof targetId === "string" && targetId.trim()))) {
        return reject("invalid-action");
      }
      const room = rooms[roomId];
      if (!room || room.generation !== generation || socket.data.roomId !== roomId || !socket.rooms.has(roomId) ||
        room.users[socket.id] !== userId) return reject("wrong-room");
      if (room.state.hostEpoch !== hostEpoch) return reject("stale-epoch");
      if (room.hostUserId !== userId) return reject("not-host");
      if (room.limitActions(roomId)) return reject("rate-limited");

      if (!targeted) {
        room.locked = action === "lock";
        queueReadiness(io, roomId, room);
      } else {
        if (targetId === userId) return reject("invalid-target");
        const tabs = Object.keys(room.users).filter((id) => room.users[id] === targetId).map((id) => io.sockets.sockets.get(id));
        if (!tabs.length || !tabs.every((tab) => tab?.connected && tab.user.id === targetId &&
          tab.data.roomId === roomId && tab.rooms.has(roomId))) return reject("invalid-target");
        if (action === "transfer") changeHost(roomId, room, targetId);
        else {
          room.removed.add(targetId);
          forgetRecovery(room, targetId);
          room.typingSignals = room.typingSignals.filter((signal) => signal.userId !== targetId);
          room.chat.actions = room.chat.actions.filter((entry) => entry.userId !== targetId);
          for (const tab of tabs) {
            handleLeave(tab, roomId);
            tab.emit("room-removed", { roomId, generation, message: "The host removed you from this room." });
          }
        }
      }
      acknowledge({ ok: true, hostEpoch: room.state.hostEpoch, locked: room.locked });
    });

    socket.on("create-room", () => {
      if (limitRoomCreation(userId)) {
        socket.emit("room-error", { message: "Too many room creations. Please try again later." });
        return;
      }
      console.log("CREATE ROOM EVENT RECEIVED");
      const roomId = generateRoomCode(rooms);
      console.log("GENERATED ROOM:", roomId);
      enterRoom(socket, roomId);

      rooms[roomId] = {
        hostUserId: userId,
        locked: false,
        removed: new Set(),
        recovery: new Map(),
        limitActions: createRateLimit(30, 10000),
        users: { [socket.id]: userId },
        names: { [socket.id]: name },
        chat: { messages: [], bytes: 2, sequence: 0, evictedThrough: 0, fingerprints: new Map(), actions: [] },
        typing: new Map(),
        typingSignals: [],
        readinessSequence: 0,
        generation: randomUUID(),
        commandSequences: {},
        media: new Map(),
        mediaSequence: 0,
        sourceMedia: new Map(),
        mediaSource: { revision: 0, source: { kind: "local" }, updatedAt: serverNow() },
        state: { currentTime: 0, isPlaying: false, playbackRate: 1, updatedAt: serverNow(), revision: 0, hostEpoch: 0, sourceRevision: 0 },
      };

      socket.emit("host-info", { isHost: true, hostEpoch: 0, generation: rooms[roomId].generation, roomId });
      socket.emit("sync-video", getPlaybackState(rooms[roomId].state, roomId, rooms[roomId].generation));
      socket.emit("room-created", { roomId, generation: rooms[roomId].generation, hostEpoch: 0 });
      socket.emit("media-source", {
        roomId, generation: rooms[roomId].generation, hostEpoch: 0,
        revision: rooms[roomId].mediaSource.revision, source: rooms[roomId].mediaSource.source,
        updatedAt: rooms[roomId].mediaSource.updatedAt,
      });
      sendChatHistory(socket, roomId, rooms[roomId]);
      notifyMembership(io, roomId, rooms[roomId], userId, name, "join");
      queueReadiness(io, roomId, rooms[roomId]);
    });

    socket.on("join-room", (payload) => {
      if (limitRoomJoin(userId)) {
        socket.emit("room-error", { message: "Too many join attempts. Please try again later." });
        return;
      }
      const { roomId } = payload || {};
      if (!isValidRoomId(roomId)) {
        socket.emit("room-error", { message: "Invalid room code" });
        return;
      }
      const room = rooms[roomId];
      if (!room) {
        socket.emit("room-error", { message: "Room does not exist" });
        return;
      }

      if (room.removed.has(userId)) return socket.emit("room-error", { message: "The host removed you from this room." });
      const members = Object.values(room.users);
      const firstTab = !members.includes(userId);
      if (room.recovery.get(userId)?.expiresAt <= Date.now()) {
        forgetRecovery(room, userId);
        queueReadiness(io, roomId, room);
      }
      if (firstTab && !room.recovery.has(userId)) {
        if (room.locked) return socket.emit("room-error", { message: "This room is locked." });
        const accounts = new Set(members).size + room.recovery.size;
        if (accounts >= maxAccounts || accounts + room.removed.size >= maxAccountRecords) {
          return socket.emit("room-error", { message: "This room is full." });
        }
      }
      if (socket.data.roomId !== roomId && members.filter((id) => id === userId).length >= maxTabsPerAccount) {
        return socket.emit("room-error", { message: "Too many tabs open in this room." });
      }
      enterRoom(socket, roomId);
      room.users[socket.id] = userId;
      room.names[socket.id] = name;

      const isHost = room.hostUserId === userId;
      socket.emit("host-info", { isHost, hostEpoch: room.state.hostEpoch, generation: room.generation, roomId });

      socket.emit("sync-video", getPlaybackState(room.state, roomId, room.generation));
      socket.emit("room-created", { roomId, generation: room.generation, hostEpoch: room.state.hostEpoch });
      socket.emit("media-source", {
        roomId, generation: room.generation, hostEpoch: room.state.hostEpoch,
        revision: room.mediaSource.revision, source: room.mediaSource.source,
        updatedAt: room.mediaSource.updatedAt,
      });
      sendChatHistory(socket, roomId, room);
      if (firstTab) notifyMembership(io, roomId, room, userId, name, "join");
      // A new tab needs the roster even if its account is already represented.
      room.lastReadiness = null;
      queueReadiness(io, roomId, room);
      console.log(`[join-room] ${username} joined room ${roomId}`);
    });

    socket.on("leave-room", (payload) => {
      const { roomId } = payload || {};
      if (!isValidRoomId(roomId)) return;
      const room = rooms[roomId];
      if (room?.recovery.has(userId)) {
        forgetRecovery(room, userId);
        queueReadiness(io, roomId, room);
      }
      handleLeave(socket, roomId);
    });
  }

  return { rooms, registerRoomHandlers, leaveAllRooms };
}

module.exports = { createRoomManager };
