const { isValidRoomId } = require("./roomCode");
const { serverNow } = require("./clock");

function getPlaybackState(state, roomId, generation, now = serverNow()) {
  const elapsed = Math.max(0, (now - state.updatedAt) / 1000);
  const currentTime = state.currentTime + (state.isPlaying ? elapsed * state.playbackRate : 0);
  return {
    type: state.isPlaying ? "play" : "pause",
    currentTime,
    isPlaying: state.isPlaying,
    updatedAt: now,
    playbackRate: state.playbackRate,
    revision: state.revision,
    generation,
    hostEpoch: state.hostEpoch,
    sourceRevision: state.sourceRevision || 0,
    roomId,
  };
}

function publishPlayback(io, roomId, room, socketId, { type, currentTime, playbackRate, sequence }) {
  room.state.currentTime = currentTime;
  room.state.updatedAt = serverNow();
  room.state.revision++;
  if (sequence !== undefined) room.commandSequences[socketId] = sequence;
  if (type === "play" || type === "pause") {
    room.state.isPlaying = type === "play";
  }
  if (playbackRate !== undefined) room.state.playbackRate = playbackRate;
  io.to(roomId).emit("sync-video", {
    ...getPlaybackState(room.state, roomId, room.generation, room.state.updatedAt),
    type,
    commandSocketId: socketId,
    commandSequence: sequence,
  });
}

function registerPlaybackHandlers(socket, rooms, io) {
  let lastSnapshotAt = -Infinity;
  const legacyGenerations = new Map();
  let versionedPlayback = false;

  function rememberGeneration(roomId, generation) {
    if (!versionedPlayback && !legacyGenerations.has(roomId) && legacyGenerations.size < 32) {
      legacyGenerations.set(roomId, generation);
    }
  }

  socket.onAnyOutgoing?.((event, info) => {
    if (event === "room-created") rememberGeneration(info.roomId, info.generation);
  });

  socket.on("sync-request", (payload) => {
    const { roomId, generation } = payload || {};
    if (!isValidRoomId(roomId) || typeof generation !== "string") return;
    const room = rooms[roomId];
    if (!room || room.generation !== generation || room.users[socket.id] !== socket.user.id) return;
    const now = serverNow();
    if (now - lastSnapshotAt < 1000) return;
    lastSnapshotAt = now;
    socket.emit("sync-video", {
      ...getPlaybackState(room.state, roomId, room.generation, now),
      commandSocketId: socket.id,
      commandSequence: room.commandSequences[socket.id] || 0,
      reconciliation: true,
    });
  });

  socket.on("video-event", (payload) => {
    const { roomId, type, currentTime } = payload || {};
    if (
      !isValidRoomId(roomId) ||
      !["play", "pause", "seek"].includes(type) ||
      !Number.isFinite(currentTime) ||
      currentTime < 0 ||
      (payload.playbackRate !== undefined && (!Number.isFinite(payload.playbackRate) || payload.playbackRate < 0.25 || payload.playbackRate > 4))
    ) return;

    const room = rooms[roomId];
    if (!room || socket.data.roomId !== roomId || !socket.rooms.has(roomId) ||
      room.users[socket.id] !== socket.user.id || socket.user.id !== room.hostUserId) return;

    const legacy = !["generation", "hostEpoch", "sequence", "sourceRevision"].some((key) => Object.hasOwn(payload, key));
    if (legacy) {
      if (room.saved || versionedPlayback || room.state.hostEpoch !== 0 || (room.state.sourceRevision || 0) !== 0) return;
      rememberGeneration(roomId, room.generation);
      if (legacyGenerations.get(roomId) !== room.generation) return;
    } else {
      if (payload.generation !== room.generation || payload.hostEpoch !== room.state.hostEpoch ||
        !Number.isSafeInteger(payload.sequence) || payload.sequence <= (room.commandSequences[socket.id] || 0)) return;
      const expectedSource = room.state.sourceRevision || 0;
      if (payload.sourceRevision === undefined ? expectedSource !== 0 : payload.sourceRevision !== expectedSource) return;
    }

    if (type === "play" && room.restored) {
      const source = room.mediaSource.source;
      const ready = source.kind === "local"
        ? ["reference", "match"].includes(room.media.get(socket.id)?.result)
        : room.sourceMedia.get(socket.id)?.status === "ready";
      if (!ready) return;
      room.restored = false;
    }
    // Another host tab can start the room before its update reaches the resume prompt.
    if (payload.resume === true && room.state.revision !== 0) {
      socket.emit("sync-video", {
        ...getPlaybackState(room.state, roomId, room.generation),
        commandSocketId: socket.id,
        commandSequence: payload.sequence,
      });
      return;
    }

    if (!legacy) versionedPlayback = true;
    publishPlayback(io, roomId, room, socket.id, payload);
    if (type === "pause") room.checkpoint?.(roomId);
  });
}

module.exports = { getPlaybackState, registerPlaybackHandlers, publishPlayback };
