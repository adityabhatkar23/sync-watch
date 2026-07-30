const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const { requireHttpOrigin } = require("./middleware/origin");
const { createAuthRateLimit } = require("./middleware/rateLimit");
const { createAuthRouter } = require("./routes/auth");

function createApp({ config, pool, session, limits, disconnectSession }) {
  const app = express();
  if (config.trustProxy) app.set("trust proxy", config.trustProxy);

  app.use(requireHttpOrigin(config.clientOrigin));
  app.use(cors({ origin: config.clientOrigin, credentials: true }));
  app.use(express.json());
  app.use(cookieParser());
  app.use("/auth", createAuthRateLimit(limits));
  app.use("/auth", createAuthRouter({
    pool,
    session,
    cookieOptions: config.cookieOptions,
    disconnectSession,
  }));

  app.get("/health", (req, res) => {
    res.status(200).json({ status: "ok", uptime: process.uptime(), timeStamp: Date.now() });
  });

  return app;
}

module.exports = { createApp };
