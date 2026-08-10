const { isValidRoomId } = require("./roomCode");
const { createRateLimit } = require("./rateLimit");

const priority = ["no-file", "loading", "checking", "error", "blocked", "buffering", "warning", "ready"];

function statusOf(media, shared) {
  if (shared) return shared === "loading" ? "loading" : shared;
  if (!media) return "no-file";
  if (media.status !== "ready") return media.status || "loading";
  if (media.result === "checking") return "checking";
  return media.result === "match" || media.result === "reference" ? "ready" : "warning";
}

function queueReadiness(io, roomId, room) {
  if (room.readinessTimer || !room.names) return;
  room.readinessTimer = setTimeout(() => {
    room.readinessTimer = null;
    const users = new Map();
    const sharedKind = room.mediaSource?.source?.kind && room.mediaSource.source.kind !== "local"
      ? room.mediaSource.source.kind : null;
    for (const [id, userId] of Object.entries(room.users)) {
      const media = room.media.get(id);
      const record = sharedKind ? room.sourceMedia?.get(id) : null;
      const shared = sharedKind
        ? record?.sourceRevision === room.mediaSource.revision ? record.status : "loading"
        : null;
      const status = statusOf(media, shared);
      const previous = users.get(userId);
      if (priority.indexOf(status) > priority.indexOf(previous?.status)) {
        users.set(userId, {
          id: userId, role: userId === room.hostUserId ? "host" : "viewer",
          name: room.names[id], connected: true, status,
          ...(!sharedKind && (status === "ready" || status === "warning") && { match: media.result }),
        });
      }
    }
    const participants = Array.from(users.values());
    const reconnecting = Array.from(room.recovery, ([id, { name }]) => ({ id, name, role: "viewer", connected: false }));
    const { hostEpoch } = room.state;
    const summary = JSON.stringify([hostEpoch, room.locked, room.mediaSource?.revision, participants, reconnecting]);
    if (room.lastReadiness === summary) return;
    room.lastReadiness = summary;
    const ready = participants.filter(({ status }) => status === "ready" || status === "warning").length;
    io?.to?.(roomId)?.emit?.("room-readiness", {
      roomId, generation: room.generation, hostEpoch, sequence: ++room.readinessSequence, ready, participants,
      locked: room.locked, reconnecting,
    });
  }, 100);
}

function registerReadinessHandler(socket, rooms, io) {
  const limited = createRateLimit(12, 1000);
  socket.on("media-readiness", (payload) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 6) return;
    const { roomId, generation, hostEpoch, revision, sequence, status } = payload;
    if (!isValidRoomId(roomId) || socket.data.roomId !== roomId || !Number.isSafeInteger(sequence) ||
      !["loading", "ready", "buffering", "blocked", "error"].includes(status)) return;
    const room = rooms[roomId];
    if (!room || room.users[socket.id] !== socket.user.id || room.generation !== generation || room.state.hostEpoch !== hostEpoch) return;
    const media = room.media.get(socket.id);
    if (!media || media.revision !== revision || sequence <= (media.sequence || 0) || limited(socket.id)) return;
    media.sequence = sequence;
    if (media.status === status) return;
    media.status = status;
    queueReadiness(io, roomId, room);
  });
}

module.exports = { queueReadiness, registerReadinessHandler };
