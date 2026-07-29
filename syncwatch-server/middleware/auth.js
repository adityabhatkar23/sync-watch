function createAuthMiddleware({ sessionKey, verifyToken }) {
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

  function socketAuthMiddleware(socket, next) {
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
  }

  return { requireAuth, socketAuthMiddleware };
}

function parseCookie(cookieStr, name) {
  const match = cookieStr
    .split(";")
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

module.exports = { createAuthMiddleware };
