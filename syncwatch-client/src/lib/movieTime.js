export function clock(seconds) {
  if (!Number.isFinite(seconds)) return "--:--";
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = String(Math.floor(value / 60) % 60).padStart(2, "0");
  return `${hours ? `${hours}:` : ""}${minutes}:${String(value % 60).padStart(2, "0")}`;
}

export function moviePosition(movie, video, isCurrent, target) {
  if (!movie || !video || !isCurrent() || video.error || video.seeking || video.readyState < 3 ||
    !Number.isFinite(video.duration) || video.duration <= 0 || video.duration > 604800) return null;
  const { mediaId, revision, hostEpoch, timeLimit } = movie;
  const seconds = target ? target.seconds : Math.floor(video.currentTime);
  if ((target && target.mediaId !== mediaId) || !Number.isSafeInteger(seconds) || seconds < 0 ||
    seconds >= video.duration || seconds >= timeLimit) return null;
  return { mediaId, revision, hostEpoch, seconds };
}
