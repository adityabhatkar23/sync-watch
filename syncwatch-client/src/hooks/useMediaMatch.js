import { useEffect, useRef, useState } from "react";
import { roomSample } from "../lib/mediaSample";
import { localSample } from "../lib/mediaPreferences";

export function useMediaMatch(session, file, duration, status, preferences) {
  const [sample, setSample] = useState(null);
  const [match, setMatch] = useState(null);
  const nextSend = useRef(0);
  const readiness = useRef({});
  const id = preferences === undefined ? (sample?.file === file ? sample.id : undefined) : preferences?.id;
  const seconds = id && duration > 0 && duration <= 604800 ? Math.max(1, Math.round(duration)) : null;

  useEffect(() => {
    readiness.current.status = status;
    readiness.current.queue?.();
  }, [status]);

  useEffect(() => {
    if (!file || preferences !== undefined) return;
    const controller = new AbortController();
    let cancelled = false;
    localSample(file, controller).then((id) => {
      if (!cancelled) setSample({ file, id });
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [file, preferences]);

  useEffect(() => {
    if (!session || !file) return;
    const { socket, roomId, generation, hostEpoch } = session;
    const revision = session.nextRevision();
    const report = readiness.current;
    let statusSequence = 0;
    let lastStatus;
    let statusTimer;
    let sequence = 0;
    let cancelled = false;
    let timer;
    function queueStatus() {
      if (statusTimer || !report.status || report.status === lastStatus) return;
      statusTimer = setTimeout(() => {
        statusTimer = null;
        if (!socket.connected || !report.status || report.status === lastStatus) return;
        lastStatus = report.status;
        socket.emit("media-readiness", { roomId, generation, hostEpoch, revision, sequence: ++statusSequence, status: lastStatus });
      }, 100);
    }
    function receive(data) {
      if (data?.roomId !== roomId || data.generation !== generation || data.hostEpoch !== hostEpoch ||
        data.revision !== revision || !Number.isSafeInteger(data.sequence) || data.sequence <= sequence) return;
      sequence = data.sequence;
      clearTimeout(timer);
      const movie = data.mediaId && (data.result === "match" || data.result === "reference") &&
        Number.isSafeInteger(data.timeLimit) && data.timeLimit > 0 && data.timeLimit <= seconds
        ? { mediaId: data.mediaId, revision, hostEpoch, timeLimit: data.timeLimit } : null;
      setMatch({ session, file, id, seconds, result: data.result, movie });
    }
    async function send() {
      const sample = id ? await roomSample(id, generation).catch(() => null) : null;
      if (cancelled || !socket.connected) return;
      nextSend.current = performance.now() + 125;
      timer = setTimeout(() => setMatch({ session, file, id, seconds, result: "unavailable" }), 5000);
      socket.emit("media-sample", {
        roomId, generation, hostEpoch, revision,
        ...(sample ? { sample, duration: seconds } : { sample: id === undefined ? "checking" : "unavailable" }),
      });
      report.queue = queueStatus;
      queueStatus();
    }
    socket.on("media-match", receive);
    const wait = nextSend.current - performance.now();
    if (wait > 0) timer = setTimeout(send, wait);
    else send();
    return () => {
      cancelled = true;
      report.queue = null;
      clearTimeout(statusTimer);
      clearTimeout(timer);
      socket.off("media-match", receive);
    };
  }, [session, file, id, seconds]);

  if (!file) return { result: "no-file" };
  if (!session || id === null) return { result: "unavailable" };
  if (match?.session !== session || match.file !== file || match.id !== id || match.seconds !== seconds) return { result: "checking" };
  return { result: match.result, movie: status === "ready" ? match.movie : null };
}
