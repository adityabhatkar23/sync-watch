const { generateRoomCode, isValidRoomId } = require("./roomCode");
const { getPlaybackState } = require("./playback");
const { registerMediaHandler, updateMediaMatches } = require("./mediaMatch");
const { queueReadiness, registerReadinessHandler } = require("./readiness");
const { notifyMembership, registerChatHandler, sendChatHistory, stopTyping } = require("./chat");
const { serverNow } = require("./clock");
const { randomUUID } = require("crypto");

function createRoomManager(io, { limitRoomCreation, limitRoomJoin }) {
  const rooms = {};

  function handleLeave(socket, roomId) {
    const userId = socket.user.id;
    const room = rooms[roomId];
    if (!room || room.users[socket.id] !== userId) return;

    const name = room.names[socket.id];
    delete room.users[socket.id];
    delete room.names[socket.id];
    delete room.commandSequences[socket.id];
    room.media.delete(socket.id);
    socket.leave(roomId);
    if (socket.data.roomId === roomId) delete socket.data.roomId;
    stopTyping(io, roomId, room, socket.id);

    const remaining = Object.entries(room.users);
    if (remaining.length === 0) {
      clearTimeout(room.readinessTimer);
      delete rooms[roomId];
      console.log(`[room-deleted] ${roomId} — empty`);
      return;
    }

    const lastTab = !remaining.some(([, id]) => id === userId);
    if (lastTab) notifyMembership(io, roomId, room, userId, name, "leave");
    queueReadiness(io, roomId, room);
    if (room.hostUserId === userId && lastTab) {
      const newHostUserId = remaining[0][1];
      room.hostUserId = newHostUserId;
      const snapshot = getPlaybackState(room.state, roomId, room.generation);
      room.state.currentTime = snapshot.currentTime;
      room.state.updatedAt = snapshot.updatedAt;
      room.state.hostEpoch++;
      room.state.revision++;

      for (const [socketId, memberUserId] of remaining) {
        io.to(socketId).emit("host-info", { isHost: memberUserId === newHostUserId, hostEpoch: room.state.hostEpoch, generation: room.generation, roomId });
      }
      io.to(roomId).emit("sync-video", getPlaybackState(room.state, roomId, room.generation, room.state.updatedAt));
      console.log(`[host-changed] room ${roomId} → new host ${newHostUserId}`);
    } else if (room.mediaHost !== socket.id) return;
    updateMediaMatches(io, roomId, room);
  }

  function leaveAllRooms(socket) {
    for (const roomId in rooms) {
      if (rooms[roomId]?.users[socket.id] !== undefined) handleLeave(socket, roomId);
    }
  }

  function registerRoomHandlers(socket) {
    const { id: userId, username } = socket.user;
    const name = typeof username === "string" && username ? username.slice(0, 64) : "Participant";
    registerMediaHandler(socket, rooms, io);
    registerReadinessHandler(socket, rooms, io);
    registerChatHandler(socket, rooms, io);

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
        names: { [socket.id]: name },
        chat: { messages: [], bytes: 2, sequence: 0, evictedThrough: 0, fingerprints: new Map(), actions: [] },
        typing: new Map(),
        typingSignals: [],
        readinessSequence: 0,
        generation: randomUUID(),
        commandSequences: {},
        media: new Map(),
        mediaSequence: 0,
        state: { currentTime: 0, isPlaying: false, playbackRate: 1, updatedAt: serverNow(), revision: 0, hostEpoch: 0 },
      };

      socket.emit("host-info", { isHost: true, hostEpoch: 0, generation: rooms[roomId].generation, roomId });
      socket.emit("sync-video", getPlaybackState(rooms[roomId].state, roomId, rooms[roomId].generation));
      socket.emit("room-created", { roomId, generation: rooms[roomId].generation, hostEpoch: 0 });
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
      if (!rooms[roomId]) {
        socket.emit("room-error", { message: "Room does not exist" });
        return;
      }

      if (socket.data.roomId !== roomId) handleLeave(socket, socket.data.roomId);
      const firstTab = !Object.values(rooms[roomId].users).includes(userId);
      socket.join(roomId);
      socket.data.roomId = roomId;
      rooms[roomId].users[socket.id] = userId;
      rooms[roomId].names[socket.id] = name;

      const isHost = rooms[roomId].hostUserId === userId;
      socket.emit("host-info", { isHost, hostEpoch: rooms[roomId].state.hostEpoch, generation: rooms[roomId].generation, roomId });

      socket.emit("sync-video", getPlaybackState(rooms[roomId].state, roomId, rooms[roomId].generation));
      socket.emit("room-created", { roomId, generation: rooms[roomId].generation, hostEpoch: rooms[roomId].state.hostEpoch });
      sendChatHistory(socket, roomId, rooms[roomId]);
      if (firstTab) notifyMembership(io, roomId, rooms[roomId], userId, name, "join");
      // A new tab needs the roster even if its account is already represented.
      rooms[roomId].lastReadiness = null;
      queueReadiness(io, roomId, rooms[roomId]);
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
