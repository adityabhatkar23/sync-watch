const http = require("http");
const { randomInt } = require("crypto");
const { Server } = require("socket.io");
const { loadConfig } = require("./lib/config");
const { createPool } = require("./lib/db");
const { createSessionManager } = require("./lib/session");
const { createRateLimits } = require("./lib/rateLimit");
const { createAuthMiddleware } = require("./middleware/auth");
const { requireSocketOrigin } = require("./middleware/origin");
const { createApp } = require("./app");

const config = loadConfig();
const {
  port: PORT,
  jwtSecret: JWT_SECRET,
  clientOrigin,
  database,
} = config;
const pool = createPool(database);
const limits = createRateLimits();
const { limitRoomCreation, limitRoomJoin, limitSocketEvents } = limits;
const session = createSessionManager(JWT_SECRET);
const { revokedSessions } = session;
const { socketAuthMiddleware } = createAuthMiddleware(session);

const app = createApp({
  config,
  pool,
  session,
  limits,
  disconnectSession: (key) => io.in(key).disconnectSockets(true),
});

const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 4096,
  cors: {
    origin: clientOrigin,
    credentials: true,
  },
  allowRequest: (req, callback) => callback(null, req.headers.origin === clientOrigin),
});

io.engine.use(requireSocketOrigin(clientOrigin));
io.use(socketAuthMiddleware);

function generateRoomCode(length = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  let code;

  do {
    code = Array.from({ length }, () =>
      chars.charAt(randomInt(chars.length))
    ).join("");
  } while (rooms[code]);

  return code;
}

const rooms = {};

function isValidRoomId(roomId) {
  return typeof roomId === "string" && /^[A-HJ-NP-Z2-9]{6}$/.test(roomId);
}

io.on("connection", (socket) => {
  const { id: userId, username } = socket.user;
  socket.join(socket.data.sessionKey);
  const expiresAt = socket.user.exp * 1000;
  const expirationTimer = setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now()));
  expirationTimer.unref();
  socket.use((packet, next) => {
    if (Date.now() >= expiresAt || revokedSessions.has(socket.data.sessionKey)) {
      socket.disconnect(true);
      return;
    }
    if (limitSocketEvents(userId)) return;
    next();
  });
  console.log(`[connect] ${username} (${userId}) — socket ${socket.id}`);

  socket.on("create-room", () => {
    if (limitRoomCreation(userId)) {
      socket.emit("room-error", { message: "Too many room creations. Please try again later." });
      return;
    }
    console.log("CREATE ROOM EVENT RECEIVED");
    handleLeave(socket, socket.data.roomId, userId, username);
  
    const roomId = generateRoomCode();
  
    console.log("GENERATED ROOM:", roomId);
  
    socket.join(roomId);
    socket.data.roomId = roomId;
  
    rooms[roomId] = {
      hostUserId: userId,
      users: {
        [socket.id]: userId,
      },
      state: {
        currentTime: 0,
        isPlaying: false,
        updatedAt: Date.now(),
      },
    };
  
    socket.emit("host-info", { isHost: true });
    socket.emit("room-created", {
      roomId,
    });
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

    if (socket.data.roomId !== roomId) {
      handleLeave(socket, socket.data.roomId, userId, username);
    }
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

  socket.on("leave-room", (payload) => {
    const { roomId } = payload || {};
    if (!isValidRoomId(roomId)) return;

    handleLeave(socket, roomId, userId, username);
  });

  socket.on("disconnect", () => {
    clearTimeout(expirationTimer);
    console.log(
      `[disconnect] ${username} — socket ${socket.id}`
    );
  
    for (const roomId in rooms) {
      if (
        rooms[roomId]?.users[socket.id] !== undefined
      ) {
        handleLeave(socket, roomId, userId, username);
      }
    }
  });


});

function handleLeave(socket, roomId, userId, username) {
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
  
    console.log(
      `[host-changed] room ${roomId} → new host ${newHostUserId}`
    );
  }
}

server.listen(PORT, () => {
  console.log(`SyncWatch server running on port ${PORT}`);
});
