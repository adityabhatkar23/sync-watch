import Navbar from "./NavBar";
import { PlayerControls } from "./PlayerControls";
import { useSubtitles } from "../hooks/useSubtitles";
import { useMediaTracks } from "../hooks/useMediaTracks";
import { useMediaMatch } from "../hooks/useMediaMatch";
import { useRef } from "react";
import { Maximize } from "lucide-react";

const customControls = Boolean(window.PointerEvent && Element.prototype.setPointerCapture && HTMLMediaElement.prototype.play);

const matchLabels = {
  "no-file": "No file selected",
  "no-host-file": "The host hasn’t selected a file",
  checking: "Checking media samples…",
  reference: "Your file is the host reference",
  match: "Samples match the host’s file",
  similar: "Different samples · Similar duration, possibly another encode",
  incompatible: "Different durations · Playback may not align",
  unavailable: "Media comparison unavailable",
};

export const VideoPlayer = ({ videoRef, roomId, isHost, mediaSession, playbackError, onLeave, onEvent, onReady }) => {
  const media = useMediaTracks(videoRef, onReady);
  const match = useMediaMatch(mediaSession, media.file, media.duration);
  const subtitles = useSubtitles(videoRef, media.file);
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
      <span aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-full mb-1 text-center text-xs text-ice-blue">
        {matchLabels[match]}
      </span>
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
          playbackError={playbackError} subtitles={subtitles} />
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
