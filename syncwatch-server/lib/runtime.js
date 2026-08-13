const http = require("http");
const { createApp } = require("../app");
const { createPool } = require("./db");
const { createSessionManager } = require("./session");
const { createRateLimits } = require("./rateLimit");
const { createSocketServer } = require("./socket");

function createRuntime(config) {
  const pool = createPool({ connectionTimeoutMillis: 2500, statement_timeout: 2500, ...config.database });
  pool.on("error", (error) => console.error("[database]", error.code || error.message));
  const session = createSessionManager(config.jwtSecret);
  const limits = createRateLimits();
  const app = createApp({
    config,
    pool,
    session,
    limits,
    disconnectSession: (key) => io.in(key).disconnectSockets(true),
  });
  const server = http.createServer(app);
  const { io, rooms } = createSocketServer(server, { config, session, limits, pool });

  return { app, server, io, pool, session, rooms };
}

module.exports = { createRuntime };
