export const autoplayBlockedMessage = "Playback was blocked by your browser. Press play to continue.";

export function validPlaybackState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state) ||
    !["play", "pause", "seek"].includes(state.type) || !Number.isFinite(state.currentTime) || state.currentTime < 0) return false;
  if ([state.revision, state.generation, state.updatedAt, state.hostEpoch, state.sourceRevision].every((value) => value === undefined)) return true;
  return /^[A-HJ-NP-Z2-9]{6}$/.test(state.roomId) &&
    typeof state.generation === "string" && state.generation.length > 0 && state.generation.length <= 64 &&
    Number.isSafeInteger(state.revision) && state.revision >= 0 &&
    (state.sourceRevision === undefined || (Number.isSafeInteger(state.sourceRevision) && state.sourceRevision >= 0)) &&
    Number.isSafeInteger(state.hostEpoch) && state.hostEpoch >= 0 &&
    Number.isFinite(state.updatedAt) && state.updatedAt >= 0 &&
    typeof state.isPlaying === "boolean" && Number.isFinite(state.playbackRate) && state.playbackRate >= 0.25 && state.playbackRate <= 4;
}

export function newerPlaybackState(previous, next) {
  if (!previous?.generation) return true;
  if (next.generation !== previous.generation || next.roomId !== previous.roomId ||
    next.hostEpoch < previous.hostEpoch || next.revision < previous.revision || next.updatedAt < previous.updatedAt) return false;
  if (Number.isSafeInteger(next.sourceRevision) && Number.isSafeInteger(previous.sourceRevision) &&
    next.sourceRevision < previous.sourceRevision) return false;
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

export const driftThresholds = {
  tolerance: 0.1, settled: 0.06, seek: 0.75, maxRateAdjustment: 0.05, forceTolerance: 0.03, pausedTolerance: 0.03,
};
// YouTube's IFrame API exposes coarse positions and only discrete playback rates.
export const youtubePlaybackRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
export const youtubeDriftThresholds = {
  tolerance: 0.2, settled: 0.12, seek: 0.9, maxRateAdjustment: 0, forceTolerance: 1, pausedTolerance: 0.4,
  rates: youtubePlaybackRates,
};

export function youtubeSeekPending(startedAt, deadline, now) {
  return Number.isFinite(startedAt) && startedAt > 0 && Number.isFinite(deadline) && Number.isFinite(now) && now < deadline;
}

export function youtubeSeekSettled(startedAt, target, position, now, state) {
  return (state === 1 || state === 2) && Number.isFinite(startedAt) && Number.isFinite(target) &&
    Number.isFinite(position) && Number.isFinite(now) && now - startedAt >= 150 && Math.abs(position - target) <= 0.75;
}

function nearestSupportedRate(nominalRate, rates) {
  return rates.reduce((best, rate) =>
    Math.abs(rate - nominalRate) < Math.abs(best - nominalRate) ? rate : best, rates[0]);
}

export function youtubePlaybackCorrection({
  drift, mode, isPlaying, nominalRate, ready, buffering, seeking, force, seekCooldown = false,
}, thresholds = youtubeDriftThresholds) {
  const rates = thresholds.rates || youtubePlaybackRates;
  const nominal = nearestSupportedRate(nominalRate, rates);
  if (!ready || buffering || seeking) return { mode: "waiting", rate: nominal, seek: false };
  if (seekCooldown) return { mode: "waiting", rate: nominal, seek: false };
  const magnitude = Math.abs(drift);
  if (!isPlaying) {
    return magnitude > thresholds.pausedTolerance
      ? { mode: "seek", rate: nominal, seek: true }
      : { mode: "idle", rate: nominal, seek: false };
  }
  if ((force && magnitude > thresholds.forceTolerance) || (magnitude > thresholds.seek && !seekCooldown)) {
    return { mode: "seek", rate: nominal, seek: true };
  }
  const band = mode === "rate" ? thresholds.settled : thresholds.tolerance;
  if (magnitude <= band) return { mode: "idle", rate: nominal, seek: false };
  const current = rates.indexOf(nominal);
  const nextIndex = Math.max(0, Math.min(rates.length - 1, current + (drift > 0 ? 1 : -1)));
  const rate = rates[nextIndex];
  if (rate === nominal) return { mode: "idle", rate: nominal, seek: false };
  return { mode: "rate", rate, seek: false };
}

export function playbackCorrection({ drift, mode, isPlaying, nominalRate, ready, buffering, seeking, force }, thresholds = driftThresholds) {
  if (!ready || buffering || seeking) return { mode: "waiting", rate: nominalRate, seek: false };
  const magnitude = Math.abs(drift);
  const forceTolerance = thresholds.forceTolerance ?? 0.03;
  const pausedTolerance = thresholds.pausedTolerance ?? 0.03;
  if ((force && magnitude > forceTolerance) || (!isPlaying && magnitude > pausedTolerance) || magnitude > thresholds.seek) {
    return { mode: "seek", rate: nominalRate, seek: true };
  }
  if (!isPlaying || magnitude <= (mode === "rate" ? thresholds.settled : thresholds.tolerance) ||
    thresholds.maxRateAdjustment <= 0) {
    return { mode: "idle", rate: nominalRate, seek: false };
  }
  const adjustment = Math.sign(drift) * Math.min(thresholds.maxRateAdjustment, Math.max(0.01, magnitude * 0.2));
  return { mode: "rate", rate: nominalRate * (1 + adjustment), seek: false };
}
