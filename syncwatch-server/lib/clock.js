const { performance } = require("node:perf_hooks");

function createServerClock(wallNow = Date.now, monotonicNow = performance.now.bind(performance)) {
  const wallAnchor = wallNow();
  const monotonicAnchor = monotonicNow();
  return () => wallAnchor + Math.max(0, monotonicNow() - monotonicAnchor);
}

const serverNow = createServerClock();

function registerClockHandlers(socket, { limitPlaybackSync }) {
  socket.on("clock-sync", (payload, acknowledge) => {
    const receivedAt = serverNow();
    if (typeof acknowledge !== "function" || limitPlaybackSync(socket.user.id) ||
      !payload || typeof payload !== "object" || Array.isArray(payload) ||
      !Number.isFinite(payload.clientSentAt) || payload.clientSentAt < 0) return;

    acknowledge({ clientSentAt: payload.clientSentAt, serverReceivedAt: receivedAt, serverSentAt: serverNow() });
  });
}

module.exports = { createServerClock, serverNow, registerClockHandlers };
