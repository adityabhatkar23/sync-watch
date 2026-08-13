import { usePeer } from "../hooks/usePeer";
import Navbar from "./NavBar";
import { PlayerControls } from "./PlayerControls";
import { RoomChat } from "./RoomChat";
import { RoomVideo } from "./RoomVideo";
import { MediaSourcePicker } from "./MediaSourcePicker";
import { Projector, SteppedButton } from "./PixelChrome";
import { matchLabels, readinessLabels } from "../lib/roomLabels";
import { moviePosition } from "../lib/movieTime";
import { sourceCapabilities, sourceKindLabels, sourceKey, sourceLabel } from "../lib/mediaSources";
import { useSubtitles } from "../hooks/useSubtitles";
import { useMediaTracks } from "../hooks/useMediaTracks";
import { useRemoteMedia } from "../hooks/useRemoteMedia";
import { useYouTubeMedia } from "../hooks/useYouTubeMedia";
import { useMediaMatch } from "../hooks/useMediaMatch";
import { useMediaReadiness } from "../hooks/useMediaReadiness";
import { useSourceReadiness } from "../hooks/useSourceReadiness";
import { useRef, useState, useSyncExternalStore } from "react";
import { Maximize } from "lucide-react";
import { autoplayBlockedMessage } from "../lib/playbackSync";

const customControls = Boolean(window.PointerEvent && Element.prototype.setPointerCapture && HTMLMediaElement.prototype.play);

export const VideoPlayer = ({
  videoRef, setExternalPlayer, mediaSource, changeMediaSource, roomId, roomChat, roomVoice, user, isHost,
  mediaSession, readiness, resumeHost, playbackError, onLeave, onEvent, onReady,
}) => {
  const kind = mediaSource?.kind || "local";
  const peerActive = kind === "peer";
  const localActive = kind === "local" || peerActive;
  const remoteActive = kind === "url" || kind === "hls";
  const youtubeActive = kind === "youtube";
  const htmlActive = localActive || remoteActive;
  const capabilities = sourceCapabilities[kind] || sourceCapabilities.local;

  const media = useMediaTracks(videoRef, onReady, localActive);
  const peer = usePeer(mediaSession, mediaSource, media.loadFile, media.clear, changeMediaSource, videoRef);
  const remote = useRemoteMedia(videoRef, mediaSource, remoteActive, onReady);
  const youtubeContainerRef = useRef(null);
  const youtube = useYouTubeMedia({
    source: mediaSource, active: youtubeActive, containerRef: youtubeContainerRef,
    setExternalPlayer, onReady, emitEvent: onEvent, isHost,
  });

  const htmlReadyStatus = useMediaReadiness(videoRef, {
    file: localActive ? media.file : null,
    loading: localActive ? media.loading : remote.loading,
    error: localActive ? media.error : remote.error,
    active: htmlActive,
  }, localActive || remoteActive ? playbackError : "");
  const youtubeStatus = youtube.error || (playbackError && playbackError !== autoplayBlockedMessage) ? "error"
    : playbackError === autoplayBlockedMessage ? "blocked" : youtube.status;
  const sourceStatus = youtubeActive ? youtubeStatus : htmlReadyStatus;
  useSourceReadiness(mediaSession, mediaSource, sourceStatus || "loading");

  const subtitleResetKey = localActive ? undefined : `${kind}:${mediaSource?.revision ?? 0}`;
  const subtitlesBase = useSubtitles(videoRef, localActive ? media.file : null, localActive ? media.preferences : null,
    subtitleResetKey, !localActive);
  const hlsSubtitles = remoteActive ? remote.subtitleTracks : [];
  const hlsSelectedSubtitle = remoteActive ? remote.selectedSubtitle : "";
  const subtitles = hlsSubtitles.length ? {
    ...subtitlesBase,
    tracks: [...hlsSubtitles, ...subtitlesBase.tracks],
    selected: subtitlesBase.selected || hlsSelectedSubtitle,
    setSelected(id) {
      if (String(id).startsWith("hls-sub-")) {
        subtitlesBase.setSelected("");
        remote.selectHlsSubtitle(id);
      } else {
        if (hlsSelectedSubtitle) remote.selectHlsSubtitle("");
        subtitlesBase.setSelected(id);
      }
    },
  } : subtitlesBase;

  const { result: match, movie } = useMediaMatch(mediaSession, kind === "local" ? media.file : null,
    localActive ? media.duration : null, sourceStatus, localActive ? media.preferences : undefined);
  const movieContext = localActive && movie && {
    ...movie,
    position: (target) => moviePosition(movie, videoRef.current, media.isCurrent, target),
  };

  const mediaState = localActive ? {
    ...media,
    sourceKind: kind,
    sourceKey: media.file,
    fileName: mediaSource?.name || media.file?.name || "",
    hasMedia: Boolean(media.file),
    capabilities,
    hls: null,
  } : remoteActive ? {
    file: null, preferences: null, isCurrent: () => true, duration: remote.duration, onMetadata: () => {},
    tracks: remote.audioTracks, selected: remote.selectedAudio, selectAudio: remote.selectAudio,
    loading: remote.loading, error: remote.error, recoverMedia: remote.recoverMedia,
    sourceKind: kind, sourceKey: sourceKey(mediaSource), fileName: sourceLabel(mediaSource), hasMedia: true,
    capabilities, hls: { levels: remote.levels, selectedLevel: remote.selectedLevel, selectLevel: remote.selectLevel },
  } : {
    file: null, preferences: null, isCurrent: () => false, duration: youtube.duration, onMetadata: () => {},
    tracks: [], selected: "", selectAudio: () => {}, loading: youtube.loading, error: youtube.error,
    recoverMedia: () => {}, sourceKind: "youtube", sourceKey: sourceKey(mediaSource),
    fileName: sourceLabel(mediaSource), hasMedia: true, capabilities, hls: null,
  };

  const playerRef = useRef(null);
  const fileInputRef = useRef(null);
  const [videoOpen, setVideoOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const chatState = useSyncExternalStore(roomChat.subscribe, roomChat.getSnapshot);
  const unread = chatState.readThrough === null ? 0 : (chatState.messages || []).filter((item) =>
    item.type === "text" && !item.deleted && item.userId !== user.id && item.sequence > chatState.readThrough).length;
  const showCustomControls = customControls && capabilities.customControls && (localActive ? Boolean(media.file) : remoteActive);
  const activeError = playbackError || mediaState.error || subtitles.error;

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    subtitlesBase.setError("");
    media.loadFile(file);
    e.target.value = "";
  };
  const chooseFile = () => fileInputRef.current?.click();
  const handleSelectSource = (source) => changeMediaSource(source);
  const handleChooseLocal = async () => {
    if (kind !== "local") return changeMediaSource({ kind: "local" });
    chooseFile();
    return { ok: true };
  };
  const closeChat = () => {
    setChatOpen(false);
    document.getElementById("room-panel-toggle")?.focus();
  };
  const statusLabel = peerActive ? [peer.status, media.file && (readinessLabels[sourceStatus] || sourceStatus)].filter(Boolean).join(" · ") : localActive ? matchLabels[match]
    : `${sourceKindLabels[kind]} · ${readinessLabels[sourceStatus] || sourceStatus || "Loading"}`;

  return (
    <div className="sw room-shell">
      <div className="room">
        <Navbar
          roomId={roomId}
          isHost={isHost}
          mediaName={mediaState.fileName || ""}
          unread={unread}
          onLeave={onLeave}
          onChooseFile={() => setSourceOpen(true)}
          videoOpen={videoOpen}
          onToggleVideo={() => setVideoOpen((value) => !value)}
          chatOpen={chatOpen}
          onToggleChat={() => setChatOpen((value) => !value)}
        />
        <input ref={fileInputRef} type="file" accept="video/*,.mkv,.mp4,.webm,.mov,.m4v"
          onChange={handleFileChange} className="sr-only" aria-label="Choose media file" tabIndex={-1} />
        {sourceOpen && <MediaSourcePicker onShare={peer.share} source={mediaSource} isHost={isHost}
          onClose={() => setSourceOpen(false)} onChooseLocal={handleChooseLocal} onSelect={handleSelectSource} />}
        <div className="room-main">
          <section className="stage">
            <div className="media-status">
              {peerActive && peer.provider && <button type="button" onClick={peer.stop}>Stop sharing</button>}
              <span className="media-match" title={statusLabel}>{statusLabel}</span>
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
                      hidden={youtubeActive}
                      controls={!showCustomControls && htmlActive && (localActive ? Boolean(media.file) : remoteActive)}
                      controlsList="nofullscreen"
                      playsInline
                      onLoadedMetadata={() => { if (localActive) media.onMetadata(); if (htmlActive) onReady("metadata"); }}
                      onCanPlay={() => { if (htmlActive) onReady("canplay"); }}
                      onPlaying={() => { if (htmlActive) onReady("playing"); }}
                      onWaiting={() => { if (htmlActive) onReady("waiting"); }}
                      onStalled={() => { if (htmlActive) onReady("stalled"); }}
                      onEmptied={() => { if (htmlActive) onReady("emptied"); }}
                      onError={() => { if (localActive) { onReady("error"); media.recoverMedia(); } }}
                      onPlay={() => { if (htmlActive) onEvent("play"); }}
                      onPause={() => { if (htmlActive) onEvent("pause"); }}
                      onSeeked={() => { if (htmlActive) onEvent("seek"); }}
                      onRateChange={() => { if (htmlActive) onEvent("rate"); }}
                    />
                    <div ref={youtubeContainerRef} className="youtube-stage" hidden={!youtubeActive} />
                    {!peerActive && localActive && !media.file && (
                      <div className="screen-empty">
                        <Projector width={150} />
                        <SteppedButton type="button" onClick={() => setSourceOpen(true)}>Load media</SteppedButton>
                        <p className="empty-sub">Pick a local video file for everyone to sync.</p>
                      </div>
                    )}
                    {(peerActive && !mediaSource.session || mediaSource?.unavailable) && (
                      <div className="screen-empty">
                        <p role="status">{peerActive ? "Waiting for the host to select and share the file again."
                          : "The saved link is unavailable. The host can enter a new link."}</p>
                        {isHost && <SteppedButton type="button" onClick={() => setSourceOpen(true)}>Select media</SteppedButton>}
                      </div>
                    )}
                    {mediaState.loading && <div className="screen-empty screen-loading"><p role="status">{mediaState.loading}</p></div>}
                    {(remoteActive || youtubeActive) && mediaState.error && !mediaState.loading && (
                      <div className="screen-empty screen-error"><p>{mediaState.error}</p></div>
                    )}
                    {showCustomControls ? (
                      <PlayerControls videoRef={videoRef} playerRef={playerRef} media={mediaState} isHost={isHost}
                        resumeHost={sourceStatus === "ready" ? resumeHost : null} playbackError={playbackError} subtitles={subtitles}
                        mediaKey={localActive ? media.file : sourceKey(mediaSource)} />
                    ) : htmlActive && (localActive ? media.file : remoteActive) ? (
                      <button type="button" aria-label="Fullscreen" className="native-fullscreen"
                        onClick={() => {
                          const action = document.fullscreenElement ? document.exitFullscreen() : playerRef.current.requestFullscreen?.();
                          action?.catch(() => subtitlesBase.setError("Fullscreen is unavailable in this browser."));
                        }}><Maximize size={18} /></button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
            {activeError && (
              <p role="alert" className="room-error">{activeError}</p>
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
