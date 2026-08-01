import { useEffect, useRef, useState } from "react";
import { createSubtitleCue, decodeSubtitle, parseSubtitles, subtitleDefaults, subtitleLimits } from "../lib/subtitles";

export function useSubtitles(videoRef) {
  const [tracks, setTracks] = useState([]);
  const [selected, setSelected] = useState("");
  const [settings, setSettings] = useState(subtitleDefaults);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const generationRef = useRef(0);
  const textTrackRef = useRef(null);
  const rendererRef = useRef(null);
  const delayRef = useRef(0);
  const active = tracks.find((track) => track.id === selected);

  useEffect(() => () => { generationRef.current++; }, []);

  async function loadFiles(files) {
    const generation = ++generationRef.current;
    setError("");
    if (files.length + tracks.length > subtitleLimits.files) {
      setError("You can load up to 16 subtitle files at a time.");
      return;
    }
    setLoading(true);
    const loaded = [];
    const errors = [];
    for (const file of files) {
      if (generation !== generationRef.current) return;
      try {
        if (file.size > subtitleLimits.bytes) throw new Error("Subtitle files must be smaller than 8 MB.");
        const extension = file.name.split(".").pop().toLowerCase();
        const parsed = parseSubtitles(decodeSubtitle(await file.arrayBuffer()), extension);
        loaded.push({ ...parsed, id: crypto.randomUUID(), label: file.name, source: "external" });
      } catch (err) {
        errors.push(`${file.name}: ${err.message}`);
      }
    }
    if (generation !== generationRef.current) return;
    setTracks((previous) => [...previous, ...loaded]);
    if (loaded.length) setSelected(loaded[0].id);
    setError(errors.join(" "));
    setLoading(false);
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    if (!textTrackRef.current || textTrackRef.current.video !== video) {
      textTrackRef.current = { video, track: video.addTextTrack("subtitles", "SyncWatch subtitles") };
    }
    const track = textTrackRef.current.track;
    track.mode = "hidden";
    for (const cue of Array.from(track.cues || [])) track.removeCue(cue);
    if (!active || active.format !== "vtt") {
      track.mode = "disabled";
      return undefined;
    }
    for (const cue of active.cues) {
      const nativeCue = createSubtitleCue(cue, settings.delay);
      if (nativeCue) track.addCue(nativeCue);
    }
    track.mode = "showing";
    return () => { track.mode = "disabled"; };
  }, [active, settings.delay, videoRef]);

  useEffect(() => {
    if (active?.format !== "ass") return undefined;
    const video = videoRef.current;
    let cancelled = false;
    let renderer;
    const repaint = () => {
      if (!renderer || cancelled || !video.videoWidth) return;
      renderer.manualRender({ mediaTime: video.currentTime, width: video.videoWidth, height: video.videoHeight, expectedDisplayTime: performance.now() }, true).catch(() => {
        if (!cancelled) setError("Unable to render these ASS/SSA subtitles. Try another subtitle file.");
      });
    };
    import("../lib/assRenderer").then(async ({ createAssRenderer }) => {
      if (cancelled) return;
      renderer = createAssRenderer(video, active.content, 0);
      rendererRef.current = renderer;
      await renderer.ready;
      if (cancelled) return;
      renderer.timeOffset = -delayRef.current;
      repaint();
    }).catch(() => {
      if (!cancelled) setError("ASS/SSA rendering is unavailable in this browser. Try SRT or WebVTT subtitles.");
    });
    for (const name of ["seeked", "pause", "loadedmetadata"]) video.addEventListener(name, repaint);
    return () => {
      cancelled = true;
      rendererRef.current = null;
      for (const name of ["seeked", "pause", "loadedmetadata"]) video.removeEventListener(name, repaint);
      renderer?.destroy().catch(() => {});
    };
  }, [active, videoRef]);

  useEffect(() => {
    delayRef.current = settings.delay;
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.timeOffset = -settings.delay;
    const video = videoRef.current;
    renderer.ready.then(() => {
      if (rendererRef.current !== renderer || !video.videoWidth) return;
      return renderer.manualRender({ mediaTime: video.currentTime, width: video.videoWidth, height: video.videoHeight, expectedDisplayTime: performance.now() }, true);
    }).catch(() => {});
  }, [settings.delay, videoRef]);

  return { tracks, selected, setSelected, active, settings, setSettings, error, loading, loadFiles, setError };
}
