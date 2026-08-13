import { useEffect, useRef, useState } from "react";
import { rangeReader, serveRanges } from "../lib/peerRanges";

function remoteFile(source, channel) {
  const reader = rangeReader(channel, source.size);
  let budget = 16 * 1024 * 1024;
  return {
    ...source, reader,
    slice(start, end) {
      return { async arrayBuffer() {
        budget -= end - start;
        if (budget < 0) throw new Error("Subtitle read limit reached. Use external subtitles.");
        return (await reader.read(start, end)).buffer;
      } };
    },
  };
}

export function usePeer(room, source, loadFile, clear, change) {
  const consent = useRef(null);
  const stopRef = useRef(null);
  const [status, setStatus] = useState("");
  const [provider, setProvider] = useState(false);
  const socket = room?.socket;
  const generation = room?.generation;
  const roomId = room?.roomId;
  const session = source?.session;
  const revision = source?.revision;
  useEffect(() => {
    if (!session || !socket) return;
    const scope = { generation, roomId, session, revision };
    const file = consent.current?.session === session ? consent.current.file : null;
    const send = (action, extra) => socket.timeout(6000).emitWithAck("peer", { ...scope, action, ...extra });
    let disposed = false, pc, timer, stats, joined;
    function close() {
      clearTimeout(timer);
      clearInterval(stats);
      const old = pc;
      pc = null;
      old?.close();
    }
    function ended(id) {
      if (disposed || session !== id) return;
      close();
      if (!file) clear();
      setStatus(file ? "Available for one viewer" : "Unavailable");
    }
    function fail() {
      if (disposed) return;
      ended(session);
      if (!file && socket.connected) send("stop").catch(() => {});
    }
    async function start(message) {
      const { iceServers } = await joined;
      if (disposed) return;
      close();
      const connection = new RTCPeerConnection({ iceServers });
      pc = connection;
      timer = setTimeout(fail, 25000);
      connection.onconnectionstatechange = () => {
        if (pc === connection && connection.connectionState === "failed") fail();
      };
      function setup(channel) {
        channel.addEventListener("close", () => { if (pc === connection) fail(); });
        channel.onopen = () => {
          if (pc !== connection) return;
          clearTimeout(timer);
          setStatus("Buffering");
          if (file) serveRanges(channel, file, connection.sctp.maxMessageSize);
          else loadFile(remoteFile(source, channel));
          let previous = 0;
          stats = setInterval(async () => {
            const report = await connection.getStats();
            if (pc !== connection) return;
            for (const row of report.values()) {
              if (row.type !== "candidate-pair" || !row.nominated || row.state !== "succeeded") continue;
              const relay = [row.localCandidateId, row.remoteCandidateId].some(id => report.get(id)?.candidateType === "relay");
              const bytes = file ? row.bytesSent : row.bytesReceived;
              setStatus((relay ? "Relay" : "Direct") + " · " + ((bytes - previous) / 125000).toFixed(1) + " Mbps");
              previous = bytes;
            }
          }, 1000);
        };
      }
      if (file) {
        connection.ondatachannel = e => setup(e.channel);
        await connection.setRemoteDescription({ type: "offer", sdp: message.sdp });
      } else setup(connection.createDataChannel("file", { priority: "low" }));
      await connection.setLocalDescription();
      for (let n = 0; n < 60 && pc === connection && connection.iceGatheringState !== "complete"; n++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (pc !== connection) return;
      const result = await send(file ? "answer" : "offer", { sdp: connection.localDescription.sdp, target: message?.from });
      if (!result.ok && pc === connection) fail();
    }
    function description(data) {
      if (data.session !== session || data.revision !== revision || data.generation !== generation) return;
      if (file && data.action === "offer") start(data).catch(fail);
      if (!file && data.action === "answer") pc?.setRemoteDescription({ type: "answer", sdp: data.sdp }).catch(fail);
    }
    socket.on("peer-description", description);
    socket.on("peer-ended", ended);
    queueMicrotask(() => {
      if (disposed) return;
      setProvider(Boolean(file));
      setStatus("Connecting");
      clear();
    });
    joined = send("join").then(result => {
      if (!result.ok || Boolean(file) !== result.provider) throw new Error("Unavailable");
      return result;
    });
    joined.then(() => {
      if (disposed) return;
      if (!file) return start();
      setStatus("Available for one viewer");
      loadFile(file);
    }).catch(fail);
    stopRef.current = () => {
      close();
      consent.current = null;
      if (socket.connected) send("stop").catch(() => {});
      disposed = true;
      clear();
      setStatus("Unavailable");
      setProvider(false);
    };
    return () => {
      disposed = true;
      close();
      socket.off("peer-description", description);
      socket.off("peer-ended", ended);
      clear();
      if (consent.current?.session === session) consent.current = null;
    };
  }, [socket, generation, roomId, session, revision, source, loadFile, clear]);
  return { status, provider, stop: () => stopRef.current?.(), async share(file) {
    const session = crypto.randomUUID();
    consent.current = { session, file };
    const result = await change({ kind: "peer", name: file.name, size: file.size, session });
    if (!result.ok && consent.current?.session === session) consent.current = null;
    return result;
  } };
}
