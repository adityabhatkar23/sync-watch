export function createClientClock(wallAnchor = Date.now(), monotonicNow = () => performance.now()) {
  const monotonicAnchor = monotonicNow();
  return () => wallAnchor + Math.max(0, monotonicNow() - monotonicAnchor);
}

export function measureClockSample(clientSentAt, serverReceivedAt, serverSentAt, clientReceivedAt) {
  if (![clientSentAt, serverReceivedAt, serverSentAt, clientReceivedAt].every((time) => Number.isFinite(time) && time >= 0)) return null;
  const elapsed = clientReceivedAt - clientSentAt;
  const processing = serverSentAt - serverReceivedAt;
  const rtt = elapsed - processing;
  if (elapsed < 0 || elapsed >= 5000 || processing < 0 || rtt < 0 || processing > 1000) return null;
  return { rtt, offset: ((serverReceivedAt - clientSentAt) + (serverSentAt - clientReceivedAt)) / 2 };
}

export function updateClockEstimate(previous, sample) {
  const samples = [...(previous?.samples || []), sample].slice(-8);
  const ranked = [...samples].sort((a, b) => a.rtt - b.rtt);
  const preferred = ranked.filter((value) => value.rtt <= ranked[0].rtt + 20).slice(0, 3);
  const offset = preferred.reduce((sum, value) => sum + value.offset, 0) / preferred.length;
  return {
    samples,
    rtt: ranked[0].rtt,
    offset: previous ? previous.offset + (offset - previous.offset) * 0.25 : offset,
  };
}
