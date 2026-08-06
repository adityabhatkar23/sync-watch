import Navbar from "./NavBar";
import { MediaSettings } from "./MediaSettings";
import { PlayerControls } from "./PlayerControls";
import { useSubtitles } from "../hooks/useSubtitles";
import { useMediaTracks } from "../hooks/useMediaTracks";
import { useRef } from "react";
import { Maximize } from "lucide-react";

const customControls = Boolean(window.PointerEvent && Element.prototype.setPointerCapture && HTMLMediaElement.prototype.play);

export const VideoPlayer = ({ videoRef, roomId, isHost, playbackError, onLeave, onEvent, onReady }) => {
  const media = useMediaTracks(videoRef, onReady);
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
      <video
        className="syncwatch-video md:h-[500px] w-full rounded-2xl"
        ref={videoRef}
        controls={!showCustomControls}
        controlsList="nofullscreen"
        playsInline
        onLoadedMetadata={() => onReady("metadata")}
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
          playbackError={playbackError} hasSubtitles={Boolean(subtitles.active)} />
      ) : (
        <button type="button" aria-label="Fullscreen" className="absolute top-3 right-3 bg-near-black/70 text-accent-white p-2 rounded focus-visible:outline-2 focus-visible:outline-ice-blue"
          onClick={() => {
            const action = document.fullscreenElement ? document.exitFullscreen() : playerRef.current.requestFullscreen?.();
            action?.catch(() => subtitles.setError("Fullscreen is unavailable in this browser."));
          }}><Maximize size={18} /></button>
      )}
      </div>
      {media.loading && <p role="status" className="text-ice-blue text-sm mt-3">{media.loading}</p>}
      {media.error && <p role="alert" className="text-red-400 text-sm mt-3">{media.error}</p>}
      <MediaSettings subtitles={subtitles} audio={media.file && (
        <label className="flex flex-col gap-1 text-xs font-bold">
          Audio track
          <select aria-label="Audio track" value={media.selected} disabled={!media.tracks.length} onChange={(event) => media.selectAudio(event.target.value)}
            className="bg-white border-2 border-black px-2 py-1 text-near-black text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ice-blue">
            {!media.tracks.length && <option value="">No audio tracks detected</option>}
            {media.tracks.map((track) => <option key={track.id} value={track.id} disabled={Boolean(track.unsupported)}>{track.label}{track.unsupported ? ` — ${track.unsupported}` : ""}</option>)}
          </select>
        </label>
      )} />
    </div>
  );
};
