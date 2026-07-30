function requireHttpOrigin(clientOrigin) {
  return (req, res, next) => {
    const origin = req.headers.origin;
    if ((origin !== undefined && origin !== clientOrigin) ||
      (!["GET", "HEAD", "OPTIONS"].includes(req.method) && origin !== clientOrigin)) {
      return res.status(403).json({ message: "Origin not allowed" });
    }
    next();
  };
}

function requireSocketOrigin(clientOrigin) {
  return (req, res, next) => {
    if (req.headers.origin !== clientOrigin) return next(new Error("Origin not allowed"));
    next();
  };
}

module.exports = { requireHttpOrigin, requireSocketOrigin };
