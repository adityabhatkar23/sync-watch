import { useEffect, useMemo, useRef, useState } from "react";
import { preferredTrack, savePreferences, trackKey } from "../lib/mediaPreferences";
import { createSubtitleCue, decodeSubtitle, parseSubtitles, subtitleDefaults, subtitleLimits } from "../lib/subtitles";

export function useSubtitles(videoRef, file, preferences, resetKey, preserveNativeTracks = false) {
  const [tracks, setTracks] = useState([]);
  const [selected, setSelected] = useState("");
  const [choice, setChoice] = useState({ settings: subtitleDefaults });
  const settings = choice.preferences === preferences ? choice.settings : preferences?.settings || choice.settings;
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

  useEffect(() => {
    if (resetKey === undefined) return;
    generationRef.current++;
    setTracks([]);
    setSelected("");
    setEmbedded(null);
    setError("");
    setLoading(false);
    setLoadingEmbedded("");
  }, [resetKey]);

  function changeSettings(update) {
    const next = typeof update === "function" ? update(settings) : update;
    setChoice({ preferences, settings: next });
    savePreferences(preferences?.id, { settings: next });
  }

  function selectTrack(id) {
    const track = tracks.find((track) => track.id === id && (!track.file || track.file === file));
    if (id && (!track || track.unsupported)) return;
    setSelected(id);
    const subtitle = id ? trackKey(track) : "off";
    if (subtitle) savePreferences(preferences?.id, { subtitle });
  }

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
    if (!file || preferences === null) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    import("../lib/mediaSubtitles").then(async ({ inspectEmbeddedSubtitles }) => {
      const embeddedTracks = await inspectEmbeddedSubtitles(file, signal);
      if (signal.aborted) return;
      setTracks((previous) => [...previous.filter((track) => track.source === "external"), ...embeddedTracks.map((track) => ({ ...track, file }))]);
      setEmbedded(null);
      setSelected((previous) => {
        if (previous && !previous.startsWith("embedded-")) return previous;
        if (preferences?.subtitle === "off") return "";
        return preferredTrack(embeddedTracks, preferences?.subtitle)?.id ||
          embeddedTracks.find((track) => !track.unsupported && track.forced)?.id ||
          embeddedTracks.find((track) => !track.unsupported && track.default)?.id || "";
      });
    }).catch((err) => {
      if (!signal.aborted) {
        setTracks((previous) => previous.filter((track) => track.source === "external"));
        setSelected((previous) => previous.startsWith("embedded-") ? "" : previous);
        setError(`Unable to inspect embedded subtitles. ${err.message} Try an external subtitle file.`);
      }
    });
    return () => controller.abort();
  }, [file, preferences]);

  useEffect(() => {
    if (!selectedTrack?.load || selectedTrack.unsupported) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const video = videoRef.current;
    const getTime = () => Math.max(0, video.currentTime - delayRef.current);
    setLoadingEmbedded(selectedTrack.id);
    setError("");
    const load = async () => {
      try {
        const data = await selectedTrack.load(0, Infinity, signal, getTime);
        if (signal.aborted) return;
        setEmbedded({ id: selectedTrack.id, data });
      } catch (err) {
        if (!signal.aborted) setError(`Unable to load embedded subtitles. ${err.message} Try another track or an external file.`);
      } finally {
        if (!signal.aborted) setLoadingEmbedded("");
      }
    };
    load();
    return () => {
      controller.abort();
      setEmbedded(null);
    };
  }, [selectedTrack, videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    if (!textTrackRef.current || textTrackRef.current.video !== video) {
      textTrackRef.current = { video, track: video.addTextTrack("subtitles", "SyncWatch subtitles") };
    }
    const text = textTrackRef.current;
    const track = text.track;
    for (const native of Array.from(video.textTracks)) {
      if (native !== track && !preserveNativeTracks) native.mode = "disabled";
    }
    track.mode = "hidden";
    for (const cue of Array.from(track.cues || [])) track.removeCue(cue);
    if (!active || active.format !== "vtt") {
      track.mode = "disabled";
      return undefined;
    }
    let cancelled = false;
    const cues = active.cues.slice();
    const append = (batch) => {
      for (const cue of batch) {
        const nativeCue = createSubtitleCue(cue, delayRef.current);
        if (nativeCue) track.addCue(nativeCue);
      }
    };
    text.refresh = () => {
      for (const cue of Array.from(track.cues || [])) track.removeCue(cue);
      append(cues);
    };
    append(cues);
    track.mode = "showing";
    const readMore = async () => {
      for await (const batch of active.batches) {
        if (cancelled) return;
        cues.push(...batch);
        append(batch);
      }
    };
    if (active.batches) readMore().catch((err) => {
      if (!cancelled) setError(`Unable to load more subtitles. ${err.message} Try another track or an external file.`);
    });
    return () => {
      cancelled = true;
      text.refresh = null;
      track.mode = "disabled";
    };
  }, [active, videoRef, preserveNativeTracks]);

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
      if (!active.batches) return;
      for await (const batch of active.batches) {
        if (cancelled) return;
        await renderer.renderer.processData(`${active.dialogue(batch)}\n`);
        const time = video.currentTime - delayRef.current;
        if (batch.some((cue) => cue.start <= time && cue.end > time)) await repaint();
      }
    }).catch((err) => {
      if (!cancelled) setError(`Unable to load ASS/SSA subtitles. ${err.message} Try another track or an external file.`);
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
    textTrackRef.current?.refresh?.();
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.timeOffset = -settings.delay;
    const video = videoRef.current;
    renderer.ready.then(() => {
      if (rendererRef.current !== renderer || !video.videoWidth) return;
      return renderer.manualRender({ mediaTime: video.currentTime, width: video.videoWidth, height: video.videoHeight, expectedDisplayTime: performance.now() }, true);
    }).catch(() => {
      if (rendererRef.current === renderer) setError("Unable to adjust ASS/SSA subtitle timing. Try another track.");
    });
  }, [settings.delay, videoRef]);

  return { tracks, selected, setSelected: selectTrack, active, settings, setSettings: changeSettings, error, loading: loading || (Boolean(selected) && loadingEmbedded === selected), loadFiles, setError };
}
