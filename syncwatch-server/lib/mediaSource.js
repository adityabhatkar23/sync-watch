const { isValidRoomId } = require("./roomCode");
const { createRateLimit } = require("./rateLimit");
const { serverNow } = require("./clock");
const { getPlaybackState } = require("./playback");
const { queueReadiness } = require("./readiness");

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const youtubeId = /^[A-Za-z0-9_-]{11}$/;

function validateMediaSource(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const keys = Object.keys(source);
  if (source.kind === "peer") {
    const { name, size, session } = source;
    return keys.length === 4 && typeof name === "string" && /^[^/\\\x00-\x1f]{1,180}$/u.test(name) &&
      Number.isSafeInteger(size) && size > 0 && typeof session === "string" && /^[a-f0-9-]{36}$/.test(session)
      ? { kind: "peer", name, size, session } : null;
  }
  if (source.kind === "local") {
    return keys.length === 1 ? { kind: "local" } : null;
  }
  if (source.kind === "youtube") {
    return keys.length === 2 && keys.includes("videoId") && typeof source.videoId === "string" &&
      youtubeId.test(source.videoId) ? { kind: "youtube", videoId: source.videoId } : null;
  }
  if (source.kind === "url" || source.kind === "hls") {
    if (keys.length !== 2 || !keys.includes("url") || typeof source.url !== "string" ||
      source.url.length > 2048) return null;
    let url;
    try { url = new URL(source.url); } catch { return null; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    if (url.protocol === "http:" && !localHosts.has(url.hostname)) return null;
    if (source.kind === "hls" && !url.pathname.toLowerCase().endsWith(".m3u8")) return null;
    url.hash = "";
    return { kind: source.kind, url: url.href };
  }
  return null;
}

function applyMediaSource(io, roomId, room, source, commandSocketId = null) {
  const now = serverNow();
  const revision = room.mediaSource.revision + 1;
  const previous = room.mediaSource.source;
  const resume = room.restored && previous.kind === source.kind && (previous.unavailable ||
    (source.kind === "peer" && !previous.session && previous.name === source.name && previous.size === source.size));
  room.mediaSource = { revision, source, updatedAt: now };
  room.peer = source.kind === "peer" ? { session: source.session, provider: commandSocketId, viewer: null } : null;
  room.media.clear();
  room.mediaHost = undefined;
  room.movie = null;
  room.restoredMovie = null;
  room.restored = !!resume;
  room.sourceMedia.clear();
  room.state.sourceRevision = revision;
  if (!resume) {
    room.state.currentTime = 0;
    room.state.playbackRate = 1;
  }
  room.state.isPlaying = false;
  room.state.updatedAt = now;
  room.state.revision++;
  io.to(roomId).emit("media-source", {
    roomId,
    generation: room.generation,
    hostEpoch: room.state.hostEpoch,
    revision,
    source,
    updatedAt: now,
  });
  io.to(roomId).emit("sync-video", {
    ...getPlaybackState(room.state, roomId, room.generation, now),
    type: "pause",
    commandSocketId,
    commandSequence: room.commandSequences?.[commandSocketId],
  });
  queueReadiness(io, roomId, room);
  room.checkpoint?.(roomId);
}

function registerMediaSourceHandler(socket, rooms, io) {
  const limited = createRateLimit(12, 10000);
  const limitedReadiness = createRateLimit(12, 1000);

  socket.on("media-source-change", (...args) => {
    const acknowledge = args.pop();
    if (typeof acknowledge !== "function") return;
    const reject = (error) => acknowledge({ ok: false, error });
    const [payload] = args;
    if (args.length !== 1 || !payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 5) return reject("invalid-source");
    const { roomId, generation, hostEpoch, sourceRevision, source } = payload;
    if (!isValidRoomId(roomId) || typeof generation !== "string" || !Number.isSafeInteger(hostEpoch) ||
      hostEpoch < 0 || !Number.isSafeInteger(sourceRevision) || sourceRevision < 0) return reject("invalid-source");
    const room = rooms[roomId];
    if (!room || room.generation !== generation || socket.data.roomId !== roomId || !socket.rooms.has(roomId) ||
      room.users[socket.id] !== socket.user.id) return reject("wrong-room");
    if (room.state.hostEpoch !== hostEpoch) return reject("stale-epoch");
    if (room.hostUserId !== socket.user.id) return reject("not-host");
    if (room.mediaSource.revision !== sourceRevision) return reject("stale-source");
    const validated = validateMediaSource(source);
    if (!validated) return reject("invalid-source");
    if (limited(socket.id)) return reject("rate-limited");
    applyMediaSource(io, roomId, room, validated, socket.id);
    acknowledge({ ok: true, revision: room.mediaSource.revision });
  });

  socket.on("media-source-readiness", (payload) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 7) return;
    const { roomId, generation, hostEpoch, sourceRevision, revision, sequence, status } = payload;
    if (!isValidRoomId(roomId) || socket.data.roomId !== roomId || !Number.isSafeInteger(hostEpoch) ||
      !Number.isSafeInteger(sourceRevision) || !Number.isSafeInteger(revision) ||
      !Number.isSafeInteger(sequence) || !["loading", "ready", "buffering", "blocked", "error"].includes(status)) return;
    const room = rooms[roomId];
    if (!room || room.users[socket.id] !== socket.user.id || room.generation !== generation ||
      room.state.hostEpoch !== hostEpoch || room.mediaSource.revision !== sourceRevision ||
      room.mediaSource.source.kind === "local") return;
    const previous = room.sourceMedia.get(socket.id);
    if (previous && (sourceRevision < previous.sourceRevision ||
      (sourceRevision === previous.sourceRevision && sequence <= previous.sequence)) || limitedReadiness(socket.id)) return;
    if (previous?.sourceRevision === sourceRevision && previous.status === status) {
      previous.sequence = sequence;
      return;
    }
    room.sourceMedia.set(socket.id, { sourceRevision, revision, sequence, status });
    queueReadiness(io, roomId, room);
  });
}

module.exports = { validateMediaSource, applyMediaSource, registerMediaSourceHandler };
