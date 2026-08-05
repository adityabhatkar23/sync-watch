import { useState } from "react";
import { Captions, RotateCcw, Upload } from "lucide-react";
import { subtitleDefaults } from "../lib/subtitles";

const controlClass = "bg-white border-2 border-black px-2 py-1 text-near-black text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ice-blue";

export function MediaSettings({ subtitles, audio }) {
  const [open, setOpen] = useState(false);
  const { tracks, selected, setSelected, settings, setSettings, active, error, loading, loadFiles } = subtitles;
  const update = (name, value) => setSettings((previous) => ({ ...previous, [name]: value }));

  return (
    <div className="w-full max-w-4xl mt-4 font-jetbrains">
      <button type="button" aria-expanded={open} aria-controls="media-settings" onClick={() => setOpen(!open)}
        className="flex items-center gap-2 bg-ice-blue border-2 border-black px-3 py-2 text-xs uppercase font-bold text-near-black shadow-[3px_3px_0px_0px_#000000] focus-visible:outline-2 focus-visible:outline-accent-white">
        <Captions size={18} /> Audio & subtitles
      </button>
      {open && (
        <div id="media-settings" className="mt-3 p-4 bg-accent-white border-4 border-black shadow-[5px_5px_0px_0px_#000000] text-near-black space-y-3">
          <p className="text-xs">Your audio and subtitle choices apply only to you.</p>
          {audio}
          <div className="flex flex-wrap gap-3 items-end">
            <label className="flex flex-col gap-1 text-xs font-bold flex-1 min-w-48">
              Subtitles
              <select aria-label="Subtitles" className={controlClass} value={selected} onChange={(event) => setSelected(event.target.value)}>
                <option value="">Off</option>
                {tracks.map((track) => <option key={track.id} value={track.id} disabled={Boolean(track.unsupported)}>{track.label}{track.unsupported ? ` — ${track.unsupported}` : ""}</option>)}
              </select>
            </label>
            <label className={`${controlClass} cursor-pointer flex items-center gap-2 relative overflow-hidden`}>
              <Upload size={16} /> Load subtitles
              <input aria-label="Load subtitles" type="file" multiple accept=".srt,.vtt,.ass,.ssa"
                className="absolute inset-0 opacity-0 cursor-pointer"
                onChange={(event) => { loadFiles(Array.from(event.target.files)); event.target.value = ""; }} />
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs font-bold">
              Timing (seconds)
              <input aria-label="Subtitle timing" type="number" min="-600" max="600" step="0.1" value={settings.delay} className={`${controlClass} w-28`}
                onChange={(event) => update("delay", Math.max(-600, Math.min(600, Number(event.target.value) || 0)))} />
            </label>
            <p className="text-xs pb-1">Negative: earlier. Positive: later.</p>
          </div>
          <fieldset disabled={active?.format === "ass"} className="flex flex-wrap items-end gap-4 disabled:opacity-50">
            <label className="flex flex-col gap-1 text-xs font-bold">
              Font size: {settings.size}%
              <input aria-label="Subtitle font size" type="range" min="50" max="200" step="10" value={settings.size} onChange={(event) => update("size", Number(event.target.value))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-bold">
              Text color
              <input aria-label="Subtitle text color" type="color" value={settings.color} onChange={(event) => update("color", event.target.value)} className="h-7 w-12" />
            </label>
            <label className="flex flex-col gap-1 text-xs font-bold">
              Background: {settings.opacity}%
              <input aria-label="Subtitle background opacity" type="range" min="0" max="100" step="5" value={settings.opacity} onChange={(event) => update("opacity", Number(event.target.value))} />
            </label>
          </fieldset>
          {active?.format === "ass" && <p className="text-xs">Original ASS/SSA styling and positioning are preserved. Timing adjustment is available.</p>}
          <button type="button" className={`${controlClass} flex gap-2 items-center`} onClick={() => setSettings({ ...subtitleDefaults })}><RotateCcw size={14} /> Reset subtitle settings</button>
          {loading && <p role="status" className="text-xs">Loading subtitles…</p>}
          {tracks.some((track) => track.unsupported) && <p className="text-xs">Bitmap subtitles such as PGS and VobSub cannot be rendered. Load a text subtitle file instead.</p>}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
    </div>
  );
}
