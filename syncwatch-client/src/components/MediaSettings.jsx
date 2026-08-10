import { useEffect, useRef } from "react";
import { Check, RotateCcw, Upload, X } from "lucide-react";
import { subtitleDefaults } from "../lib/subtitles";

function revealChoice(event) {
  // The browser only scrolls the hidden input into view, which can clip a wrapped label.
  if (event.target.matches(":focus-visible")) event.currentTarget.scrollIntoView({ block: "nearest" });
}

function TrackChoice({ group, track, selected, onSelect }) {
  const checked = selected === track.id;
  return (
    <label className="player-choice" onFocus={revealChoice}>
      <input type="radio" name={group} value={track.id} className="sr-only" checked={checked}
        disabled={Boolean(track.unsupported)} onChange={() => onSelect(track.id)} />
      <span className="player-choice-label">
        {track.label}
        {track.source === "external" && <span className="player-choice-meta">External</span>}
        {track.unsupported && <span className="player-choice-error">{track.unsupported}</span>}
      </span>
      {checked && <Check size={16} aria-hidden="true" />}
    </label>
  );
}

function SubtitleSettings({ subtitles }) {
  const { settings, setSettings, active } = subtitles;
  const update = (name, value) => setSettings((previous) => ({ ...previous, [name]: value }));
  return (
    <div className="player-settings">
      <label>
        Timing (seconds)
        <input aria-label="Subtitle timing" type="number" min="-600" max="600" step="0.1" value={settings.delay}
          onChange={(event) => update("delay", Math.max(-600, Math.min(600, Number(event.target.value) || 0)))} />
      </label>
      <p className="player-settings-hint">Negative: earlier. Positive: later.</p>
      <fieldset disabled={active?.format === "ass"}>
        <label>
          Font size: {settings.size}%
          <input aria-label="Subtitle font size" type="range" min="50" max="200" step="10" value={settings.size} onChange={(event) => update("size", Number(event.target.value))} />
        </label>
        <label>
          Text color
          <input aria-label="Subtitle text color" type="color" value={settings.color} onChange={(event) => update("color", event.target.value)} />
        </label>
        <label>
          Background: {settings.opacity}%
          <input aria-label="Subtitle background opacity" type="range" min="0" max="100" step="5" value={settings.opacity} onChange={(event) => update("opacity", Number(event.target.value))} />
        </label>
      </fieldset>
      {active?.format === "ass" && <p className="player-settings-hint">Original ASS/SSA styling and positioning are preserved. Timing adjustment is available.</p>}
      <button type="button" className="player-choice player-reset" onClick={() => setSettings({ ...subtitleDefaults })}>
        <RotateCcw size={15} /> Reset appearance
      </button>
    </div>
  );
}

export function MediaSettings({ menu, media, subtitles, onClose }) {
  const panel = useRef(null);
  const audio = menu === "Audio track";
  const quality = menu === "Quality";
  const { tracks, selected, loading, error } = audio ? media : subtitles;

  useEffect(() => {
    panel.current.scrollTop = 0;
    panel.current.focus({ preventScroll: true });
  }, [menu]);

  return (
    <div className="player-menu" id="player-menu" role="dialog" aria-label={menu} tabIndex={-1} ref={panel}>
      <div className="player-menu-title">
        <h2>{menu === "Settings" ? "Subtitle settings" : menu}</h2>
        <button type="button" aria-label="Close menu" onClick={onClose}><X size={16} /></button>
      </div>
      {menu === "Settings" ? <SubtitleSettings subtitles={subtitles} /> : quality ? (
        <>
          <TrackChoice group="Quality" track={{ id: "-1", label: "Auto" }}
            selected={String(media.hls?.selectedLevel ?? -1)} onSelect={(id) => media.hls?.selectLevel(Number(id))} />
          {(media.hls?.levels || []).map((level) => (
            <TrackChoice key={level.id} group="Quality" track={{ id: String(level.index), label: level.label }}
              selected={String(media.hls?.selectedLevel ?? -1)} onSelect={(id) => media.hls?.selectLevel(Number(id))} />
          ))}
          {!(media.hls?.levels || []).length && <p className="player-menu-hint">No quality levels reported yet.</p>}
        </>
      ) : (
        <>
          {loading && <p role="status" className="player-menu-status">{audio ? loading : "Loading subtitles…"}</p>}
          {error && <p role="alert" className="player-menu-error">{error}</p>}
          {!audio && <TrackChoice group={menu} track={{ id: "", label: "Off" }} selected={selected} onSelect={subtitles.setSelected} />}
          {tracks.map((track) => <TrackChoice key={track.id} group={menu} track={track} selected={selected}
            onSelect={audio ? media.selectAudio : subtitles.setSelected} />)}
          {audio && !tracks.length && !loading && <p className="player-menu-hint">No audio tracks detected</p>}
          {!audio && tracks.some((track) => track.unsupported) && (
            <p className="player-menu-hint">For unsupported subtitles, load an external text file.</p>
          )}
          {!audio && (
            <label className="player-choice player-upload" onFocus={revealChoice}>
              <Upload size={15} /> Load subtitles
              <input aria-label="Load subtitles" type="file" multiple accept=".srt,.vtt,.ass,.ssa" className="sr-only"
                onChange={(event) => { subtitles.loadFiles(Array.from(event.target.files)); event.target.value = ""; }} />
            </label>
          )}
        </>
      )}
    </div>
  );
}
