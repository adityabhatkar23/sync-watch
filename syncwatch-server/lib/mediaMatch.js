const { isValidRoomId } = require("./roomCode");
const { createRateLimit } = require("./rateLimit");
const { queueReadiness } = require("./readiness");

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
  const { hostEpoch } = room.state;
  const sequence = ++room.mediaSequence;
  function send(media, id) {
    const result = compare(media, host);
    if (media.result === result && media.hostEpoch === hostEpoch) return;
    media.result = result;
    media.hostEpoch = hostEpoch;
    io.to(id).emit("media-match", { roomId, generation: room.generation, hostEpoch, revision: media.revision, sequence, result });
  }
  if (!changedId || previous !== room.mediaHost || changedId === room.mediaHost) room.media.forEach(send);
  else send(room.media.get(changedId), changedId);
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

module.exports = { registerMediaHandler, updateMediaMatches };
