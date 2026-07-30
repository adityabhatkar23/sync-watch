const { isValidRoomId } = require("./roomCode");

function getPlaybackState(state) {
  const { isPlaying, updatedAt } = state;
  const currentTime = state.currentTime + (isPlaying ? (Date.now() - updatedAt) / 1000 : 0);
  return { type: isPlaying ? "play" : "pause", currentTime };
}

function registerPlaybackHandlers(socket, rooms) {
  socket.on("video-event", (payload) => {
    const { roomId, type, currentTime } = payload || {};
    if (
      !isValidRoomId(roomId) ||
      !["play", "pause", "seek"].includes(type) ||
      !Number.isFinite(currentTime) ||
      currentTime < 0
    ) return;

    const room = rooms[roomId];
    if (!room) return;
    if (room.users[socket.id] !== room.hostUserId) return;

    room.state.currentTime = currentTime;
    room.state.updatedAt = Date.now();
    if (type === "play" || type === "pause") {
      room.state.isPlaying = type === "play";
    }
    socket.to(roomId).emit("sync-video", { type, currentTime });
  });
}

module.exports = { getPlaybackState, registerPlaybackHandlers };
