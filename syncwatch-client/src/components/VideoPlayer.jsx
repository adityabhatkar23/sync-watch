import Navbar from "./NavBar";
import { MediaSettings } from "./MediaSettings";
import { EmptyPlayer } from "./EmptyPlayer";
import { useSubtitles } from "../hooks/useSubtitles";
import { useMediaTracks } from "../hooks/useMediaTracks";
import { useRef, useState } from "react";
import { Maximize } from "lucide-react";


export const VideoPlayer = ({ videoRef, roomId, isHost, playbackError, onLeave, onEvent, onReady }) => {
  const media = useMediaTracks(videoRef, onReady);
  const subtitles = useSubtitles(videoRef, media.file);
  const playerRef = useRef(null);
  const fileRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const open = () => fileRef.current.click();
  const load = (file) => {
    if (!file) return;
    subtitles.setError("");
    media.loadFile(file);
  };
  return (
    <main className="syncwatch-room flex min-h-dvh flex-col items-center bg-near-black px-3 pb-4 text-accent-white sm:px-6">
      <input type="file" hidden ref={fileRef} aria-label="Media file" accept="video/*,.mkv,.mp4,.webm,.mov,.m4v"
        onChange={(event) => { load(event.target.files[0]); event.target.value = ""; }} />
      <Navbar roomId={roomId} isHost={isHost} onLeave={onLeave} onOpen={open} hasFile={Boolean(media.file)} />
      {playbackError && (
        <p role="alert" className="text-red-400 text-sm mb-4">
          {playbackError}
        </p>
      )}
      <style>{`.syncwatch-video::cue { font-size: ${subtitles.settings.size}%; color: ${subtitles.settings.color}; background-color: rgba(0, 0, 0, ${subtitles.settings.opacity / 100}); }`}</style>
      <div ref={playerRef} className="syncwatch-player relative w-full max-w-6xl overflow-hidden rounded-md"
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
        onDrop={(event) => { event.preventDefault(); setDragging(false); load(event.dataTransfer.files[0]); }}>
      <video
        className="syncwatch-video absolute inset-0 h-full w-full object-contain"
        ref={videoRef}
        controls={Boolean(media.file)}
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
      {dragging && <div className="pointer-events-none absolute inset-0 z-40 grid place-items-center border-2 border-ice-blue bg-black/80 text-lg text-ice-blue">Drop to open video</div>}
      {!media.file ? <EmptyPlayer onOpen={open} /> : <button type="button" aria-label="Fullscreen" className="absolute top-3 right-3 bg-near-black/70 text-accent-white p-2 rounded focus-visible:outline-2 focus-visible:outline-ice-blue"
        onClick={() => {
          const action = document.fullscreenElement ? document.exitFullscreen() : playerRef.current.requestFullscreen?.();
          action?.catch(() => subtitles.setError("Fullscreen is unavailable in this browser."));
        }}><Maximize size={18} /></button>}
      </div>
      {media.loading && <p role="status" className="text-ice-blue text-sm mt-3">{media.loading}</p>}
      {media.error && <p role="alert" className="text-red-400 text-sm mt-3">{media.error}</p>}
      {media.file && <MediaSettings subtitles={subtitles} audio={(
        <label className="flex flex-col gap-1 text-xs font-bold">
          Audio track
          <select aria-label="Audio track" value={media.selected} disabled={!media.tracks.length} onChange={(event) => media.selectAudio(event.target.value)}
            className="bg-white border-2 border-black px-2 py-1 text-near-black text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ice-blue">
            {!media.tracks.length && <option value="">No audio tracks detected</option>}
            {media.tracks.map((track) => <option key={track.id} value={track.id} disabled={Boolean(track.unsupported)}>{track.label}{track.unsupported ? ` — ${track.unsupported}` : ""}</option>)}
          </select>
        </label>
      )} />}
    </main>
  );
};
