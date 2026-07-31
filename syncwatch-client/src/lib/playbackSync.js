export function validPlaybackState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state) ||
    !["play", "pause", "seek"].includes(state.type) || !Number.isFinite(state.currentTime) || state.currentTime < 0) return false;
  if ([state.revision, state.generation, state.updatedAt, state.hostEpoch].every((value) => value === undefined)) return true;
  return /^[A-HJ-NP-Z2-9]{6}$/.test(state.roomId) &&
    typeof state.generation === "string" && state.generation.length > 0 && state.generation.length <= 64 &&
    Number.isSafeInteger(state.revision) && state.revision >= 0 &&
    Number.isSafeInteger(state.hostEpoch) && state.hostEpoch >= 0 &&
    Number.isFinite(state.updatedAt) && state.updatedAt >= 0 &&
    typeof state.isPlaying === "boolean" && Number.isFinite(state.playbackRate) && state.playbackRate >= 0.25 && state.playbackRate <= 4;
}

export function newerPlaybackState(previous, next) {
  if (!previous?.generation) return true;
  if (next.generation !== previous.generation || next.roomId !== previous.roomId ||
    next.hostEpoch < previous.hostEpoch || next.revision < previous.revision || next.updatedAt < previous.updatedAt) return false;
  if (next.revision > previous.revision) return true;
  const expected = expectedPlaybackTime(previous, next.updatedAt, 0, Infinity);
  return next.updatedAt > previous.updatedAt && next.hostEpoch === previous.hostEpoch &&
    next.isPlaying === previous.isPlaying && next.playbackRate === previous.playbackRate && Math.abs(next.currentTime - expected) < 0.001;
}

export function expectedPlaybackTime(state, estimatedServerNow, clientNow, duration) {
  const elapsed = estimatedServerNow === null || state.updatedAt === undefined
    ? (clientNow - state.receivedAt) / 1000
    : (estimatedServerNow - state.updatedAt) / 1000;
  const target = state.currentTime + (state.isPlaying ? Math.max(0, elapsed) * (state.playbackRate || 1) : 0);
  return Math.max(0, Number.isFinite(duration) ? Math.min(target, duration) : target);
}
