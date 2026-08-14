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
  const clientHost = new URL(clientOrigin).host;
  return (req, res, next) => {
    const { headers } = req;
    if (headers.origin === clientOrigin) return next();
    if (
      headers.origin === undefined &&
      req.method === "GET" && req._query.transport === "polling" &&
      headers.upgrade === undefined &&
      headers.host === clientHost &&
      headers["sec-fetch-site"] === "same-origin" &&
      headers["sec-fetch-mode"] === "cors" &&
      headers["sec-fetch-dest"] === "empty"
    ) return next();
    return next(new Error("Origin not allowed"));
  };
}

module.exports = { requireHttpOrigin, requireSocketOrigin };
