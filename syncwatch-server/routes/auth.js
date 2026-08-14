const { Router } = require("express");
const bcrypt = require("bcryptjs");
const { createAuthMiddleware } = require("../middleware/auth");
const { reportDatabaseError } = require("../lib/db");

function createAuthRouter({ pool, session, cookieOptions, disconnectSession }) {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(session);

  router.post("/register", async (req, res) => {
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
      res.cookie("token", session.createToken(user), { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 });
      return res.status(201).json({ user: { id: user.id, email: user.email, username: user.username } });
    } catch (err) {
      if (err.code === "23505") {
        return res.status(409).json({ message: "Email already in use" });
      }
      reportDatabaseError("register", err);
      return res.status(500).json({ message: "Server error" });
    }
  });

  router.post("/login", async (req, res) => {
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

      res.cookie("token", session.createToken(user), { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 });
      return res.json({ user: { id: user.id, email: user.email, username: user.username } });
    } catch (err) {
      reportDatabaseError("login", err);
      return res.status(500).json({ message: "Server error" });
    }
  });

  router.post("/logout", (req, res) => {
    const token = req.cookies?.token;
    let user;
    try {
      if (token) user = session.verifyToken(token);
    } catch {}

    if (user) {
      if (!session.revokeSession(token, user)) {
        return res.status(503).json({ message: "Unable to log out. Please try again later." });
      }
      disconnectSession(session.sessionKey(token));
    }
    res.clearCookie("token", cookieOptions);
    return res.json({ message: "Logged out" });
  });

  router.get("/me", requireAuth, (req, res) => {
    return res.json({ user: req.user });
  });

  return router;
}

module.exports = { createAuthRouter };
