function createAuthRateLimit({ limitAuthIP, limitRegistration, limitLogin }) {
  return (req, res, next) => {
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
  };
}

module.exports = { createAuthRateLimit };
