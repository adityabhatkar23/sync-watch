const { readFileSync } = require("fs");
const { isIP } = require("net");
const { checkServerIdentity } = require("tls");
const { parseIceConfig } = require("./ice");
require("dotenv").config();

function loadConfig(env = process.env) {
  const port = env.PORT || 5000;
  const jwtSecret = env.JWT_SECRET;
  const clientUrl = env.CLIENT_URL;

  if (!jwtSecret) throw new Error("JWT_SECRET env variable is not set");
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL env variable is not set");
  if (!clientUrl) throw new Error("CLIENT_URL env variable is not set");

  const parsedClientUrl = new URL(clientUrl);
  if (
    !["http:", "https:"].includes(parsedClientUrl.protocol) ||
    parsedClientUrl.username || parsedClientUrl.password ||
    parsedClientUrl.pathname !== "/" || parsedClientUrl.search || parsedClientUrl.hash
  ) throw new Error("CLIENT_URL must be an HTTP(S) origin");
  const clientOrigin = parsedClientUrl.origin;

  const databaseURL = new URL(env.DATABASE_URL);
  const sslMode = databaseURL.searchParams.get("sslmode") || env.PGSSLMODE || "verify-full";
  if (
    databaseURL.searchParams.getAll("sslmode").length > 1 ||
    !["disable", "prefer", "require", "verify-ca", "verify-full"].includes(sslMode) ||
    (env.NODE_ENV === "production" && sslMode === "disable") ||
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
    const filename = databaseURL.searchParams.get(parameter) || env[variable];
    if (filename && databaseSSL) databaseSSL[option] = readFileSync(filename, "utf8");
    databaseURL.searchParams.delete(parameter);
  }
  for (const parameter of ["ssl", "sslmode", "uselibpqcompat"]) databaseURL.searchParams.delete(parameter);

  const trustProxy = env.TRUST_PROXY ? env.TRUST_PROXY.split(",").map((value) => value.trim()) : null;
  if (trustProxy) {
    for (const proxy of trustProxy) {
      const [address, prefix, extra] = proxy.split("/");
      const version = isIP(address);
      if (!version || extra !== undefined || (prefix !== undefined &&
        (!/^\d+$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)))) {
        throw new Error("TRUST_PROXY must contain trusted proxy IP addresses or CIDRs");
      }
    }
  }

  const secureCookies = env.NODE_ENV === "production" || parsedClientUrl.protocol === "https:";
  if (!secureCookies && !["localhost", "127.0.0.1", "[::1]"].includes(parsedClientUrl.hostname)) {
    throw new Error("HTTP development cookies require a local CLIENT_URL");
  }
  const sameSite = env.COOKIE_SAME_SITE || (secureCookies ? "none" : "lax");
  if (!["none", "lax", "strict"].includes(sameSite) || (sameSite === "none" && !secureCookies)) {
    throw new Error("COOKIE_SAME_SITE must be lax, strict, or none with Secure cookies");
  }

  return {
    port,
    jwtSecret,
    clientOrigin,
    database: { connectionString: databaseURL.toString(), ssl: databaseSSL },
    trustProxy,
    ice: parseIceConfig(env),
    cookieOptions: {
      httpOnly: true,
      secure: secureCookies,
      sameSite,
      path: "/",
    },
  };
}

module.exports = { loadConfig };
