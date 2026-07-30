const http = require("http");
const { Server } = require("socket.io");
const { loadConfig } = require("./lib/config");
const { createPool } = require("./lib/db");
const { createSessionManager } = require("./lib/session");
const { createRateLimits } = require("./lib/rateLimit");
const { createRoomManager } = require("./lib/rooms");
const { isValidRoomId } = require("./lib/roomCode");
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
const { limitSocketEvents } = limits;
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

const { rooms, registerRoomHandlers, leaveAllRooms } = createRoomManager(io, limits);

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

  registerRoomHandlers(socket);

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

  socket.on("disconnect", () => {
    clearTimeout(expirationTimer);
    console.log(
      `[disconnect] ${username} — socket ${socket.id}`
    );
    leaveAllRooms(socket);
  });
});

server.listen(PORT, () => {
  console.log(`SyncWatch server running on port ${PORT}`);
});
