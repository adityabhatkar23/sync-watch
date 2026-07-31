const { performance } = require("node:perf_hooks");

function createServerClock(wallNow = Date.now, monotonicNow = performance.now.bind(performance)) {
  const wallAnchor = wallNow();
  const monotonicAnchor = monotonicNow();
  return () => wallAnchor + Math.max(0, monotonicNow() - monotonicAnchor);
}

const serverNow = createServerClock();

module.exports = { createServerClock, serverNow };
