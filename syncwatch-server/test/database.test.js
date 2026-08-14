const assert = require("node:assert/strict");
const { setImmediate } = require("node:timers/promises");
const test = require("node:test");
const { createRuntime } = require("../lib/runtime");
const { createRoomManager } = require("../lib/rooms");

test("pool allows for measured connection latency without raising the statement timeout", async () => {
  const runtime = createRuntime({
    database: {},
    clientOrigin: "http://localhost:5173",
    jwtSecret: "test",
  });
  try {
    assert.equal(runtime.pool.options.connectionTimeoutMillis, 15000);
    assert.equal(runtime.pool.options.statement_timeout, 2500);
  } finally {
    await runtime.io.close();
    await runtime.pool.end();
  }
});

test("saved room maintenance backs off after a connection failure and resumes", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const log = t.mock.method(console, "error", () => {});
  let attempts = 0;
  const manager = createRoomManager({}, {}, {
    savedRooms: {
      async cleanup() {
        if (++attempts === 1) throw new Error("Connection terminated due to connection timeout");
      },
    },
  });
  t.after(manager.stopMaintenance);

  t.mock.timers.tick(15000);
  await setImmediate();
  assert.deepEqual(log.mock.calls[0].arguments, ["[saved-rooms]", "database connection timeout"]);
  t.mock.timers.tick(15000);
  await setImmediate();
  assert.equal(attempts, 1);
  t.mock.timers.tick(15000);
  await setImmediate();
  assert.equal(attempts, 2);
  t.mock.timers.tick(15000);
  await setImmediate();
  assert.equal(attempts, 3);
});
