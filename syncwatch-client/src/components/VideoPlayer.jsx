import Navbar from "./NavBar";
import { MediaSettings } from "./MediaSettings";
import { useSubtitles } from "../hooks/useSubtitles";
import { useRef } from "react";
import { Maximize } from "lucide-react";


export const VideoPlayer = ({ videoRef, roomId, isHost, playbackError, onLeave, onEvent, onReady }) => {
  const subtitles = useSubtitles(videoRef);
  const playerRef = useRef(null);
  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file && videoRef.current) {
      videoRef.current.src = URL.createObjectURL(file);
    }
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
      <video
        className="syncwatch-video md:h-[500px] w-full rounded-2xl"
        ref={videoRef}
        controls
        controlsList="nofullscreen"
        playsInline
        onLoadedMetadata={() => onReady("metadata")}
        onCanPlay={() => onReady("canplay")}
        onPlaying={() => onReady("playing")}
        onWaiting={() => onReady("waiting")}
        onStalled={() => onReady("stalled")}
        onEmptied={() => onReady("emptied")}
        onError={() => onReady("error")}
        onPlay={() => onEvent("play")}
        onPause={() => onEvent("pause")}
        onSeeked={() => onEvent("seek")}
        onRateChange={() => onEvent("rate")}
      />
      <button type="button" aria-label="Fullscreen" className="absolute top-3 right-3 bg-near-black/70 text-accent-white p-2 rounded focus-visible:outline-2 focus-visible:outline-ice-blue"
        onClick={() => {
          const action = document.fullscreenElement ? document.exitFullscreen() : playerRef.current.requestFullscreen?.();
          action?.catch(() => subtitles.setError("Fullscreen is unavailable in this browser."));
        }}><Maximize size={18} /></button>
      </div>
      <MediaSettings subtitles={subtitles} />
    </div>
  );
};
