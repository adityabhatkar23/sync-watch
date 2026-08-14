const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer, request } = require("node:http");
const test = require("node:test");
const WebSocket = require("ws");
const { createSocketServer } = require("../lib/socket");
const { createSessionManager } = require("../lib/session");

const origin = "https://syncwatch.example";
const polling = "/socket.io/?EIO=4&transport=polling";
const sameOrigin = {
  host: new URL(origin).host,
  "sec-fetch-site": "same-origin",
  "sec-fetch-mode": "cors",
  "sec-fetch-dest": "empty",
};

function send(url, { headers, method, body }) {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers, method }, async (res) => {
      try {
        let text = "";
        for await (const chunk of res) text += chunk;
        resolve({ status: res.statusCode, headers: res.headers, text });
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function start(t) {
  const server = createServer();
  const session = createSessionManager("test-secret");
  const { io } = createSocketServer(server, {
    config: { clientOrigin: origin },
    session,
    limits: { limitSocketEvents: () => false },
  });
  t.after(() => io.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    io,
    base: `http://127.0.0.1:${server.address().port}`,
    cookie: `token=${session.createToken({ id: "test-user", email: "test@example.com", username: "Test" })}`,
  };
}

test("originless browser polling requires matching Host and same-origin Fetch Metadata", async (t) => {
  const { base } = await start(t);
  for (const headers of [
    { host: sameOrigin.host },
    { ...sameOrigin, "sec-fetch-site": "same-site" },
    { ...sameOrigin, "sec-fetch-mode": "navigate" },
    { ...sameOrigin, "sec-fetch-dest": "script" },
    { ...sameOrigin, host: "other.example", "x-forwarded-host": sameOrigin.host,
      "x-forwarded-proto": "https", forwarded: `host=${sameOrigin.host};proto=https` },
  ]) {
    assert.equal((await send(base + polling, { headers })).status, 400);
  }
  assert.equal((await send(base + polling, { headers: sameOrigin })).status, 200);
});

test("explicit Origin takes precedence and must exactly match the configured origin", async (t) => {
  const { base } = await start(t);
  const allowed = await send(base + polling, { headers: { origin } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers["access-control-allow-origin"], origin);
  for (const value of ["https://untrusted.example", "null", "garbage", `${origin}/`, `${origin}, ${origin}`]) {
    assert.equal((await send(base + polling, { headers: { ...sameOrigin, origin: value } })).status, 400);
  }
});

test("same-origin polling authenticates Socket.IO and upgrades to WebSocket", async (t) => {
  const { base, cookie, io } = await start(t);
  async function handshake(headers) {
    const open = await send(base + polling, { headers });
    assert.equal(open.status, 200);
    const { sid } = JSON.parse(open.text.slice(1));
    const url = `${base}${polling}&sid=${sid}`;
    assert.equal((await send(url, { method: "POST", headers, body: "40" })).status, 400);
    assert.equal((await send(url, { method: "POST", headers: { ...headers, origin }, body: "40" })).status, 200);
    assert.equal((await send(url, { headers: { ...headers, origin: "null" } })).status, 400);
    return { sid, packet: (await send(url, { headers })).text };
  }
  assert.match((await handshake(sameOrigin)).packet, /^44.*Not authenticated/);
  const { sid, packet } = await handshake({ ...sameOrigin, cookie });
  assert.match(packet, /^40/);
  const ws = new WebSocket(`${base.replace("http:", "ws:")}/socket.io/?EIO=4&transport=websocket&sid=${sid}`, {
    origin,
  });
  t.after(() => ws.terminate());
  await once(ws, "open");
  const probe = once(ws, "message");
  ws.send("2probe");
  assert.equal((await probe)[0].toString(), "3probe");
  const upgraded = once(io.engine.clients[sid], "upgrade");
  ws.send("5");
  assert.equal((await upgraded)[0].name, "websocket");
});

test("direct WebSocket connections require explicit Origin and Socket.IO authentication", async (t) => {
  const { base, cookie } = await start(t);
  const url = `${base.replace("http:", "ws:")}/socket.io/?EIO=4&transport=websocket`;
  for (const options of [{ headers: sameOrigin }, { origin: "null" }, { origin, headers: { cookie } }, { origin }]) {
    const ws = new WebSocket(url, options);
    t.after(() => ws.terminate());
    if (options.origin !== origin) {
      ws.on("error", () => {});
      const [, response] = await once(ws, "unexpected-response");
      assert.equal(response.statusCode, 400);
      response.resume();
    } else {
      const [open] = await once(ws, "message");
      assert.match(open.toString(), /^0/);
      const response = once(ws, "message");
      ws.send("40");
      assert.match((await response)[0].toString(), options.headers ? /^40/ : /^44.*Not authenticated/);
    }
  }
});
