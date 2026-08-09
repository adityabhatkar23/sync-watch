const { createHmac } = require("crypto");

const schemes = { STUN: ["stun:", "stuns:"], TURN: ["turn:", "turns:"] };

function parseUrls(value, kind) {
  if (value === undefined || value === null || value === "") return [];
  if (typeof value !== "string") throw new Error(`${kind}_URLS must be a comma-separated string`);
  const urls = [...new Set(value.split(",").map((entry) => entry.trim()).filter(Boolean))];
  if (urls.length > 8) throw new Error(`${kind}_URLS supports at most 8 URLs`);
  for (const url of urls) {
    if (url.length > 512 || /[@\s]/.test(url) || !schemes[kind].some((scheme) => url.toLowerCase().startsWith(scheme)) ||
      url.slice(url.indexOf(":") + 1).length < 2) throw new Error(`Invalid ${kind} URL`);
  }
  return urls;
}

function parseIceConfig(env = {}) {
  const stunUrls = parseUrls(env.STUN_URLS, "STUN");
  const turnUrls = parseUrls(env.TURN_URLS, "TURN");
  const turnSecret = typeof env.TURN_SECRET === "string" ? env.TURN_SECRET : "";
  if (turnUrls.length && (turnSecret.length < 16 || turnSecret.length > 512)) {
    throw new Error("TURN_SECRET must be 16-512 characters when TURN_URLS is configured");
  }
  const rawTtl = env.TURN_TTL_SECONDS === undefined || env.TURN_TTL_SECONDS === "" ? 300 : Number(env.TURN_TTL_SECONDS);
  if (!Number.isInteger(rawTtl) || rawTtl < 30 || rawTtl > 3600) throw new Error("TURN_TTL_SECONDS must be an integer from 30 to 3600");
  return { stunUrls, turnUrls, turnSecret: turnUrls.length ? turnSecret : "", turnTtlSeconds: rawTtl };
}

function buildIceServers(ice, userId, now = Date.now()) {
  const servers = [];
  if (ice?.stunUrls?.length) servers.push({ urls: [...ice.stunUrls] });
  if (ice?.turnUrls?.length && ice.turnSecret) {
    const expiry = Math.floor(now / 1000) + ice.turnTtlSeconds;
    const username = `${expiry}:${userId}`;
    const credential = createHmac("sha1", ice.turnSecret).update(username).digest("base64");
    servers.push({ urls: [...ice.turnUrls], username, credential });
  }
  return servers;
}

module.exports = { parseIceConfig, buildIceServers };
