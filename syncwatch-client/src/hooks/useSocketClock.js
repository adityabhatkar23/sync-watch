import { useCallback, useEffect, useRef } from "react";
import { createClientClock, measureClockSample, updateClockEstimate } from "../lib/clockSync";

export function useSocketClock(socketRef) {
  const nowRef = useRef(createClientClock());
  const estimateRef = useRef(null);
  const timerRef = useRef(null);
  const generationRef = useRef(0);

  const stopClockSync = useCallback(() => {
    generationRef.current++;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    estimateRef.current = null;
  }, []);

  const startClockSync = useCallback(() => {
    stopClockSync();
    const socket = socketRef.current;
    if (!socket?.connected) return;
    const generation = generationRef.current;
    let attempts = 0;

    function probe() {
      if (generationRef.current !== generation || !socket.connected) return;
      const clientSentAt = nowRef.current();
      let completed = false;
      const timeout = attempts++ < 5 ? 250 : 30000;

      function finish(response) {
        if (completed || generationRef.current !== generation || !socket.connected) return;
        completed = true;
        clearTimeout(timerRef.current);
        if (response?.clientSentAt === clientSentAt) {
          const sample = measureClockSample(clientSentAt, response.serverReceivedAt, response.serverSentAt, nowRef.current());
          if (sample) estimateRef.current = updateClockEstimate(estimateRef.current, sample);
        }
        timerRef.current = setTimeout(probe, timeout);
      }

      timerRef.current = setTimeout(() => finish(null), 2000);
      socket.timeout(2000).emit("clock-sync", { clientSentAt }, (error, response) => finish(error ? null : response));
    }

    probe();
  }, [socketRef, stopClockSync]);

  useEffect(() => stopClockSync, [stopClockSync]);

  const clientNow = useCallback(() => nowRef.current(), []);
  const serverNow = useCallback(() => {
    const estimate = estimateRef.current;
    return estimate ? nowRef.current() + estimate.offset : null;
  }, []);

  return { estimateRef, clientNow, serverNow, startClockSync, stopClockSync };
}
