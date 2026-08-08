const { createHash, randomUUID } = require("crypto");
const { isValidRoomId } = require("./roomCode");
const { matchesMovieTime } = require("./mediaMatch");
const { publishPlayback } = require("./playback");

const maxMessages = 200;
const maxRoomBytes = 1024 * 1024;
const maxPayloadBytes = 12 * 1024;
const maxMessageBytes = 16 * 1024;
const emojis = ["👍", "❤️", "😂", "😮", "😢"];

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

function validText(text) {
  return typeof text === "string" && text.trim() && text.length <= 4000 && [...text].length <= 2000 &&
    !/[\uD800-\uDFFF]/u.test(text);
}

function validReference(id) {
  return typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
}

function limitedAction(chat, userId) {
  const now = Date.now();
  chat.actions = chat.actions.filter((entry) => entry.time > now - 10000);
  if (chat.actions.length >= 100 || chat.actions.filter((entry) => entry.userId === userId).length >= 20) return true;
  chat.actions.push({ userId, time: now });
  return false;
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

function sendTyping(target, roomId, room) {
  const participants = new Map();
  for (const { id, name } of room.typing.values()) participants.set(id, { id, name });
  target.emit("room-typing", { roomId, generation: room.generation, participants: [...participants.values()] });
}

function stopTyping(io, roomId, room, socketId) {
  const entry = room.typing.get(socketId);
  if (!entry) return;
  clearTimeout(entry.timer);
  room.typing.delete(socketId);
  if (![...room.typing.values()].some(({ id }) => id === entry.id)) sendTyping(io.to(roomId), roomId, room);
}

function sendChatHistory(socket, roomId, room) {
  const { sequence, evictedThrough, messages } = room.chat;
  socket.emit("chat-history", {
    roomId, generation: room.generation, highWater: sequence, evictedThrough, messages: messages.slice(),
  });
  if (room.typing.size) sendTyping(socket, roomId, room);
}

function registerChatHandler(socket, rooms, io) {
  function memberRoom(roomId, generation) {
    if (!isValidRoomId(roomId) || socket.data.roomId !== roomId || !socket.rooms.has(roomId)) return;
    const room = rooms[roomId];
    if (room && room.generation === generation && room.users[socket.id] === socket.user.id) return room;
  }

  socket.on("chat-typing", (...args) => {
    const [payload] = args;
    if (args.length !== 1 || !payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 3 || typeof payload.active !== "boolean") return;
    const { roomId, generation, active } = payload;
    const room = memberRoom(roomId, generation);
    if (!room) return;
    if (!active) return stopTyping(io, roomId, room, socket.id);

    const userId = socket.user.id;
    const now = Date.now();
    room.typingSignals = room.typingSignals.filter((signal) => signal.time > now - 1000);
    if (room.typingSignals.length >= 32 || room.typingSignals.filter((signal) => signal.userId === userId).length >= 4) return;
    room.typingSignals.push({ userId, time: now });
    const entry = room.typing.get(socket.id);
    if (entry) return entry.timer.refresh();
    if (room.typing.size >= 32) return;
    const alreadyTyping = [...room.typing.values()].some(({ id }) => id === userId);
    const timer = setTimeout(() => stopTyping(io, roomId, room, socket.id), 5000);
    room.typing.set(socket.id, { id: userId, name: room.names[socket.id], timer });
    if (!alreadyTyping) sendTyping(io.to(roomId), roomId, room);
  });

  socket.on("chat-action", (...args) => {
    const acknowledge = args.pop();
    if (typeof acknowledge !== "function") return;
    const reject = (error) => acknowledge({ ok: false, error });
    const [payload] = args;
    if (args.length !== 1 || !payload || typeof payload !== "object" || Array.isArray(payload)) return reject("invalid-action");
    const { roomId, generation, action, messageId, version, text, emoji, active } = payload;
    const room = memberRoom(roomId, generation);
    if (!room) return reject("wrong-room");
    const userId = socket.user.id;
    const { chat } = room;
    if (limitedAction(chat, userId)) return reject("rate-limited");
    if (action === "seek") {
      if (Object.keys(payload).length !== 7 || !validReference(messageId) || !validReference(payload.mediaId) ||
        !Number.isSafeInteger(payload.hostEpoch) || !Number.isSafeInteger(payload.revision)) return reject("invalid-action");
      if (userId !== room.hostUserId) return reject("not-host");
      const target = chat.messages.find((item) => item.id === messageId);
      if (!target?.movieTime || target.deleted || target.movieTime.mediaId !== payload.mediaId ||
        !matchesMovieTime(room, socket.id, payload, target.movieTime.seconds)) return reject("unavailable");
      publishPlayback(io, roomId, room, socket.id, {
        type: "seek", currentTime: target.movieTime.seconds, sequence: room.commandSequences[socket.id] || 0,
      });
      return acknowledge({ ok: true });
    }
    if (!validReference(messageId) || !["react", "edit", "delete"].includes(action) ||
      Object.keys(payload).length !== (action === "delete" ? 5 : 6)) return reject("invalid-action");
    if (action === "react") {
      if (!emojis.includes(emoji) || typeof active !== "boolean") return reject("invalid-action");
    } else if (!Number.isSafeInteger(version) || version < 0 || (action === "edit" && !validText(text))) {
      return reject("invalid-action");
    }
    if (jsonBytes(payload) > maxPayloadBytes) return reject("invalid-action");
    const index = chat.messages.findIndex((item) => item.id === messageId);
    const previous = chat.messages[index];
    if (!previous || previous.deleted) return reject("unavailable");
    const message = { ...previous, version: previous.version + 1 };
    if (action === "react") {
      const users = previous.reactions[emoji] || [];
      if (users.includes(userId) === active) return acknowledge({ ok: true, message: previous });
      if (active && users.length >= 100) return reject("reaction-limit");
      message.reactions = { ...previous.reactions };
      if (active) message.reactions[emoji] = [...users, userId];
      else if (users.length === 1) delete message.reactions[emoji];
      else message.reactions[emoji] = users.filter((id) => id !== userId);
    } else {
      if (previous.userId !== userId) return reject("not-author");
      if (version !== previous.version) return reject("stale-version");
      if (action === "edit") {
        message.text = text;
        message.edited = true;
      } else {
        message.deleted = true;
        message.text = "";
        message.reactions = {};
        delete message.replyTo;
        delete message.movieTime;
        delete message.edited;
      }
    }
    const bytes = jsonBytes(message);
    const total = chat.bytes - jsonBytes(previous) + bytes;
    if (bytes > maxMessageBytes || total > maxRoomBytes) return reject("size-limit");
    chat.bytes = total;
    chat.messages[index] = message;
    io.to(roomId).emit("chat-update", message);
    acknowledge({ ok: true, message });
  });

  socket.on("chat-send", (...args) => {
    const acknowledge = args.pop();
    if (typeof acknowledge !== "function") return;
    const reject = (error) => acknowledge({ ok: false, error });
    const [payload] = args;
    if (args.length !== 1 || !payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !["roomId", "generation", "clientId", "text", "afterSequence", "replyTo", "movieTime"].includes(key))) return reject("invalid-message");
    const { roomId, generation, clientId, text, afterSequence, replyTo, movieTime } = payload;
    const room = memberRoom(roomId, generation);
    if (!room) return reject("wrong-room");
    const userId = socket.user.id;
    if (typeof clientId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(clientId) ||
      !validText(text) || (replyTo !== undefined && !validReference(replyTo))) return reject("invalid-message");

    const chat = room.chat;
    if (afterSequence !== undefined && (!Number.isSafeInteger(afterSequence) || afterSequence < 0 ||
      afterSequence > chat.sequence)) return reject("invalid-message");
    if (movieTime !== undefined && (!movieTime || typeof movieTime !== "object" || Array.isArray(movieTime) ||
      Object.keys(movieTime).length !== 4 || !validReference(movieTime.mediaId) || !Number.isSafeInteger(movieTime.seconds) ||
      movieTime.seconds < 0 || !Number.isSafeInteger(movieTime.revision) || !Number.isSafeInteger(movieTime.hostEpoch))) return reject("invalid-message");
    const attachment = movieTime && { mediaId: movieTime.mediaId, seconds: movieTime.seconds };
    if (jsonBytes(payload) > maxPayloadBytes) return reject("invalid-message");
    stopTyping(io, roomId, room, socket.id);
    const fingerprint = createHash("sha256").update(JSON.stringify([text, replyTo, attachment])).digest();
    const previous = chat.messages.find((message) => message.userId === userId && message.clientId === clientId);
    if (previous) {
      if (!chat.fingerprints.get(previous.id).equals(fingerprint)) return reject("id-conflict");
      return acknowledge({ ok: true, message: previous, evictedThrough: chat.evictedThrough });
    }
    if (afterSequence < chat.evictedThrough) return reject("retry-expired");
    if (replyTo && !chat.messages.some((item) => item.id === replyTo && !item.deleted)) return reject("unavailable");
    if (movieTime && !matchesMovieTime(room, socket.id, movieTime, movieTime.seconds)) return reject("movie-unavailable");

    const windowStart = Date.now() - 10000;
    const recent = chat.messages.filter((message) => message.timestamp > windowStart);
    if (recent.length >= 40 || recent.filter((message) => message.userId === userId).length >= 5) return reject("rate-limited");

    const message = { ...chatEvent(roomId, room, userId, room.names[socket.id], "text"), clientId, text,
      version: 0, deleted: false, reactions: {}, ...(replyTo && { replyTo }), ...(attachment && { movieTime: attachment }) };
    const bytes = jsonBytes(message);
    if (bytes > maxMessageBytes) return reject("invalid-message");
    chat.sequence = message.sequence;
    chat.bytes += bytes + (chat.messages.length ? 1 : 0);
    chat.messages.push(message);
    chat.fingerprints.set(message.id, fingerprint);
    while (chat.messages.length > maxMessages || chat.bytes > maxRoomBytes) {
      const removed = chat.messages.shift();
      chat.fingerprints.delete(removed.id);
      chat.evictedThrough = removed.sequence;
      chat.bytes -= jsonBytes(removed) + 1;
    }
    io.to(roomId).emit("chat-message", { ...message, evictedThrough: chat.evictedThrough });
    acknowledge({ ok: true, message, evictedThrough: chat.evictedThrough });
  });
}

module.exports = { notifyMembership, registerChatHandler, sendChatHistory, stopTyping };
