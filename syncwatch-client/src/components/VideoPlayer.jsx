import Navbar from "./NavBar";
import { PlayerControls } from "./PlayerControls";
import { RoomChat } from "./RoomChat";
import { RoomVideo } from "./RoomVideo";
import { Projector, SteppedButton } from "./PixelChrome";
import { matchLabels, readinessLabels } from "../lib/roomLabels";
import { moviePosition } from "../lib/movieTime";
import { useSubtitles } from "../hooks/useSubtitles";
import { useMediaTracks } from "../hooks/useMediaTracks";
import { useMediaMatch } from "../hooks/useMediaMatch";
import { useMediaReadiness } from "../hooks/useMediaReadiness";
import { useRef, useState, useSyncExternalStore } from "react";
import { Maximize } from "lucide-react";

const customControls = Boolean(window.PointerEvent && Element.prototype.setPointerCapture && HTMLMediaElement.prototype.play);

export const VideoPlayer = ({ videoRef, roomId, roomChat, roomVoice, user, isHost, mediaSession, readiness, resumeHost, playbackError, onLeave, onEvent, onReady }) => {
  const media = useMediaTracks(videoRef, onReady);
  const status = useMediaReadiness(videoRef, media, playbackError);
  const { result: match, movie } = useMediaMatch(mediaSession, media.file, media.duration, status, media.preferences);
  const movieContext = movie && {
    ...movie,
    position: (target) => moviePosition(movie, videoRef.current, media.isCurrent, target),
  };
  const subtitles = useSubtitles(videoRef, media.file, media.preferences);
  const playerRef = useRef(null);
  const fileInputRef = useRef(null);
  const [videoOpen, setVideoOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const chatState = useSyncExternalStore(roomChat.subscribe, roomChat.getSnapshot);
  const unread = chatState.readThrough === null ? 0 : (chatState.messages || []).filter((item) =>
    item.type === "text" && !item.deleted && item.userId !== user.id && item.sequence > chatState.readThrough).length;
  const showCustomControls = customControls && Boolean(media.file);
  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    subtitles.setError("");
    media.loadFile(file);
    e.target.value = "";
  };
  const chooseFile = () => fileInputRef.current?.click();
  const closeChat = () => {
    setChatOpen(false);
    document.getElementById("room-panel-toggle")?.focus();
  };

  return (
    <div className="sw room-shell">
      <div className="room">
        <Navbar
          roomId={roomId}
          isHost={isHost}
          mediaName={media.file?.name || ""}
          unread={unread}
          onLeave={onLeave}
          onChooseFile={chooseFile}
          videoOpen={videoOpen}
          onToggleVideo={() => setVideoOpen((value) => !value)}
          chatOpen={chatOpen}
          onToggleChat={() => setChatOpen((value) => !value)}
        />
        <input ref={fileInputRef} type="file" accept="video/*,.mkv,.mp4,.webm,.mov,.m4v"
          onChange={handleFileChange} className="sr-only" aria-label="Choose media file" tabIndex={-1} />
        <div className="room-main">
          <section className="stage">
            <div className="media-status">
              <span className="media-match" title={matchLabels[match]}>{matchLabels[match]}</span>
              {readiness && <details>
                <summary>{readiness.ready}/{readiness.participants.length} ready</summary>
                <ul aria-label="Participant readiness">
                  {readiness.participants.map(({ id, name, status: participantStatus, match: participantMatch }) => (
                    <li key={id}>
                      <div>
                        <bdi>{name}</bdi>
                        {matchLabels[participantMatch] && <p>{matchLabels[participantMatch]}</p>}
                      </div>
                      <span>{readinessLabels[participantStatus]}</span>
                    </li>
                  ))}
                </ul>
              </details>}
            </div>
            <div ref={playerRef} className="syncwatch-player frame-wrap">
              <div className="frame">
                <div className="bevel">
                  <div className="screen">
                    <style>{`.syncwatch-video::cue { font-size: ${subtitles.settings.size}%; color: ${subtitles.settings.color}; background-color: rgba(0, 0, 0, ${subtitles.settings.opacity / 100}); }`}</style>
                    <video
                      className="syncwatch-video"
                      ref={videoRef}
                      controls={!showCustomControls && Boolean(media.file)}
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
                    {!media.file && (
                      <div className="screen-empty">
                        <Projector width={150} />
                        <SteppedButton type="button" onClick={chooseFile}>Load media</SteppedButton>
                        <p className="empty-sub">Pick a local video file for everyone to sync.</p>
                      </div>
                    )}
                    {media.loading && <div className="screen-empty screen-loading"><p role="status">{media.loading}</p></div>}
                    {showCustomControls ? (
                      <PlayerControls videoRef={videoRef} playerRef={playerRef} media={media} isHost={isHost}
                        resumeHost={status === "ready" ? resumeHost : null} playbackError={playbackError} subtitles={subtitles} />
                    ) : media.file && (
                      <button type="button" aria-label="Fullscreen" className="native-fullscreen"
                        onClick={() => {
                          const action = document.fullscreenElement ? document.exitFullscreen() : playerRef.current.requestFullscreen?.();
                          action?.catch(() => subtitles.setError("Fullscreen is unavailable in this browser."));
                        }}><Maximize size={18} /></button>
                    )}
                  </div>
                </div>
              </div>
            </div>
            {(playbackError || media.error || subtitles.error) && (
              <p role="alert" className="room-error">{playbackError || media.error || subtitles.error}</p>
            )}
            <RoomVideo voice={roomVoice} user={user} isHost={isHost} readiness={readiness} open={videoOpen} onClose={() => setVideoOpen(false)} />
          </section>
          <div className="side-wrap" hidden={!chatOpen}>
            <RoomChat chat={roomChat} voice={roomVoice} userId={user.id} readiness={readiness} isHost={isHost} movie={movieContext}
              open={chatOpen} onClose={closeChat} />
          </div>
        </div>
      </div>
    </div>
  );
};
