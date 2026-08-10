import { useEffect, useRef, useState } from "react";
import { Maximize, Minimize, RotateCcw } from "lucide-react";
import { MediaSettings } from "./MediaSettings";
import { PlaybackTimeline } from "./PlaybackTimeline";
import { PixelIcon } from "./PixelChrome";
import { clearProgress, currentProgress, resumePosition } from "../lib/mediaPreferences";

function availableMenus(media) {
  const capabilities = media.capabilities || {};
  const menus = [];
  if (capabilities.externalSubtitles || capabilities.embeddedSubtitles || capabilities.playlistSubtitles) {
    menus.push(["Subtitles", <PixelIcon name="cc" />]);
  }
  if (media.sourceKind === "local" || (capabilities.audioTracks && media.tracks?.length)) {
    menus.push(["Audio track", <PixelIcon name="note" />]);
  }
  if (capabilities.quality && media.hls?.levels?.length) {
    menus.push(["Quality", <PixelIcon name="settings" />]);
  }
  if (capabilities.externalSubtitles || capabilities.embeddedSubtitles || capabilities.playlistSubtitles) {
    menus.push(["Settings", <PixelIcon name="settings" />]);
  }
  return menus;
}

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
    <div className="player-volume">
      <Control label={muted ? "Unmute" : "Mute"} onClick={() => {
        const video = videoRef.current;
        if (!video.volume) video.volume = 0.5;
        video.muted = !muted;
      }}><PixelIcon name={muted ? "voloff" : "vol"} /></Control>
      <input type="range" aria-label="Volume" min="0" max="100" value={muted ? 0 : Math.round(volume * 100)}
        onChange={(event) => {
          videoRef.current.volume = Number(event.target.value) / 100;
          videoRef.current.muted = false;
        }} />
    </div>
  );
}

function useControlVisibility(playerRef, pinned) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const player = playerRef.current;
    let timer;
    const reveal = () => {
      clearTimeout(timer);
      setIdle(false);
      if (!pinned) timer = setTimeout(() => {
        if (!player.querySelector(":focus-visible, :active")) setIdle(true);
      }, 3000);
    };
    const events = ["pointermove", "pointerdown", "pointerup", "pointercancel", "keydown", "focusin", "focusout", "fullscreenchange"];
    reveal();
    for (const name of events) player.addEventListener(name, reveal);
    return () => {
      clearTimeout(timer);
      for (const name of events) player.removeEventListener(name, reveal);
    };
  }, [playerRef, pinned]);
  return pinned || !idle;
}

function useCaptionClearance(videoRef, barRef, visible, fontSize) {
  useEffect(() => {
    if (!visible) return;
    const video = videoRef.current;
    const bar = barRef.current;
    const track = Array.from(video.textTracks).find((item) => item.label === "SyncWatch subtitles");
    if (!track) return;

    // Negative WebVTT lines count up from the bottom. Only move active, auto-positioned cues.
    const positioned = new Set();
    const update = () => {
      const active = new Set(track.activeCues || []);
      for (const cue of positioned) {
        if (!active.has(cue)) {
          cue.line = "auto";
          positioned.delete(cue);
        }
      }
      if (!active.size || !video.clientHeight) return;
      // Native WebVTT uses 5% of the video height as its base font size.
      const lineHeight = video.clientHeight * 0.05 * fontSize / 100;
      const line = -1 - Math.ceil(bar.offsetHeight / lineHeight);
      for (const cue of active) {
        if (cue.vertical || (cue.line !== "auto" && !positioned.has(cue))) continue;
        if (cue.line !== line) cue.line = line;
        positioned.add(cue);
      }
    };
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    observer.observe(video);
    track.addEventListener("cuechange", update);
    update();
    return () => {
      observer.disconnect();
      track.removeEventListener("cuechange", update);
      for (const cue of positioned) cue.line = "auto";
    };
  }, [videoRef, barRef, visible, fontSize]);
}

export function PlayerControls({ videoRef, playerRef, media, isHost, resumeHost, playbackError, subtitles, mediaKey }) {
  const [paused, setPaused] = useState(true);
  const [ended, setEnded] = useState(false);
  const [ready, setReady] = useState(false);
  const [idleDuration, setIdleDuration] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [menu, setMenu] = useState("");
  const [error, setError] = useState("");
  const menuButton = useRef(null);
  const barRef = useRef(null);
  const revealOnly = useRef(false);
  const visible = useControlVisibility(playerRef, paused || waiting || scrubbing || Boolean(menu || media.loading));
  useCaptionClearance(videoRef, barRef, visible && subtitles.active?.format === "vtt", subtitles.settings.size);
  const enabled = isHost && ready && !media.loading;
  const resume = !isHost && paused && /press play/i.test(playbackError || media.error);
  const saved = media.preferences;
  const position = enabled && resumeHost && !dismissed && !scrubbing ? resumePosition(saved, idleDuration) : 0;

  useEffect(() => {
    if (!saved?.position) return;
    const check = () => {
      if (!currentProgress(saved)) setDismissed(true);
    };
    window.addEventListener("storage", check);
    return () => window.removeEventListener("storage", check);
  }, [saved]);

  const closeMenu = () => {
    setMenu("");
    menuButton.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!menu) return;
    const outside = (event) => {
      if (!playerRef.current?.contains(event.target)) setMenu("");
    };
    const escape = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeMenu();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu, playerRef]);

  useEffect(() => {
    const video = videoRef.current;
    const update = (event) => {
      setPaused(video.paused);
      setEnded(video.ended);
      setReady(video.readyState >= 1 && !video.error);
      setIdleDuration(video.paused && !video.seeking && video.currentTime <= 0.03 ? video.duration : 0);
      setWaiting(!video.error && (video.seeking || (!video.paused && video.readyState < 3)));
      if (["emptied", "playing", "seeked"].includes(event?.type)) setError("");
    };
    const events = ["play", "playing", "pause", "ended", "waiting", "stalled", "canplay", "loadedmetadata", "durationchange", "emptied", "seeking", "seeked", "error"];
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
  const chooseProgress = (startOver) => {
    if (!media.isCurrent() || !currentProgress(saved) || resumePosition(saved, videoRef.current.duration) !== position) {
      setDismissed(true);
      return;
    }
    if (startOver) {
      if (resumeHost()) clearProgress(saved);
    } else if (!resumeHost(() => seek(position))) return;
    setDismissed(true);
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
  const feedback = error || (fullscreen && playbackError) || media.error || subtitles.error;
  const status = media.loading || (waiting && "Buffering…");
  const mediaMenus = availableMenus(media);
  return (
    <div className="player-overlay" data-visible={visible} data-scrubbing={scrubbing}>
      <div className="player-click-layer" onPointerDownCapture={() => { revealOnly.current = !visible; }}
        onClick={() => {
          if (menu) closeMenu();
          else if (!revealOnly.current) toggle();
        }} />
      {!menu && <div className="player-feedback">
        {feedback ? <p role="alert">{feedback}</p> : status ? <p role="status">{status}</p> : position > 0 && (
          <div role="status" className="player-resume">
            Continue watching from {String(Math.floor(position / 60)).padStart(2, "0")}:{String(Math.floor(position % 60)).padStart(2, "0")}?
            <span className="player-resume-actions">
              <button type="button" className="primary-room" onClick={() => chooseProgress(false)}>Resume</button>
              <button type="button" className="quiet" onClick={() => chooseProgress(true)}>Start over</button>
            </span>
          </div>
        )}
      </div>}
      <div ref={barRef} className="player-bar" data-menu-open={Boolean(menu)}>
        <div className="player-transport">
          <Control label={ended ? "Replay" : paused ? "Play" : "Pause"} disabled={!enabled && !resume} onClick={toggle}>
            {ended ? <RotateCcw /> : <PixelIcon name={paused ? "play" : "pause"} />}
          </Control>
          <Control label="Back 10 seconds" disabled={!enabled} onClick={() => seek(videoRef.current.currentTime - 10)}><PixelIcon name="back" /><span>10</span></Control>
          <Control label="Forward 10 seconds" disabled={!enabled} onClick={() => seek(videoRef.current.currentTime + 10)}><PixelIcon name="fwd" /><span>10</span></Control>
        </div>
        <Volume videoRef={videoRef} />
        <PlaybackTimeline videoRef={videoRef} file={media.loading ? null : media.file}
          mediaKey={mediaKey}
          enabled={enabled} seek={seek} onScrub={setScrubbing} />
        <div className="player-actions">
          {mediaMenus.map(([label, icon]) => (
            <Control key={label} label={label} aria-haspopup="dialog" aria-expanded={menu === label}
              aria-controls={menu === label ? "player-menu" : undefined}
              data-active={label === "Subtitles" && Boolean(subtitles.selected)}
              onClick={(event) => {
                menuButton.current = event.currentTarget;
                setMenu(menu === label ? "" : label);
              }}>{icon}</Control>
          ))}
          {document.fullscreenEnabled && <Control label={fullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={toggleFullscreen}>{fullscreen ? <Minimize /> : <Maximize />}</Control>}
        </div>
      </div>
      {menu && <MediaSettings menu={menu} media={media} subtitles={subtitles} onClose={closeMenu} />}
    </div>
  );
}
