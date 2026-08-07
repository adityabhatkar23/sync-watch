import Navbar from "./NavBar";
import { PlayerControls } from "./PlayerControls";
import { useSubtitles } from "../hooks/useSubtitles";
import { useMediaTracks } from "../hooks/useMediaTracks";
import { useMediaMatch } from "../hooks/useMediaMatch";
import { useMediaReadiness } from "../hooks/useMediaReadiness";
import { useRef } from "react";
import { Maximize } from "lucide-react";

const customControls = Boolean(window.PointerEvent && Element.prototype.setPointerCapture && HTMLMediaElement.prototype.play);

const matchLabels = {
  "no-file": "No file selected",
  "no-host-file": "No host file yet",
  checking: "Checking samples…",
  reference: "Host reference file",
  match: "Samples match the host",
  similar: "Similar length · Different samples",
  incompatible: "Durations differ · May drift",
  unavailable: "Comparison unavailable",
};

const readinessLabels = {
  "no-file": "No file selected", loading: "Loading", checking: "Checking compatibility",
  ready: "Ready", warning: "Ready with warning", buffering: "Buffering",
  error: "Media error", blocked: "Press play to continue",
};

export const VideoPlayer = ({ videoRef, roomId, isHost, mediaSession, readiness, resumeHost, playbackError, onLeave, onEvent, onReady }) => {
  const media = useMediaTracks(videoRef, onReady);
  const status = useMediaReadiness(videoRef, media, playbackError);
  const match = useMediaMatch(mediaSession, media.file, media.duration, status, media.preferences);
  const subtitles = useSubtitles(videoRef, media.file, media.preferences);
  const playerRef = useRef(null);
  const showCustomControls = customControls && Boolean(media.file);
  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    subtitles.setError("");
    media.loadFile(file);
    e.target.value = "";
  };
  return (
    <div className="flex- flex flex-col items-center p-4 min-h-screen w-screen bg-near-black">
      <Navbar
        roomId={roomId}
        isHost={isHost}
        onLeave={onLeave}
        onFileChange={handleFileChange}
      />
      {playbackError && (
        <p role="alert" className="text-red-400 text-sm mb-4">
          {playbackError}
        </p>
      )}
      <style>{`.syncwatch-video::cue { font-size: ${subtitles.settings.size}%; color: ${subtitles.settings.color}; background-color: rgba(0, 0, 0, ${subtitles.settings.opacity / 100}); }`}</style>
      <div ref={playerRef} className="syncwatch-player relative w-full max-w-4xl bg-black rounded-2xl">
      <div className="absolute inset-x-0 bottom-full z-20 mb-1 flex items-center justify-center gap-2 text-xs text-ice-blue">
        <span aria-live="polite" className="truncate" title={matchLabels[match]}>{matchLabels[match]}</span>
        {readiness && <details className="shrink-0" onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary").focus();
          }
        }}>
          <summary className="cursor-pointer py-1 focus-visible:outline-2 focus-visible:outline-ice-blue">
            {readiness.ready}/{readiness.participants.length} ready
          </summary>
          <ul className="absolute right-0 top-full max-h-48 w-72 max-w-full overflow-y-auto rounded-lg bg-near-black p-3 text-accent-white shadow-lg" aria-label="Participant readiness">
            {readiness.participants.map(({ name, status, match }, index) => (
              <li key={index} className="flex justify-between gap-2 py-1">
                <div className="min-w-0">
                  <bdi className="break-all">{name}</bdi>
                  {matchLabels[match] && <p className="mt-0.5 text-zinc-300">{matchLabels[match]}</p>}
                </div>
                <span className="shrink-0 text-ice-blue">{readinessLabels[status]}</span>
              </li>
            ))}
          </ul>
        </details>}
      </div>
      <video
        className="syncwatch-video md:h-[500px] w-full rounded-2xl"
        ref={videoRef}
        controls={!showCustomControls}
        controlsList="nofullscreen"
        playsInline
        onLoadedMetadata={() => { media.onMetadata(); onReady("metadata"); }}
        onCanPlay={() => onReady("canplay")}
        onPlaying={() => onReady("playing")}
        onWaiting={() => onReady("waiting")}
        onStalled={() => onReady("stalled")}
        onEmptied={() => onReady("emptied")}
        onError={() => { onReady("error"); media.recoverMedia(); }}
        onPlay={() => onEvent("play")}
        onPause={() => onEvent("pause")}
        onSeeked={() => onEvent("seek")}
        onRateChange={() => onEvent("rate")}
      />
      {showCustomControls ? (
        <PlayerControls videoRef={videoRef} playerRef={playerRef} media={media} isHost={isHost}
          resumeHost={status === "ready" ? resumeHost : null} playbackError={playbackError} subtitles={subtitles} />
      ) : (
        <button type="button" aria-label="Fullscreen" className="absolute top-3 right-3 bg-near-black/70 text-accent-white p-2 rounded focus-visible:outline-2 focus-visible:outline-ice-blue"
          onClick={() => {
            const action = document.fullscreenElement ? document.exitFullscreen() : playerRef.current.requestFullscreen?.();
            action?.catch(() => subtitles.setError("Fullscreen is unavailable in this browser."));
          }}><Maximize size={18} /></button>
      )}
      </div>
      {!showCustomControls && media.loading && <p role="status" className="text-ice-blue text-sm mt-3">{media.loading}</p>}
      {!showCustomControls && (media.error || subtitles.error) && <p role="alert" className="text-red-400 text-sm mt-3">{media.error || subtitles.error}</p>}
    </div>
  );
};
