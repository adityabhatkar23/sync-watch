const { generateRoomCode, isValidRoomId } = require("./roomCode");

function createRoomManager(io, { limitRoomCreation, limitRoomJoin }) {
  const rooms = {};

  function handleLeave(socket, roomId) {
    const userId = socket.user.id;
    const room = rooms[roomId];
    if (!room || room.users[socket.id] !== userId) return;

    delete room.users[socket.id];
    socket.leave(roomId);
    if (socket.data.roomId === roomId) delete socket.data.roomId;

    const remaining = Object.entries(room.users);
    if (remaining.length === 0) {
      delete rooms[roomId];
      console.log(`[room-deleted] ${roomId} — empty`);
      return;
    }

    if (room.hostUserId === userId && !remaining.some(([, id]) => id === userId)) {
      const newHostUserId = remaining[0][1];
      room.hostUserId = newHostUserId;

      for (const [socketId, memberUserId] of remaining) {
        io.to(socketId).emit("host-info", { isHost: memberUserId === newHostUserId });
      }
      console.log(`[host-changed] room ${roomId} → new host ${newHostUserId}`);
    }
  }

  function leaveAllRooms(socket) {
    for (const roomId in rooms) {
      if (rooms[roomId]?.users[socket.id] !== undefined) handleLeave(socket, roomId);
    }
  }

  function registerRoomHandlers(socket) {
    const { id: userId, username } = socket.user;

    socket.on("create-room", () => {
      if (limitRoomCreation(userId)) {
        socket.emit("room-error", { message: "Too many room creations. Please try again later." });
        return;
      }
      console.log("CREATE ROOM EVENT RECEIVED");
      handleLeave(socket, socket.data.roomId);

      const roomId = generateRoomCode(rooms);
      console.log("GENERATED ROOM:", roomId);
      socket.join(roomId);
      socket.data.roomId = roomId;

      rooms[roomId] = {
        hostUserId: userId,
        users: { [socket.id]: userId },
        state: { currentTime: 0, isPlaying: false, updatedAt: Date.now() },
      };

      socket.emit("host-info", { isHost: true });
      socket.emit("room-created", { roomId });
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
      if (!rooms[roomId]) {
        socket.emit("room-error", { message: "Room does not exist" });
        return;
      }

      if (socket.data.roomId !== roomId) handleLeave(socket, socket.data.roomId);
      socket.join(roomId);
      socket.data.roomId = roomId;
      rooms[roomId].users[socket.id] = userId;

      const isHost = rooms[roomId].hostUserId === userId;
      socket.emit("host-info", { isHost });

      const { isPlaying, updatedAt } = rooms[roomId].state;
      const currentTime = rooms[roomId].state.currentTime +
        (isPlaying ? (Date.now() - updatedAt) / 1000 : 0);
      socket.emit("sync-video", { type: isPlaying ? "play" : "pause", currentTime });
      socket.emit("room-created", { roomId });
      console.log(`[join-room] ${username} joined room ${roomId}`);
    });

    socket.on("leave-room", (payload) => {
      const { roomId } = payload || {};
      if (!isValidRoomId(roomId)) return;
      handleLeave(socket, roomId);
    });
  }

  return { rooms, registerRoomHandlers, leaveAllRooms };
}

module.exports = { createRoomManager };
