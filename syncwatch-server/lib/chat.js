const { randomUUID } = require("crypto");
const { isValidRoomId } = require("./roomCode");

const maxMessages = 200;
const maxRoomBytes = 1024 * 1024;
const maxPayloadBytes = 12 * 1024;
const maxMessageBytes = 16 * 1024;

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

function chatEvent(roomId, room, userId, name, type) {
  return {
    roomId, generation: room.generation, id: randomUUID(), sequence: room.chat.sequence + 1,
    timestamp: Date.now(), type, userId, name, role: room.hostUserId === userId ? "host" : "viewer",
  };
}

function notifyMembership(io, roomId, room, userId, name, type) {
  const event = chatEvent(roomId, room, userId, name, type);
  room.chat.sequence = event.sequence;
  io.to(roomId).emit("chat-message", event);
}

function sendChatHistory(socket, roomId, room) {
  const { sequence, evictedThrough, messages } = room.chat;
  socket.emit("chat-history", {
    roomId, generation: room.generation, highWater: sequence, evictedThrough, messages: messages.slice(),
  });
}

function registerChatHandler(socket, rooms, io) {
  socket.on("chat-send", (...args) => {
    const acknowledge = args.pop();
    if (typeof acknowledge !== "function") return;
    const reject = (error) => acknowledge({ ok: false, error });
    const [payload] = args;
    if (args.length !== 1 || !payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== (Object.hasOwn(payload, "afterSequence") ? 5 : 4)) return reject("invalid-message");
    const { roomId, generation, clientId, text, afterSequence } = payload;
    if (!isValidRoomId(roomId) || socket.data.roomId !== roomId || !socket.rooms.has(roomId)) return reject("wrong-room");
    const room = rooms[roomId];
    const userId = socket.user.id;
    if (!room || room.generation !== generation || room.users[socket.id] !== userId) return reject("wrong-room");
    if (typeof clientId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(clientId) ||
      typeof text !== "string" || !text.trim() || text.length > 4000 || [...text].length > 2000 ||
      /[\uD800-\uDFFF]/u.test(text) || jsonBytes(payload) > maxPayloadBytes) return reject("invalid-message");

    const chat = room.chat;
    if (afterSequence !== undefined && (!Number.isSafeInteger(afterSequence) || afterSequence < 0 ||
      afterSequence > chat.sequence)) return reject("invalid-message");
    const previous = chat.messages.find((message) => message.userId === userId && message.clientId === clientId);
    if (previous) {
      if (previous.text !== text) return reject("id-conflict");
      return acknowledge({ ok: true, message: previous, evictedThrough: chat.evictedThrough });
    }
    if (afterSequence < chat.evictedThrough) return reject("retry-expired");

    const windowStart = Date.now() - 10000;
    const recent = chat.messages.filter((message) => message.timestamp > windowStart);
    if (recent.length >= 40 || recent.filter((message) => message.userId === userId).length >= 5) return reject("rate-limited");

    const message = { ...chatEvent(roomId, room, userId, room.names[socket.id], "text"), clientId, text };
    const bytes = jsonBytes(message);
    if (bytes > maxMessageBytes) return reject("invalid-message");
    chat.sequence = message.sequence;
    chat.bytes += bytes + (chat.messages.length ? 1 : 0);
    chat.messages.push(message);
    while (chat.messages.length > maxMessages || chat.bytes > maxRoomBytes) {
      const removed = chat.messages.shift();
      chat.evictedThrough = removed.sequence;
      chat.bytes -= jsonBytes(removed) + 1;
    }
    io.to(roomId).emit("chat-message", { ...message, evictedThrough: chat.evictedThrough });
    acknowledge({ ok: true, message, evictedThrough: chat.evictedThrough });
  });
}

module.exports = { notifyMembership, registerChatHandler, sendChatHistory };
