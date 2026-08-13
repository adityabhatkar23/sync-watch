import { useEffect, useRef } from "react";

export function useSourceReadiness(session, source, status) {
  const report = useRef({});
  const kind = source?.kind || "local";
  const revision = source?.revision;

  useEffect(() => {
    report.current.status = status;
    report.current.queue?.();
  }, [status]);

  useEffect(() => {
    if (!session || kind === "local" || !["url", "hls", "youtube", "peer"].includes(kind)) return undefined;
    const { socket, roomId, generation, hostEpoch } = session;
    const sourceRevision = revision;
    const localRevision = session.nextRevision();
    const entry = report.current;
    let sequence = 0;
    let lastStatus;
    let statusTimer;
    let cancelled = false;

    function queueStatus() {
      if (statusTimer || cancelled || !entry.status || entry.status === lastStatus) return;
      statusTimer = setTimeout(() => {
        statusTimer = null;
        if (cancelled || !socket.connected || !entry.status || entry.status === lastStatus) return;
        lastStatus = entry.status;
        socket.emit("media-source-readiness", {
          roomId, generation, hostEpoch, sourceRevision, revision: localRevision,
          sequence: ++sequence, status: lastStatus,
        });
      }, 100);
    }

    entry.queue = queueStatus;
    queueStatus();
    return () => {
      cancelled = true;
      entry.queue = null;
      clearTimeout(statusTimer);
    };
  }, [session, kind, revision]);
}
