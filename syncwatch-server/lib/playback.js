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
      (payload.playbackRate !== undefined && (!Number.isFinite(payload.playbackRate) || payload.playbackRate < 0.25 || payload.playbackRate > 4)) ||
      (payload.sequence !== undefined && (!Number.isSafeInteger(payload.sequence) || payload.sequence < 1))
    ) return;

    const room = rooms[roomId];
    if (!room) return;
    if (room.users[socket.id] !== room.hostUserId) return;
    if ([payload.generation, payload.hostEpoch, payload.sequence].some((value) => value !== undefined) &&
      (typeof payload.generation !== "string" || !Number.isSafeInteger(payload.hostEpoch) || !Number.isSafeInteger(payload.sequence))) return;
    if (payload.generation !== undefined && payload.generation !== room.generation) return;
    if (payload.hostEpoch !== undefined && payload.hostEpoch !== room.state.hostEpoch) return;
    const previousSequence = room.commandSequences[socket.id] || 0;
    if (payload.sequence !== undefined && payload.sequence <= previousSequence) return;

    // Another host tab can start the room before its update reaches the resume prompt.
    if (payload.resume === true && room.state.revision !== 0) {
      socket.emit("sync-video", {
        ...getPlaybackState(room.state, roomId, room.generation),
        commandSocketId: socket.id,
        commandSequence: payload.sequence,
      });
      return;
    }

    publishPlayback(io, roomId, room, socket.id, payload);
  });
}

module.exports = { getPlaybackState, registerPlaybackHandlers, publishPlayback };
