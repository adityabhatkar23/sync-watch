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
const { retentions } = require("./savedRooms");
const { reportDatabaseError } = require("./db");

const maxAccounts = 32;
const maxTabsPerAccount = 4;
const maxAccountRecords = 128;
const recoveryWindow = 120000;

function createRoomManager(io, { limitRoomCreation, limitRoomJoin }, { ice = parseIceConfig({}), savedRooms } = {}) {
  const rooms = {};
  const limitManagement = createRateLimit(10, 10000);
  const pending = new Map();
  const dirty = new Set();
  const unavailable = "Saved rooms are temporarily unavailable.";
  let maintenanceTimer;
  const maintenanceInterval = 15000;
  let backgroundRunning = false;
  let retryAt = 0;
  let retryDelay = maintenanceInterval;

  function serialize(code, operation) {
    const result = (pending.get(code) || Promise.resolve()).catch(() => {}).then(operation);
    pending.set(code, result);
    const clear = () => {
      if (pending.get(code) === result) pending.delete(code);
    };
    result.then(clear, clear);
    return result;
  }

  function snapshot(roomId, room) {
    let source = room.mediaSource.source;
    if (["url", "hls"].includes(source.kind)) {
      const url = source.url && new URL(source.url);
      if (!room.retainUrls || !url || url.protocol !== "https:" || url.search || url.username || url.password) {
        source = { kind: source.kind, unavailable: true };
      }
    }
    if (source.kind === "peer") source = { kind: "peer", name: source.name, size: source.size };
    const { currentTime, playbackRate } = getPlaybackState(room.state, roomId, room.generation);
    const movie = room.movie?.sample?.startsWith("v1:")
      ? { sample: room.movie.sample, duration: room.movie.duration } : undefined;
    return { source, currentTime, playbackRate, movie, locked: room.locked,
      allowed: [...room.allowed], removed: [...room.removed], retainUrls: room.retainUrls };
  }

  function checkpoint(code, room, at = new Date()) {
    const state = snapshot(code, room);
    const visitors = [...room.visitors];
    return savedRooms.checkpoint(room.saved.id, state, visitors, at);
  }

  function report(error) {
    reportDatabaseError("saved-rooms", error);
  }

  async function runBackground(operation) {
    if (backgroundRunning || Date.now() < retryAt) return;
    backgroundRunning = true;
    try {
      await operation();
      retryDelay = maintenanceInterval;
    } catch (error) {
      retryDelay = Math.min(2 * retryDelay, 120000);
      retryAt = Date.now() + retryDelay;
      report(error);
    } finally {
      backgroundRunning = false;
    }
  }

  async function checkpointIfLive(operation) {
    try {
      await operation();
    } catch (error) {
      if (error.code !== "SAVED_ROOM_EXPIRED") throw error;
    }
  }

  function queueCheckpoint(code, room) {
    if (!room.saved || room.checkpointTimer) return;
    room.checkpointTimer = setTimeout(() => {
      room.checkpointTimer = null;
      void runBackground(() => serialize(code, () => rooms[code] === room && room.saved &&
        checkpointIfLive(() => checkpoint(code, room))));
    }, 1000);
    room.checkpointTimer.unref();
  }

  if (savedRooms) {
    maintenanceTimer = setInterval(() => {
      void runBackground(async () => {
        for (const [code, room] of Object.entries(rooms)) {
          if (room.saved) await serialize(code, () => rooms[code] === room && room.saved &&
            checkpointIfLive(() => checkpoint(code, room)));
        }
        for (const job of dirty) {
          await serialize(job.code, async () => {
            if (!dirty.has(job)) return;
            if (job.expiresAt > Date.now()) {
              await checkpointIfLive(() => savedRooms.checkpoint(job.id, job.state, job.visitors, job.at));
            }
            dirty.delete(job);
          });
        }
        await savedRooms.cleanup();
      });
    }, maintenanceInterval);
    maintenanceTimer.unref();
  }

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
      clearTimeout(room.checkpointTimer);
      for (const id of room.recovery.keys()) forgetRecovery(room, id);
      delete rooms[roomId];
      if (room.saved) {
        const at = new Date();
        const job = { code: roomId, id: room.saved.id, state: snapshot(roomId, room),
          visitors: [...room.visitors], at, expiresAt: +at + room.saved.retention_seconds * 1000 };
        dirty.add(job);
        void runBackground(() => serialize(roomId, async () => {
          if (!dirty.has(job)) return;
          try {
            await checkpointIfLive(() => savedRooms.checkpoint(job.id, job.state, job.visitors, at));
            dirty.delete(job);
          } catch (error) {
            socket.emit("saved-room-error", { message: "Room progress could not be saved. The server will retry." });
            throw error;
          }
        }));
      }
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

  function newRoom(userId, saved, retainUrls = false) {
    const data = saved?.snapshot || {};
    const now = serverNow();
    return {
      saved, retainUrls: data.retainUrls ?? retainUrls,
      visitors: new Set(saved?.visitors || [userId]),
      allowed: new Set(data.allowed),
      hostUserId: userId,
      locked: !!data.locked,
      removed: new Set(data.removed),
      recovery: new Map(),
      limitActions: createRateLimit(30, 10000),
      users: {}, names: {},
      chat: { messages: [], bytes: 2, sequence: 0, evictedThrough: 0, fingerprints: new Map(), actions: [] },
      typing: new Map(), typingSignals: [],
      readinessSequence: 0,
      generation: randomUUID(),
      commandSequences: {},
      media: new Map(), mediaSequence: 0, sourceMedia: new Map(),
      movie: data.movie && { ...data.movie, id: randomUUID() }, restoredMovie: data.movie,
      restored: !!data.source,
      checkpoint: (code) => queueCheckpoint(code, rooms[code]),
      mediaSource: { revision: 0, source: data.source || { kind: "local" }, updatedAt: now },
      state: { currentTime: data.currentTime ?? 0, isPlaying: false, playbackRate: data.playbackRate ?? 1,
        updatedAt: now, revision: 0, hostEpoch: 0, sourceRevision: 0 },
    };
  }

  function canReturn(record, userId) {
    const data = record.snapshot;
    return !data.removed?.includes(userId) &&
      (!data.locked || record.owner_id === userId || data.allowed?.includes(userId));
  }

  function registerRoomHandlers(socket) {
    const { id: userId, username } = socket.user;
    const name = typeof username === "string" && username ? username.slice(0, 64) : "Participant";
    let request = 0;
    registerMediaHandler(socket, rooms, io);
    registerReadinessHandler(socket, rooms, io);
    registerMediaSourceHandler(socket, rooms, io);
    registerPeer(socket, rooms, io, ice);
    registerChatHandler(socket, rooms, io);
    registerVoiceHandlers(socket, rooms, io, ice);

    socket.on("room-action", async (...args) => {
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
        room.allowed = new Set(room.locked ? [...Object.values(room.users), ...room.recovery.keys()] : []);
        queueReadiness(io, roomId, room);
      } else {
        if (targetId === userId || (action === "remove" && targetId === room.saved?.owner_id)) return reject("invalid-target");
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
      if (room.saved && action !== "transfer") {
        try {
          await serialize(roomId, () => rooms[roomId] === room && room.saved && checkpoint(roomId, room));
        } catch (error) {
          report(error);
          return reject("save-failed");
        }
      }
      acknowledge({ ok: true, hostEpoch: room.state.hostEpoch, locked: room.locked });
    });

    socket.on("create-room", async (payload) => {
      if (limitRoomCreation(userId)) {
        socket.emit("room-error", { message: "Too many room creations. Please try again later." });
        return;
      }
      const { name: title = "", retention = 0, retainUrls = false } = payload || {};
      if (typeof title !== "string" || title.length > 64 || !retentions.has(retention) || typeof retainUrls !== "boolean") {
        return socket.emit("room-error", { message: "Invalid room settings." });
      }
      const roomId = generateRoomCode(rooms, 6, !!retention);
      const attempt = ++request;
      let room = newRoom(userId, null, retainUrls);
      if (retention) {
        try {
          const record = await savedRooms.create(roomId, userId, title.trim(), retention, snapshot(roomId, room));
          if (!record) return socket.emit("room-error", { message: "Room could not be saved. You can keep up to 20 saved rooms." });
          room = newRoom(userId, record);
          room.restored = false;
        } catch (error) {
          report(error);
          return socket.emit("room-error", { message: unavailable });
        }
      }
      if (!socket.connected || attempt !== request) return;
      enterRoom(socket, roomId);
      rooms[roomId] = room;
      room.users[socket.id] = userId;
      room.names[socket.id] = name;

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

    socket.on("join-room", async (payload) => {
      if (limitRoomJoin(userId)) {
        socket.emit("room-error", { message: "Too many join attempts. Please try again later." });
        return;
      }
      const { roomId } = payload || {};
      if (!isValidRoomId(roomId)) {
        socket.emit("room-error", { message: "Invalid room code" });
        return;
      }
      const attempt = ++request;
      if (!roomId.startsWith("S")) return join(roomId);
      try {
        await serialize(roomId, async () => {
          if (!socket.connected || attempt !== request) return;
          if (!rooms[roomId]) {
            const job = [...dirty].find((item) => item.code === roomId);
            if (job) {
              await savedRooms.checkpoint(job.id, job.state, job.visitors, job.at);
              dirty.delete(job);
            }
            const record = await savedRooms.read(roomId);
            if (!record || !canReturn(record, userId) || !socket.connected || attempt !== request) {
              return socket.emit("room-error", { message: "Room unavailable or access denied." });
            }
            const room = newRoom(userId, record);
            await checkpoint(roomId, room);
            if (!socket.connected || attempt !== request) return;
            rooms[roomId] = room;
            join(roomId);
            if (!Object.keys(room.users).length) delete rooms[roomId];
            return;
          }
          join(roomId);
        });
      } catch (error) {
        report(error);
        socket.emit("room-error", { message: unavailable });
      }
    });

    function join(roomId) {
      if (!socket.connected) return;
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
        if (room.locked && !(room.saved && (room.saved.owner_id === userId || room.allowed.has(userId)))) {
          return socket.emit("room-error", { message: "This room is locked." });
        }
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
      if (room.saved) {
        room.visitors.delete(userId);
        room.visitors.add(userId);
        if (room.visitors.size > maxAccountRecords) room.visitors.delete(room.visitors.values().next().value);
        queueCheckpoint(roomId, room);
      }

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
    }

    socket.on("saved-rooms", async (acknowledge) => {
      if (typeof acknowledge !== "function") return;
      if (limitManagement(userId)) return acknowledge({ ok: false, error: "Try again shortly." });
      if (!savedRooms) return acknowledge({ ok: false, error: unavailable });
      try {
        const records = await savedRooms.list(userId);
        const entries = records.filter((record) => {
          const room = rooms[record.code];
          return record.owner_id === userId || canReturn(room ? {
            ...record, snapshot: { locked: room.locked, allowed: [...room.allowed], removed: [...room.removed] },
          } : record, userId);
        }).map((record) => {
          const active = rooms[record.code];
          const { source, currentTime } = record.snapshot;
          return { id: record.id, code: record.code, name: record.name, kind: source?.kind, title: source?.name || source?.videoId,
            currentTime, active: !!active, expiresAt: record.expires_at, retention: record.retention_seconds,
            owner: record.owner_id === userId };
        });
        acknowledge({ ok: true, entries });
      } catch (error) {
        report(error);
        acknowledge({ ok: false, error: unavailable });
      }
    });

    socket.on("saved-room-action", async (payload, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      const reject = (error) => acknowledge({ ok: false, error });
      if (limitManagement(userId)) return reject("Try again shortly.");
      const { code, id, action, name, retention } = payload || {};
      if (!savedRooms) return reject(unavailable);
      if (!isValidRoomId(code) || !code.startsWith("S") || typeof id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(id) || !["update", "delete"].includes(action) ||
        (action === "update" && (typeof name !== "string" || name.length > 64 || !retentions.has(retention)))) {
        return reject("Invalid room settings.");
      }
      try {
        await serialize(code, async () => {
          const record = await savedRooms.read(code);
          if (!record || record.id !== id || record.owner_id !== userId || !socket.connected) {
            return reject("Room unavailable or access denied.");
          }
          const room = rooms[code];
          if (action === "delete" || retention === 0) {
            if (!await savedRooms.remove(record.id, userId)) return reject("Room unavailable.");
            for (const job of dirty) if (job.id === record.id) dirty.delete(job);
            if (room) {
              room.saved = null;
              if (action === "delete") {
                for (const id of Object.keys(room.users)) {
                  const tab = io.sockets.sockets.get(id);
                  if (!tab) continue;
                  handleLeave(tab, code);
                  tab.emit("room-removed", { roomId: code, generation: room.generation, message: "The owner deleted this room." });
                }
              }
            }
          } else {
            if (room?.saved) await checkpoint(code, room);
            if (!await savedRooms.update(record.id, userId, name.trim(), retention)) return reject("Room unavailable.");
            if (room?.saved) room.saved.retention_seconds = retention;
          }
          acknowledge({ ok: true });
        });
      } catch (error) {
        report(error);
        reject(unavailable);
      }
    });

    socket.on("leave-room", (payload) => {
      const { roomId, generation } = payload || {};
      if (!isValidRoomId(roomId)) return;
      const room = rooms[roomId];
      if (roomId.startsWith("S") && room?.generation !== generation) return;
      request++;
      if (room?.recovery.has(userId)) {
        forgetRecovery(room, userId);
        queueReadiness(io, roomId, room);
      }
      handleLeave(socket, roomId);
    });
  }

  return { rooms, registerRoomHandlers, leaveAllRooms, stopMaintenance: () => clearInterval(maintenanceTimer) };
}

module.exports = { createRoomManager };
