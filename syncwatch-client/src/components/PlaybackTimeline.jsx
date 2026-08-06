import { useEffect, useRef, useState } from "react";

function clock(seconds) {
  if (!Number.isFinite(seconds)) return "--:--";
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = String(Math.floor(value / 60) % 60).padStart(2, "0");
  return `${hours ? `${hours}:` : ""}${minutes}:${String(value % 60).padStart(2, "0")}`;
}

export function PlaybackTimeline({ videoRef, enabled, seek, onScrub }) {
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [ranges, setRanges] = useState([]);
  const [seekable, setSeekable] = useState(false);
  const [remaining, setRemaining] = useState(false);
  const [hover, setHover] = useState(null);
  const [preview, setPreview] = useState(null);
  const drag = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    const update = () => {
      const length = Number.isFinite(video.duration) ? video.duration : 0;
      setTime(video.currentTime);
      setDuration(length);
      setSeekable(length > 0 && video.seekable.length > 0);
      const buffered = video.buffered;
      setRanges(length ? Array.from({ length: buffered.length }, (_, i) => ({
        left: `${buffered.start(i) / length * 100}%`, width: `${(buffered.end(i) - buffered.start(i)) / length * 100}%`,
      })) : []);
    };
    const events = ["timeupdate", "progress", "durationchange", "canplay", "emptied", "seeked"];
    update();
    for (const event of events) video.addEventListener(event, update);
    return () => { for (const event of events) video.removeEventListener(event, update); };
  }, [videoRef]);

  const interactive = enabled && seekable;
  const shown = preview ?? time;
  const position = (event) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - left) / width)) * duration;
  };
  const cancel = () => {
    drag.current = null;
    onScrub(false);
    setPreview(null);
    setHover(null);
  };
  const keys = (event) => {
    if (!interactive) return;
    const targets = { Home: 0, End: duration, ArrowLeft: time - 5, ArrowRight: time + 5, ArrowUp: time + 5, ArrowDown: time - 5, PageUp: time + duration / 10, PageDown: time - duration / 10 };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    seek(targets[event.key]);
  };

  return (
    <>
      <div role="slider" aria-label="Seek" aria-disabled={!interactive} tabIndex={interactive ? 0 : -1}
        aria-valuemin={0} aria-valuemax={duration} aria-valuenow={Math.min(shown, duration)} aria-valuetext={`${clock(shown)} of ${clock(duration || NaN)}`}
        className={`player-timeline ${interactive ? "cursor-pointer" : "cursor-default"}`} onKeyDown={keys}
        onPointerDown={(event) => {
          if (!interactive || !event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, src: videoRef.current.currentSrc };
          onScrub(true);
          setPreview(position(event));
        }}
        onPointerMove={(event) => {
          if (drag.current?.id === event.pointerId) setPreview(position(event));
          else if (duration && event.pointerType === "mouse") setHover(position(event));
        }}
        onPointerLeave={() => setHover(null)} onPointerCancel={cancel} onLostPointerCapture={cancel}
        onPointerUp={(event) => {
          if (event.pointerId !== drag.current?.id) return;
          if (interactive && drag.current.src === videoRef.current.currentSrc) seek(position(event));
          cancel();
        }}>
        <div className="player-rail">
          {ranges.map((range, index) => <span key={index} className="absolute h-full bg-white/35" style={range} />)}
          <span className="absolute h-full bg-ice-blue" style={{ width: `${duration ? Math.min(100, shown / duration * 100) : 0}%` }}>
            {duration > 0 && <span className="absolute right-0 top-1/2 size-3 -translate-y-1/2 translate-x-1/2 rounded-full bg-ice-blue shadow" />}
          </span>
        </div>
        {duration > 0 && (preview ?? hover) !== null && <span className="player-preview" style={{ left: `clamp(3rem, ${(preview ?? hover) / duration * 100}%, 100% - 3rem)` }}>{clock(preview ?? hover)}</span>}
      </div>
      <button type="button" className="player-time" aria-label={remaining ? "Show elapsed time" : "Show remaining time"} onClick={() => setRemaining(!remaining)}>
        {remaining && duration ? `−${clock(duration - shown)}` : clock(shown)} <span className="text-white/60">/</span> <span className="text-zinc-300">{clock(duration || NaN)}</span>
      </button>
    </>
  );
}
