import { useEffect, useMemo, useRef, useState } from "react";
import { createSubtitleCue, decodeSubtitle, parseSubtitles, subtitleDefaults, subtitleLimits } from "../lib/subtitles";

export function useSubtitles(videoRef, file) {
  const [tracks, setTracks] = useState([]);
  const [selected, setSelected] = useState("");
  const [settings, setSettings] = useState(subtitleDefaults);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingEmbedded, setLoadingEmbedded] = useState("");
  const [embedded, setEmbedded] = useState(null);
  const generationRef = useRef(0);
  const textTrackRef = useRef(null);
  const rendererRef = useRef(null);
  const delayRef = useRef(0);
  const selectedTrack = tracks.find((track) => track.id === selected && (!track.file || track.file === file));
  const active = useMemo(() => selectedTrack?.load
    ? embedded?.id === selected ? { ...selectedTrack, ...embedded.data } : null
    : selectedTrack, [selectedTrack, embedded, selected]);

  useEffect(() => () => { generationRef.current++; }, []);

  async function loadFiles(files) {
    const generation = ++generationRef.current;
    setError("");
    if (files.length + tracks.filter((track) => track.source === "external").length > subtitleLimits.files) {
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
    if (!file) return undefined;
    let cancelled = false;
    import("../lib/mediaSubtitles").then(async ({ inspectEmbeddedSubtitles }) => {
      const embeddedTracks = await inspectEmbeddedSubtitles(file);
      if (cancelled) return;
      setTracks((previous) => [...previous.filter((track) => track.source === "external"), ...embeddedTracks.map((track) => ({ ...track, file }))]);
      setEmbedded(null);
      setSelected((previous) => {
        if (previous && !previous.startsWith("embedded-")) return previous;
        return embeddedTracks.find((track) => !track.unsupported && track.forced)?.id ||
          embeddedTracks.find((track) => !track.unsupported && track.default)?.id || "";
      });
    }).catch(() => {
      if (!cancelled) {
        setTracks((previous) => previous.filter((track) => track.source === "external"));
        setSelected((previous) => previous.startsWith("embedded-") ? "" : previous);
        setError("Embedded subtitles could not be read from this file. You can still load external subtitles.");
      }
    });
    return () => { cancelled = true; };
  }, [file]);

  useEffect(() => {
    if (!selectedTrack?.load || selectedTrack.unsupported) return undefined;
    const video = videoRef.current;
    let cancelled = false;
    let controller;
    let range;
    let pending = false;
    let failed = false;
    const load = async () => {
      const time = Math.max(0, video.currentTime - delayRef.current);
      if (failed || (range && time >= range.start && time < range.end)) return;
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      const start = Math.max(0, Math.floor(time / 60) * 60 - 30);
      const end = start + 120;
      range = { start, end: end - 15 };
      pending = true;
      setLoadingEmbedded(selectedTrack.id);
      try {
        const data = await selectedTrack.load(start, end, signal);
        if (cancelled || signal.aborted) return;
        setEmbedded({ id: selectedTrack.id, data });
        setError("");
      } catch (err) {
        if (cancelled || signal.aborted) return;
        failed = true;
        setError(`Unable to load embedded subtitles. ${err.message}`);
      } finally {
        if (!cancelled && !signal.aborted) { pending = false; setLoadingEmbedded(""); }
      }
    };
    const update = () => { if (!pending || video.seeking) load(); };
    load();
    for (const name of ["timeupdate", "seeking", "seeked", "subtitleoffsetchange"]) video.addEventListener(name, update);
    return () => {
      cancelled = true;
      controller?.abort();
      for (const name of ["timeupdate", "seeking", "seeked", "subtitleoffsetchange"]) video.removeEventListener(name, update);
    };
  }, [selectedTrack, videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    if (!textTrackRef.current || textTrackRef.current.video !== video) {
      textTrackRef.current = { video, track: video.addTextTrack("subtitles", "SyncWatch subtitles") };
    }
    const track = textTrackRef.current.track;
    for (const native of Array.from(video.textTracks)) {
      if (native !== track) native.mode = "disabled";
    }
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
    const repaint = async () => {
      if (!renderer || cancelled) return;
      try {
        await renderer.ready;
        if (cancelled || !video.videoWidth) return;
        await renderer.manualRender({ mediaTime: video.currentTime, width: video.videoWidth, height: video.videoHeight, expectedDisplayTime: performance.now() }, true);
      } catch {
        if (!cancelled) setError("Unable to render these ASS/SSA subtitles. Try another subtitle file.");
      }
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
    videoRef.current?.dispatchEvent(new Event("subtitleoffsetchange"));
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.timeOffset = -settings.delay;
    const video = videoRef.current;
    renderer.ready.then(() => {
      if (rendererRef.current !== renderer || !video.videoWidth) return;
      return renderer.manualRender({ mediaTime: video.currentTime, width: video.videoWidth, height: video.videoHeight, expectedDisplayTime: performance.now() }, true);
    }).catch(() => {});
  }, [settings.delay, videoRef]);

  return { tracks, selected, setSelected, active, settings, setSettings, error, loading: loading || (Boolean(selected) && loadingEmbedded === selected), loadFiles, setError };
}
