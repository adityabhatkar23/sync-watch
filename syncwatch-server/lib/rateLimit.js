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

function createRateLimits() {
  return {
    limitAuthIP: createRateLimit(100, 15 * 60 * 1000),
    limitRegistration: createRateLimit(10, 60 * 60 * 1000),
    limitLogin: createRateLimit(20, 15 * 60 * 1000),
    limitRoomCreation: createRateLimit(10, 60 * 1000),
    limitRoomJoin: createRateLimit(60, 60 * 1000),
    limitSocketEvents: createRateLimit(120, 1000),
    limitPlaybackSync: createRateLimit(12, 1000),
  };
}

module.exports = { createRateLimit, createRateLimits };
