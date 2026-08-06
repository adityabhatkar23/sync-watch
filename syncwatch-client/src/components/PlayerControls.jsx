import { useEffect, useState } from "react";
import { Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, Volume1, Volume2, VolumeX } from "lucide-react";
import { PlaybackTimeline } from "./PlaybackTimeline";

export function Control({ label, children, ...props }) {
  return <button type="button" className="player-control" aria-label={label} title={label} {...props}>{children}</button>;
}

function Volume({ videoRef }) {
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    const video = videoRef.current;
    try {
      const saved = parseFloat(localStorage.getItem("syncwatch.volume"));
      if (saved >= 0 && saved <= 1) video.volume = saved;
    } catch { /* Storage may be disabled. */ }
    const update = () => {
      setVolume(video.volume);
      setMuted(video.muted || video.volume === 0);
      try { localStorage.setItem("syncwatch.volume", String(video.volume)); } catch { /* Session only. */ }
    };
    update();
    video.addEventListener("volumechange", update);
    return () => video.removeEventListener("volumechange", update);
  }, [videoRef]);

  return (
    <div className="player-volume flex items-center">
      <Control label={muted ? "Unmute" : "Mute"} onClick={() => {
        const video = videoRef.current;
        if (!video.volume) video.volume = 0.5;
        video.muted = !muted;
      }}>{muted ? <VolumeX /> : volume < 0.5 ? <Volume1 /> : <Volume2 />}</Control>
      <input type="range" aria-label="Volume" min="0" max="100" value={muted ? 0 : Math.round(volume * 100)}
        className="w-20 cursor-pointer accent-ice-blue" onChange={(event) => {
          videoRef.current.volume = Number(event.target.value) / 100;
          videoRef.current.muted = false;
        }} />
    </div>
  );
}

export function PlayerControls({ videoRef, playerRef, media, isHost, playbackError, hasSubtitles }) {
  const [paused, setPaused] = useState(true);
  const [ended, setEnded] = useState(false);
  const [ready, setReady] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [error, setError] = useState("");
  const enabled = isHost && ready && !media.loading;
  const resume = !isHost && paused && /press play/i.test(playbackError || media.error);

  useEffect(() => {
    const video = videoRef.current;
    const update = (event) => {
      setPaused(video.paused);
      setEnded(video.ended);
      setReady(video.readyState >= 1 && !video.error);
      setWaiting(!video.error && (video.seeking || (!video.paused && video.readyState < 3)));
      if (["emptied", "playing", "seeked"].includes(event?.type)) setError("");
    };
    const events = ["play", "playing", "pause", "ended", "waiting", "stalled", "canplay", "loadedmetadata", "emptied", "seeking", "seeked", "error"];
    update();
    for (const name of events) video.addEventListener(name, update);
    const change = () => setFullscreen(document.fullscreenElement === playerRef.current);
    document.addEventListener("fullscreenchange", change);
    return () => {
      for (const name of events) video.removeEventListener(name, update);
      document.removeEventListener("fullscreenchange", change);
    };
  }, [videoRef, playerRef]);

  const seek = (time) => {
    if (!enabled || !Number.isFinite(time)) return;
    const video = videoRef.current;
    const target = Math.max(0, Math.min(video.duration, time));
    const ranges = video.seekable;
    try {
      for (let i = 0; i < ranges.length; i++) {
        if (target >= ranges.start(i) && target <= ranges.end(i)) {
          video.currentTime = target;
          return true;
        }
      }
      setError("That position is not available yet. Try again when the video is ready.");
    } catch {
      setError("Unable to seek. Check the file and try again.");
    }
  };
  const toggle = async () => {
    if (!enabled && !resume) return;
    const video = videoRef.current;
    if (!video.paused) return video.pause();
    if (video.ended && !seek(0)) return;
    try { await video.play(); } catch (err) {
      if (err.name !== "AbortError") setError("Unable to start playback. Press play or choose another video.");
    }
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await playerRef.current.requestFullscreen();
    } catch { setError("Fullscreen is unavailable in this browser."); }
  };
  const feedback = error || (fullscreen && (media.error || playbackError));
  const status = media.loading ? fullscreen && media.loading : waiting && "Buffering…";
  return (
    <div className="player-overlay absolute inset-0 z-10 overflow-hidden text-accent-white" data-scrubbing={scrubbing}>
      <div className="absolute inset-0" onClick={toggle} />
      <div className="player-feedback">
        {feedback ? <p role="alert">{feedback}</p> : status && <p role="status">{status}</p>}
      </div>
      <div className="player-bar" data-subtitles={hasSubtitles}>
        <div className="player-transport flex items-center">
          <Control label={ended ? "Replay" : paused ? "Play" : "Pause"} disabled={!enabled && !resume} onClick={toggle}>
            {ended ? <RotateCcw /> : paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
          </Control>
          <Control label="Back 10 seconds" disabled={!enabled} onClick={() => seek(videoRef.current.currentTime - 10)}><RotateCcw /><span>10</span></Control>
          <Control label="Forward 10 seconds" disabled={!enabled} onClick={() => seek(videoRef.current.currentTime + 10)}><RotateCw /><span>10</span></Control>
        </div>
        <Volume videoRef={videoRef} />
        <PlaybackTimeline videoRef={videoRef} enabled={enabled} seek={seek} onScrub={setScrubbing} />
        <div className="player-actions flex items-center justify-end">
          {document.fullscreenEnabled && <Control label={fullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={toggleFullscreen}>{fullscreen ? <Minimize /> : <Maximize />}</Control>}
        </div>
      </div>
    </div>
  );
}
