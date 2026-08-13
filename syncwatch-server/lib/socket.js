const { Server } = require("socket.io");
const { createAuthMiddleware } = require("../middleware/auth");
const { requireSocketOrigin } = require("../middleware/origin");
const { createRoomManager } = require("./rooms");
const { registerPlaybackHandlers } = require("./playback");
const { registerClockHandlers } = require("./clock");
const { parseIceConfig } = require("./ice");
const { createSavedRooms } = require("./savedRooms");

function createSocketServer(server, { config, session, limits, pool }) {
  const { clientOrigin } = config;
  const io = new Server(server, {
    maxHttpBufferSize: 32 * 1024,
    cors: { origin: clientOrigin, credentials: true },
    allowRequest: (req, callback) => callback(null, req.headers.origin === clientOrigin),
  });
  const { socketAuthMiddleware } = createAuthMiddleware(session);
  io.engine.use(requireSocketOrigin(clientOrigin));
  io.use(socketAuthMiddleware);

  const { rooms, registerRoomHandlers, leaveAllRooms, stopMaintenance } = createRoomManager(io, limits, {
    ice: config.ice || parseIceConfig({}), savedRooms: pool && createSavedRooms(pool),
  });
  server.once("close", stopMaintenance);
  io.on("connection", (socket) => {
    const { id: userId, username } = socket.user;
    socket.join(socket.data.sessionKey);
    const expiresAt = socket.user.exp * 1000;
    const expirationTimer = setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now()));
    expirationTimer.unref();
    socket.use((packet, next) => {
      if (Date.now() >= expiresAt || session.revokedSessions.has(socket.data.sessionKey)) {
        socket.disconnect(true);
        return;
      }
      if (limits.limitSocketEvents(userId)) {
        const acknowledge = packet[packet.length - 1];
        if (["chat-send", "chat-action", "room-action", "voice-action", "voice-signal", "saved-rooms", "saved-room-action"].includes(packet[0]) && typeof acknowledge === "function") {
          acknowledge({ ok: false, error: "rate-limited" });
        }
        return;
      }
      next();
    });
    console.log(`[connect] ${username} (${userId}) — socket ${socket.id}`);

    registerRoomHandlers(socket);
    registerPlaybackHandlers(socket, rooms, io);
    registerClockHandlers(socket, limits);

    socket.on("disconnect", () => {
      clearTimeout(expirationTimer);
      console.log(`[disconnect] ${username} — socket ${socket.id}`);
      leaveAllRooms(socket);
    });
  });

  return { io, rooms };
}

module.exports = { createSocketServer };
