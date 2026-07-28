const express = require("express");
const http = require("http");
const { createHash, randomInt, randomUUID } = require("crypto");
const { isIP } = require("net");
const { readFileSync } = require("fs");
const { checkServerIdentity } = require("tls");
const { Server } = require("socket.io");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");
require("dotenv").config();

const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET;
const CLIENT_URL = process.env.CLIENT_URL;

if (!JWT_SECRET) throw new Error("JWT_SECRET env variable is not set");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL env variable is not set");
if (!CLIENT_URL) throw new Error("CLIENT_URL env variable is not set");

const clientURL = new URL(CLIENT_URL);
if (
  !["http:", "https:"].includes(clientURL.protocol) ||
  clientURL.username || clientURL.password ||
  clientURL.pathname !== "/" || clientURL.search || clientURL.hash
) throw new Error("CLIENT_URL must be an HTTP(S) origin");
const clientOrigin = clientURL.origin;

const databaseURL = new URL(process.env.DATABASE_URL);
const sslMode = databaseURL.searchParams.get("sslmode") || process.env.PGSSLMODE || "verify-full";
if (
  databaseURL.searchParams.getAll("sslmode").length > 1 ||
  !["disable", "prefer", "require", "verify-ca", "verify-full"].includes(sslMode) ||
  (process.env.NODE_ENV === "production" && sslMode === "disable") ||
  (databaseURL.searchParams.has("ssl") && !["true", "1"].includes(databaseURL.searchParams.get("ssl")))
) throw new Error("Database TLS requires certificate verification; sslmode=disable is only for development");

const databaseHost = databaseURL.searchParams.get("host") || databaseURL.hostname;
const databaseSSL = sslMode === "disable" ? false : {
  rejectUnauthorized: true,
  checkServerIdentity: (hostname, certificate) => checkServerIdentity(databaseHost, certificate),
};
for (const [parameter, variable, option] of [
  ["sslrootcert", "PGSSLROOTCERT", "ca"],
  ["sslcert", "PGSSLCERT", "cert"],
  ["sslkey", "PGSSLKEY", "key"],
]) {
  const filename = databaseURL.searchParams.get(parameter) || process.env[variable];
  if (filename && databaseSSL) databaseSSL[option] = readFileSync(filename, "utf8");
  databaseURL.searchParams.delete(parameter);
}
for (const parameter of ["ssl", "sslmode", "uselibpqcompat"]) databaseURL.searchParams.delete(parameter);
const pool = new Pool({ connectionString: databaseURL.toString(), ssl: databaseSSL });

const app = express();

if (process.env.TRUST_PROXY) {
  const proxies = process.env.TRUST_PROXY.split(",").map((value) => value.trim());
  for (const proxy of proxies) {
    const [address, prefix, extra] = proxy.split("/");
    const version = isIP(address);
    if (!version || extra !== undefined || (prefix !== undefined &&
      (!/^\d+$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)))) {
      throw new Error("TRUST_PROXY must contain trusted proxy IP addresses or CIDRs");
    }
  }
  app.set("trust proxy", proxies);
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if ((origin !== undefined && origin !== clientOrigin) ||
    (!["GET", "HEAD", "OPTIONS"].includes(req.method) && origin !== clientOrigin)) {
    return res.status(403).json({ message: "Origin not allowed" });
  }
  next();
});
app.use(cors({
  origin: clientOrigin,
  credentials: true
}));
app.use(express.json());
app.use(cookieParser());

function createRateLimit(limit, windowMs) {
  const attempts = new Map();
  return (key) => {
    const now = Date.now();
    let entry = attempts.get(key);
    if (!entry || entry.resetAt <= now) {
      if (attempts.size >= 10000) {
        for (const [storedKey, value] of attempts) {
          if (value.resetAt <= now) attempts.delete(storedKey);
        }
        if (attempts.size >= 10000) return windowMs;
      }
      entry = { count: 0, resetAt: now + windowMs };
      attempts.set(key, entry);
    }
    if (entry.count >= limit) return entry.resetAt - now;
    entry.count++;
    return 0;
  };
}

const limitAuthIP = createRateLimit(100, 15 * 60 * 1000);
const limitRegistration = createRateLimit(10, 60 * 60 * 1000);
const limitLogin = createRateLimit(20, 15 * 60 * 1000);
const limitRoomCreation = createRateLimit(10, 60 * 1000);
const limitRoomJoin = createRateLimit(60, 60 * 1000);
const limitSocketEvents = createRateLimit(120, 1000);

app.use("/auth", (req, res, next) => {
  const path = req.path.toLowerCase().replace(/\/+$/, "");
  if (req.method !== "POST" || !["/login", "/register"].includes(path)) return next();

  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 254) : "";
  const retryAfter = limitAuthIP(req.ip) || (path === "/register"
    ? limitRegistration(req.ip)
    : limitLogin(email));
  if (retryAfter) {
    res.set("Retry-After", String(Math.ceil(retryAfter / 1000)));
    return res.status(429).json({ message: "Too many authentication attempts. Please try again later." });
  }
  next();
});

const secureCookies = process.env.NODE_ENV === "production" || clientURL.protocol === "https:";
if (!secureCookies && !["localhost", "127.0.0.1", "[::1]"].includes(clientURL.hostname)) {
  throw new Error("HTTP development cookies require a local CLIENT_URL");
}
const sameSite = process.env.COOKIE_SAME_SITE || (secureCookies ? "none" : "lax");
if (!["none", "lax", "strict"].includes(sameSite) || (sameSite === "none" && !secureCookies)) {
  throw new Error("COOKIE_SAME_SITE must be lax, strict, or none with Secure cookies");
}
const cookieOptions = {
  httpOnly: true,
  secure: secureCookies,
  sameSite,
  path: "/",
};

const revokedSessions = new Map();

function sessionKey(token) {
  return `session:${createHash("sha256").update(token).digest("hex")}`;
}

function verifyToken(token) {
  const user = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
  if (
    !user || typeof user !== "object" ||
    !(Number.isSafeInteger(user.id) && user.id > 0 || typeof user.id === "string" && user.id.trim()) ||
    typeof user.email !== "string" || !user.email.trim() ||
    typeof user.username !== "string" || !user.username.trim() ||
    !Number.isSafeInteger(user.iat) || !Number.isSafeInteger(user.exp) ||
    user.iat > Math.floor(Date.now() / 1000) ||
    user.exp <= user.iat || user.exp - user.iat > 7 * 24 * 60 * 60 ||
    revokedSessions.has(sessionKey(token))
  ) {
    throw new Error("Invalid token claims");
  }
  return user;
}

function requireAuth(req, res, next) {
  const token = req.cookies?.token;
  if (!token) return res.status(401).json({ message: "Not authenticated" });

  try {
    req.user = verifyToken(token);
    next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}

app.post("/auth/register", async (req, res) => {
  const { email, username, password } = req.body || {};

  if (
    typeof email !== "string" || !email.trim() ||
    typeof username !== "string" || !username.trim() ||
    typeof password !== "string" || !password.trim()
  ) {
    return res.status(400).json({ message: "All fields are required" });
  }
  if (password.length < 6) {
    return res.status(400).json({ message: "Password must be at least 6 characters" });
  }
  if (email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return res.status(400).json({ message: "A valid email is required" });
  }
  if (username.trim().length > 64 || /[\x00-\x1f\x7f]/.test(username)) {
    return res.status(400).json({ message: "Username must be at most 64 characters without control characters" });
  }
  if (Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({ message: "Password must be at most 72 bytes" });
  }

  try {
    const existing = await pool.query(
      "SELECT id FROM users WHERE LOWER(email) = LOWER($1)",
      [email.trim()]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ message: "Email already in use" });
    }

    const password_hash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      `INSERT INTO users (email, username, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, email, username`,
      [email.trim().toLowerCase(), username.trim(), password_hash]
    );

    const user = result.rows[0];
    const token = jwt.sign(
      { id: user.id, email: user.email, username: user.username },
      JWT_SECRET,
      { algorithm: "HS256", expiresIn: "7d", jwtid: randomUUID() }
    );

    res.cookie("token", token, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 });
    return res.status(201).json({ user: { id: user.id, email: user.email, username: user.username } });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ message: "Email already in use" });
    }
    console.error("[register]", err);
    return res.status(500).json({ message: "Server error" });
  }
});

app.post("/auth/login", async (req, res) => {
  const { email, password } = req.body || {};

  if (
    typeof email !== "string" || !email.trim() ||
    typeof password !== "string" || !password.trim()
  ) {
    return res.status(400).json({ message: "Email and password are required" });
  }
  if (email.trim().length > 254 || Buffer.byteLength(password, "utf8") > 1024) {
    return res.status(400).json({ message: "Email or password is too long" });
  }

  try {
    const result = await pool.query(
      "SELECT id, email, username, password_hash FROM users WHERE LOWER(email) = LOWER($1)",
      [email.trim()]
    );
    const user = result.rows[0];

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ message: "Invalid email or password" });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, username: user.username },
      JWT_SECRET,
      { algorithm: "HS256", expiresIn: "7d", jwtid: randomUUID() }
    );

    res.cookie("token", token, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 });
    return res.json({ user: { id: user.id, email: user.email, username: user.username } });
  } catch (err) {
    console.error("[login]", err);
    return res.status(500).json({ message: "Server error" });
  }
});

app.post("/auth/logout", (req, res) => {
  const token = req.cookies?.token;
  let user;
  try {
    if (token) user = verifyToken(token);
  } catch {}

  if (user) {
    for (const [key, expiresAt] of revokedSessions) {
      if (expiresAt <= Date.now()) revokedSessions.delete(key);
    }
    if (revokedSessions.size >= 10000) {
      return res.status(503).json({ message: "Unable to log out. Please try again later." });
    }
    const key = sessionKey(token);
    revokedSessions.set(key, user.exp * 1000);
    io.in(key).disconnectSockets(true);
  }
  res.clearCookie("token", cookieOptions);
  return res.json({ message: "Logged out" });
});

app.get("/auth/me", requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok", uptime: process.uptime(), timeStamp: Date.now() });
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

io.engine.use((req, res, next) => {
  if (req.headers.origin !== clientOrigin) return next(new Error("Origin not allowed"));
  next();
});

io.use((socket, next) => {
  try {
    const cookieHeader = socket.handshake.headers.cookie || "";
    const token = parseCookie(cookieHeader, "token");

    if (!token) return next(new Error("Not authenticated"));

    socket.user = verifyToken(token);
    socket.data.sessionKey = sessionKey(token);
    next();
  } catch {
    return next(new Error("Invalid or expired token"));
  }
});

function parseCookie(cookieStr, name) {
  const match = cookieStr
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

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
