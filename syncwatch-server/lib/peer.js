const { buildIceServers } = require("./ice");
const { createRateLimit } = require("./rateLimit");
const { isValidRoomId } = require("./roomCode");

function leavePeer(io, room, id) {
  const peer = room.peer;
  if (!peer || (id !== peer.provider && id !== peer.viewer)) return;
  if (id === peer.provider) peer.provider = null;
  if (peer.viewer !== id && peer.viewer) io.to(peer.viewer).emit("peer-ended", peer.session);
  if (peer.provider) io.to(peer.provider).emit("peer-ended", peer.session);
  peer.viewer = null;
}

function registerPeer(socket, rooms, io, ice) {
  const limited = createRateLimit(24, 10000);
  socket.on("peer", (data, ack) => {
    if (typeof ack !== "function") return;
    const reject = () => ack({ ok: false });
    if (!data || !isValidRoomId(data.roomId) || limited(socket.id)) return reject();
    const { roomId, generation, revision, session, action, sdp } = data;
    const room = rooms[roomId];
    const peer = room?.peer;
    if (!peer || room.generation !== generation || room.mediaSource.revision !== revision ||
      peer.session !== session || socket.data.roomId !== roomId || !socket.rooms.has(roomId) ||
      room.users[socket.id] !== socket.user.id) return reject();
    if (!peer.provider && action === "resume" && peer.recovery?.key && peer.recovery.key === socket.data.sessionKey &&
        peer.recovery.until > Date.now()) {
      peer.provider = socket.id;
      peer.recovery = null;
      socket.to(roomId).emit("peer-available", session);
    }
    if (!peer.provider) return reject();
    const provider = peer.provider === socket.id;
    if (action === "join" || (action === "resume" && provider)) {
      if (!provider && peer.viewer && peer.viewer !== socket.id) return reject();
      if (!provider) peer.viewer = socket.id;
      return ack({ ok: true, provider, iceServers: buildIceServers(ice, socket.user.id) });
    }
    if (!provider && peer.viewer !== socket.id) return reject();
    if (action === "stop") {
      leavePeer(io, room, socket.id);
      return ack({ ok: true });
    }
    const target = provider ? peer.viewer : peer.provider;
    if (!target || !room.users[target] || action !== (provider ? "answer" : "offer") ||
        data.target !== undefined && data.target !== target ||
        typeof sdp !== "string" || Buffer.byteLength(sdp) > 16384 || !sdp.startsWith("v=0\r\n") ||
        !/^m=application /m.test(sdp) || /^m=(?!application )/m.test(sdp) ||
        (sdp.match(/^a=candidate:/gm) || []).length > 32) return reject();
    io.to(target).emit("peer-description", { session, revision, generation, action, sdp, from: socket.id });
    ack({ ok: true });
  });
}

module.exports = { leavePeer, registerPeer };
