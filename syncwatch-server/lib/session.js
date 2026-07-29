const { createHash, randomUUID } = require("crypto");
const jwt = require("jsonwebtoken");

function createSessionManager(jwtSecret) {
  const revokedSessions = new Map();

  function sessionKey(token) {
    return `session:${createHash("sha256").update(token).digest("hex")}`;
  }

  function verifyToken(token) {
    const user = jwt.verify(token, jwtSecret, { algorithms: ["HS256"] });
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

  function createToken(user) {
    return jwt.sign(
      { id: user.id, email: user.email, username: user.username },
      jwtSecret,
      { algorithm: "HS256", expiresIn: "7d", jwtid: randomUUID() }
    );
  }

  function revokeSession(token, user) {
    for (const [key, expiresAt] of revokedSessions) {
      if (expiresAt <= Date.now()) revokedSessions.delete(key);
    }
    if (revokedSessions.size >= 10000) return false;
    revokedSessions.set(sessionKey(token), user.exp * 1000);
    return true;
  }

  return { revokedSessions, sessionKey, verifyToken, createToken, revokeSession };
}

module.exports = { createSessionManager };
