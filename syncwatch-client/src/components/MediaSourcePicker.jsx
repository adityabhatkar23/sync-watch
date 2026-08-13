import { useEffect, useRef, useState } from "react";
import { Check, Film, Link2, Radio, Upload, X, Youtube } from "lucide-react";
import { parseYouTubeUrl, sourceLabel, sourceRequestError, validateMediaUrl } from "../lib/mediaSources";

const options = [
  { kind: "peer", label: "Stream from my device", icon: <Radio size={16} /> },
  { kind: "local", label: "Local file", icon: <Film size={16} /> },
  { kind: "youtube", label: "YouTube", icon: <Youtube size={16} /> },
  { kind: "url", label: "Video URL", icon: <Link2 size={16} /> },
  { kind: "hls", label: "HLS stream", icon: <Radio size={16} /> },
];

export function MediaSourcePicker({ source, onShare, isHost, onClose, onChooseLocal, onSelect }) {
  const kind = source?.kind || "local";
  const [tab, setTab] = useState(kind);
  const [file, setFile] = useState(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef(null);

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const escape = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose]);

  const sharedChange = isHost;
  const localAllowed = kind === "local" || isHost;
  const canEdit = tab === "local" ? localAllowed : sharedChange;

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    let next;
    if (tab === "youtube") {
      const parsed = parseYouTubeUrl(value);
      if (!parsed.ok) return setError(parsed.error);
      next = { kind: "youtube", videoId: parsed.videoId };
    } else if (tab === "url" || tab === "hls") {
      const validated = validateMediaUrl(value, tab);
      if (!validated.ok) return setError(validated.error);
      next = { kind: tab, url: validated.url };
    } else return;
    setBusy(true);
    setError("");
    const result = await onSelect(next);
    setBusy(false);
    if (result?.ok === false) setError(sourceRequestError(result.error));
    else onClose();
  }

  async function chooseLocal() {
    setBusy(true);
    setError("");
    const result = await onChooseLocal();
    setBusy(false);
    if (result?.ok === false) setError(sourceRequestError(result.error));
    else onClose();
  }

  return (
    <div className="source-backdrop" onPointerDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="source-dialog" role="dialog" aria-modal="true" aria-label="Media source" tabIndex={-1} ref={dialogRef}>
        <div className="source-dialog-head">
          <h2>Media source</h2>
          <button type="button" className="source-close" aria-label="Close media picker" onClick={onClose}><X size={16} /></button>
        </div>
        <p className="source-current">Current: <b>{sourceLabel(source)}</b></p>
        <div className="source-options" role="group" aria-label="Choose media source">
          {options.map((option) => {
            const allowed = option.kind === "local" ? localAllowed : sharedChange;
            return <button type="button" key={option.kind} className="source-option" aria-pressed={tab === option.kind}
              disabled={!allowed} onClick={() => { setTab(option.kind); setError(""); setValue(""); }}>
              {option.icon}<span>{option.label}</span>
              {tab === option.kind && <Check size={14} aria-hidden="true" />}
            </button>;
          })}
        </div>
        {!sharedChange && tab !== "local" && (
          <p className="source-note" role="status">Only the host can change the shared media source.</p>
        )}
        {!localAllowed && tab === "local" && (
          <p className="source-note" role="status">Only the host can switch the room back to local files.</p>
        )}
        {tab === "peer" ? (
          <div className="source-panel">
            <p className="source-note">One room viewer at a time can receive and keep the entire selected file. Keep this tab open. Playback requires compatible codecs.</p>
            <input type="file" aria-label="File to stream" accept="video/*,.mkv" disabled={!isHost || busy} onChange={event => setFile(event.target.files[0])} />
            <div className="source-actions"><button className="primary-room" disabled={!file || busy || !isHost} onClick={async () => {
              setBusy(true);
              const result = await onShare(file);
              setBusy(false);
              if (result.ok) onClose();
              else setError(sourceRequestError(result.error));
            }}>Start sharing</button></div>
          </div>
        ) : tab === "local" ? (
          <div className="source-panel">
            <p className="source-note">
              {kind === "local"
                ? "Choose a video file from this device. Everyone in the room picks their own local copy."
                : "Switch the room back to local files, then choose your local video file."}
            </p>
            <div className="source-actions">
              <button type="button" className="primary-room" disabled={!localAllowed || busy} onClick={chooseLocal}>
                <Upload size={15} />{kind === "local" ? "Choose local file" : "Switch to local files"}
              </button>
            </div>
          </div>
        ) : (
          <form className="source-panel" onSubmit={submit} noValidate>
            <label className="source-field">
              {tab === "youtube" ? "YouTube link" : tab === "hls" ? "HLS playlist URL (.m3u8)" : "Video URL"}
              <input type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck="false"
                placeholder={tab === "youtube" ? "https://www.youtube.com/watch?v=…" : tab === "hls" ? "https://example.com/stream.m3u8" : "https://example.com/video.mp4"}
                value={value} disabled={!canEdit || busy} onChange={(event) => { setValue(event.target.value); setError(""); }} />
            </label>
            <p className="source-note">
              {tab === "youtube" && "The video ID is shared with the room automatically. Playback uses YouTube's official embedded player and controls."}
              {tab === "url" && "This shared media URL becomes available to everyone in the room. Each browser fetches it directly; use HTTPS for remote media. Links requiring authentication, DRM, or blocked cross-origin access will not play."}
              {tab === "hls" && "This shared HLS playlist URL becomes available to everyone in the room. Video-on-demand playlists with a shared timeline are supported; live-only playlists are not."}
            </p>
            <div className="source-actions">
              <button type="submit" className="primary-room" disabled={!canEdit || busy || !value.trim()}>
                {busy ? "Sharing…" : "Share source"}
              </button>
            </div>
          </form>
        )}
        {error && <p role="alert" className="source-error">{error}</p>}
      </div>
    </div>
  );
}
