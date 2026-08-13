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

export function usePeer(room, source, loadFile, clear, change, videoRef) {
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
    const selected = consent.current;
    const file = selected?.session === session && selected.generation === generation &&
      selected.revision === revision ? selected.file : null;
    if (file) clearTimeout(selected.expiry);
    const send = (action, extra) => socket.timeout(6000).emitWithAck("peer", { ...scope, action, ...extra });
    let disposed = false, pc, timer, stats, joined, retry;
    let attempts = 0, epoch = 0;
    function close(invalidate = true) {
      if (invalidate) epoch++;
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
      if (!file && socket.connected) {
        send("stop").catch(() => {});
        if (++attempts <= 2) {
          clearTimeout(retry);
          retry = setTimeout(connect, attempts * 1500);
        }
      }
    }
    function start(message) {
      const current = ++epoch;
      negotiate(message, current).catch(() => {
        if (current === epoch) fail();
      });
    }
    async function negotiate(message, current) {
      const { iceServers } = await joined;
      if (disposed || current !== epoch) return;
      close(false);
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
          setStatus("Connected");
          if (file) serveRanges(channel, file, connection.sctp.maxMessageSize);
          else loadFile(remoteFile(source, channel));
          let previous = 0, last = performance.now();
          stats = setInterval(async () => {
            const report = await connection.getStats().catch(() => null);
            if (!report || pc !== connection) return;
            const pair = [...report.values()].find(row => row.type === "transport")?.selectedCandidatePairId;
            for (const row of report.values()) {
              if (row.id !== pair) continue;
              if (row.type !== "candidate-pair" || !row.nominated || row.state !== "succeeded") continue;
              const relay = [row.localCandidateId, row.remoteCandidateId].some(id => report.get(id)?.candidateType === "relay");
              const bytes = file ? row.bytesSent : row.bytesReceived;
              const now = performance.now();
              const rate = Math.max(0, bytes - previous) / (125 * (now - last));
              const video = videoRef.current;
              let ahead = 0;
              for (let i = 0; video && i < video.buffered.length; i++) {
                if (video.buffered.start(i) <= video.currentTime) ahead = Math.max(0, video.buffered.end(i) - video.currentTime);
              }
              setStatus([relay ? "Relay" : "Direct", rate.toFixed(1) + " Mbps",
                !file && Math.floor(ahead) + "s loaded"].filter(Boolean).join(" · "));
              last = now;
              previous = bytes;
            }
          }, 1000);
        };
      }
      if (file) {
        connection.ondatachannel = ({ channel }) => {
          if (channel.label !== "file" || !channel.ordered || channel.maxRetransmits !== null ||
              channel.maxPacketLifeTime !== null || pc !== connection) return channel.close();
          connection.ondatachannel = event => event.channel.close();
          setup(channel);
        };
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
      if (file && data.action === "offer") start(data);
      const connection = pc;
      if (!file && data.action === "answer") pc?.setRemoteDescription({ type: "answer", sdp: data.sdp }).catch(() => { if (connection === pc) fail(); });
    }
    socket.on("peer-description", description);
    socket.on("peer-ended", ended);
    queueMicrotask(() => {
      if (disposed) return;
      setProvider(Boolean(file));
      setStatus("Connecting");
      clear();
    });
    function connect() {
      if (disposed || !socket.connected) return;
      const current = ++epoch;
      joined = send(file ? "resume" : "join").then(result => {
        if (!result.ok || Boolean(file) !== result.provider) throw new Error("Unavailable");
        return result;
      });
      joined.then(() => {
        if (disposed || (!file && current !== epoch)) return;
        if (!file) return start();
        setStatus("Available for one viewer");
        loadFile(file);
      }).catch(() => { if (current === epoch) fail(); });
    }
    function available(id) {
      if (!file && id === session && !pc) {
        clearTimeout(retry);
        connect();
      }
    }
    socket.on("peer-available", available);
    connect();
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
      clearTimeout(retry);
      stopRef.current = null;
      socket.off("peer-available", available);
      socket.off("peer-description", description);
      socket.off("peer-ended", ended);
      clear();
      if (consent.current === selected && selected) {
        if (socket.connected) consent.current = null;
        else selected.expiry = setTimeout(() => {
          if (consent.current === selected) consent.current = null;
        }, 15000);
      }
    };
  }, [socket, generation, roomId, session, revision, source, loadFile, clear, videoRef]);
  return { status, provider, stop: () => stopRef.current?.(), async share(file) {
    const session = crypto.randomUUID();
    consent.current = { session, file, generation, revision: revision + 1 };
    const result = await change({ kind: "peer", name: file.name, size: file.size, session });
    if (!result.ok && consent.current?.session === session) consent.current = null;
    return result;
  } };
}
