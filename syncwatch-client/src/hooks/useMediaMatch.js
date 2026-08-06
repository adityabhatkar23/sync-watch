import { useEffect, useRef, useState } from "react";
import { roomSample, sampleMedia } from "../lib/mediaSample";

export function useMediaMatch(session, file, duration, status) {
  const [sample, setSample] = useState(null);
  const [match, setMatch] = useState(null);
  const nextSend = useRef(0);
  const readiness = useRef({});
  const id = sample?.file === file ? sample.id : undefined;
  const seconds = id && duration > 0 && duration <= 604800 ? Math.max(1, Math.round(duration)) : null;

  useEffect(() => {
    readiness.current.status = status;
    readiness.current.queue?.();
  }, [status]);

  useEffect(() => {
    if (!file) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setSample({ file, id: null });
    }, 10000);
    sampleMedia(file, controller.signal).catch(() => null).then((id) => {
      clearTimeout(timeout);
      if (!controller.signal.aborted) setSample({ file, id });
    });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [file]);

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
      setMatch({ session, file, seconds, result: data.result });
    }
    async function send() {
      const sample = id ? await roomSample(id, generation).catch(() => null) : null;
      if (cancelled || !socket.connected) return;
      nextSend.current = performance.now() + 125;
      timer = setTimeout(() => setMatch({ session, file, seconds, result: "unavailable" }), 5000);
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

  if (!file) return "no-file";
  if (!session || id === null) return "unavailable";
  return match?.session === session && match.file === file && match.seconds === seconds ? match.result : "checking";
}
