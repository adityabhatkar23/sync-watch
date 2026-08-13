const { isValidRoomId } = require("./roomCode");
const { createRateLimit } = require("./rateLimit");
const { queueReadiness } = require("./readiness");
const { randomUUID } = require("crypto");

function compare(media, host) {
  if (media.sample === "checking" || media.sample === "unavailable") return media.sample;
  if (!host) return "no-host-file";
  if (media === host) return "reference";
  if (host.sample === "checking" || host.sample === "unavailable") return host.sample;
  const durationsKnown = media.duration !== null && host.duration !== null;
  if (durationsKnown && Math.abs(media.duration - host.duration) > 2) return "incompatible";
  if (media.sample === host.sample) return "match";
  return durationsKnown ? "similar" : "unavailable";
}

function updateMediaMatches(io, roomId, room, changedId) {
  const previous = room.mediaHost;
  if (!changedId || room.users[changedId] === room.hostUserId) {
    // Host tabs are ordered by join, independent of which file finishes hashing first.
    room.mediaHost = Object.keys(room.users).find((id) => room.users[id] === room.hostUserId && room.media.has(id));
  }
  const host = room.media.get(room.mediaHost);
  const expected = room.restoredMovie;
  const wrongFile = expected && host && (expected.sample !== host.sample || Math.abs(expected.duration - host.duration) > 2);
  if (!wrongFile && host?.duration && (room.movie?.sample !== host.sample || Math.abs(room.movie.duration - host.duration) > 2)) {
    room.movie = { id: randomUUID(), sample: host.sample, duration: host.duration };
    room.checkpoint?.(roomId);
  }
  const { hostEpoch } = room.state;
  const sequence = ++room.mediaSequence;
  function send(media, id) {
    const result = wrongFile && host.duration ? "incompatible" : compare(media, host);
    const mediaId = host?.duration && media.duration && (result === "reference" || result === "match") ? room.movie.id : null;
    const timeLimit = mediaId ? Math.min(host.duration, media.duration) : null;
    if (media.result === result && media.hostEpoch === hostEpoch && media.mediaId === mediaId && media.timeLimit === timeLimit) return;
    media.result = result;
    media.hostEpoch = hostEpoch;
    media.mediaId = mediaId;
    media.timeLimit = timeLimit;
    io.to(id).emit("media-match", { roomId, generation: room.generation, hostEpoch, revision: media.revision, sequence, result, mediaId, timeLimit });
  }
  if (!changedId || previous !== room.mediaHost || changedId === room.mediaHost) room.media.forEach(send);
  else send(room.media.get(changedId), changedId);
}

function matchesMovieTime(room, socketId, context, seconds) {
  const media = room.media.get(socketId);
  const host = room.media.get(room.mediaHost);
  return Boolean(media?.mediaId && media.mediaId === context.mediaId && host?.mediaId === media.mediaId &&
    context.hostEpoch === room.state.hostEpoch && context.revision === media.revision &&
    Number.isSafeInteger(seconds) && seconds >= 0 && seconds < media.duration && seconds < host.duration);
}

function registerMediaHandler(socket, rooms, io) {
  const limited = createRateLimit(12, 1000);
  let lastRevision = 0;
  socket.on("media-sample", (payload) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const { roomId, generation, hostEpoch, revision, sample, duration } = payload;
    if (!isValidRoomId(roomId) || socket.data.roomId !== roomId || !Number.isSafeInteger(revision) || revision <= lastRevision) return;
    const room = rooms[roomId];
    if (!room || room.users[socket.id] !== socket.user.id || generation !== room.generation || hostEpoch !== room.state.hostEpoch) return;
    if (sample === "checking" || sample === "unavailable") {
      if (Object.keys(payload).length !== 5) return;
    } else if (typeof sample !== "string" || sample.length !== 67 || !/^v1:[a-f0-9]{64}$/.test(sample) ||
      (duration !== null && (!Number.isSafeInteger(duration) || duration < 1 || duration > 604800)) || Object.keys(payload).length !== 6) return;
    if (limited(socket.id)) return;
    lastRevision = revision;
    room.media.set(socket.id, { revision, sample, duration });
    updateMediaMatches(io, roomId, room, socket.id);
    queueReadiness(io, roomId, room);
  });
}

module.exports = { registerMediaHandler, updateMediaMatches, matchesMovieTime };
