import { useCallback, useEffect, useRef, useState } from "react";
import { autoplayBlockedMessage } from "../lib/playbackSync";
import { localSample, preferredTrack, readPreferences, savePreferences, trackKey, watchProgress } from "../lib/mediaPreferences";

function startProgress(session, video) {
  if (!session.preferences?.id) return;
  const url = session.remux?.url || session.url;
  session.stopProgress = watchProgress(video, session.preferences.id, () => video.currentSrc === url);
}

export function useMediaTracks(videoRef, onReady, enabled = true) {
  const [file, setFile] = useState(null);
  const [preferences, setPreferences] = useState(null);
  const [duration, setDuration] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");
  const sessionRef = useRef(null);
  const operationRef = useRef(null);
  const onReadyRef = useRef(onReady);
  const enabledRef = useRef(enabled);

  useEffect(() => { onReadyRef.current = onReady; }, [onReady]);
  useEffect(() => { enabledRef.current = enabled; }, [enabled]);

  const disposeCurrent = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    session.stopProgress?.();
    operationRef.current?.controller.abort();
    operationRef.current = null;
    session.media?.input.dispose();
    session.file.reader?.dispose();
    session.sampleController.abort();
    session.inspectionController?.abort();
    session.remuxController?.abort();
    session.remux?.dispose();
    if (session.url) URL.revokeObjectURL(session.url);
  }, []);

  function isCurrent() {
    const session = sessionRef.current;
    const video = videoRef.current;
    return session && session.preferences === preferences && !operationRef.current &&
      video?.currentSrc === (session.remux?.url || session.url) && video.src === video.currentSrc;
  }

  function onMetadata() {
    const video = videoRef.current;
    if (video && video.currentSrc === sessionRef.current?.url && Number.isFinite(video.duration) && video.duration > 0) {
      setDuration(video.duration);
    }
  }

  const selectAudio = useCallback(async (id, reason = "user") => {
    const session = sessionRef.current;
    const video = videoRef.current;
    if (!session?.media || !video) return;
    const fallback = reason === "fallback";
    const track = session.media.tracks.find((track) => track.id === id);
    if (track?.unsupported || (!track && !fallback)) return;
    function selected() {
      session.selected = id;
      setSelected(id);
      if (reason === "user") savePreferences(session.preferences?.id, { audio: trackKey(track) });
    }
    const nativeTracks = video.audioTracks;
    if (!session.file.reader && !session.remux && nativeTracks?.length === session.media.tracks.length && track) {
      const previous = Array.from(nativeTracks).map((track) => track.enabled);
      try {
        Array.from(nativeTracks).forEach((native, index) => { native.enabled = index === track.track.number - 1; });
        if (Array.from(nativeTracks).filter((track) => track.enabled).length !== 1) throw new Error("Audio selection failed");
        selected();
        setError("");
        return;
      } catch {
        Array.from(nativeTracks).forEach((track, index) => { track.enabled = previous[index]; });
      }
    }
    const old = operationRef.current;
    const snapshot = old?.snapshot || { time: video.currentTime, playing: !video.paused, rate: video.playbackRate, volume: video.volume, muted: video.muted };
    session.stopProgress?.();
    session.stopProgress = null;
    old?.controller.abort();
    const controller = new AbortController();
    const operation = { controller, snapshot };
    operationRef.current = operation;
    onReadyRef.current("sourcechange");
    video.pause();
    setLoading(fallback ? "Preparing compatible playback…" : "Switching audio…");
    setError("");
    let playback;
    let restore;
    const previousId = session.selected;
    try {
      const { createRemuxPlayback, waitForMedia } = await import("../lib/mediaRemux");
      controller.signal.throwIfAborted();
      session.remux?.dispose();
      session.remuxController?.abort();
      session.remux = null;
      session.remuxController = controller;
      restore = async () => {
        const previous = session.media.tracks.find((track) => track.id === previousId);
        if (previous?.format || (!previous && session.media.silentFormat)) {
          playback = createRemuxPlayback(video, session.media, previous, snapshot.time, controller.signal, (error) => {
            if (!controller.signal.aborted) setError(error.message);
          });
          session.remux = playback;
          await playback.ready;
        } else {
          await waitForMedia(video, "loadedmetadata", controller.signal, () => { video.src = session.url; });
          if (snapshot.time > 0) await waitForMedia(video, "seeked", controller.signal, () => { video.currentTime = snapshot.time; });
          if (video.readyState < 3) await waitForMedia(video, "canplay", controller.signal);
        }
        controller.signal.throwIfAborted();
        video.volume = snapshot.volume;
        video.muted = snapshot.muted;
        video.playbackRate = snapshot.rate;
        if (snapshot.playing) await video.play();
      };
      playback = createRemuxPlayback(video, session.media, track, snapshot.time, controller.signal, (err) => {
        if (sessionRef.current === session && !controller.signal.aborted) setError(err.message);
      });
      session.remux = playback;
      await playback.ready;
      controller.signal.throwIfAborted();
      video.volume = snapshot.volume;
      video.muted = snapshot.muted;
      video.playbackRate = snapshot.rate;
      if (snapshot.playing) {
        try { await video.play(); } catch (err) {
          if (err.name === "NotAllowedError") setError(autoplayBlockedMessage);
          else throw err;
        }
      }
      controller.signal.throwIfAborted();
      selected();
    } catch (err) {
      if (controller.signal.aborted || sessionRef.current !== session) return;
      playback?.dispose();
      session.remux = null;
      setSelected(previousId || "");
      let restored = false;
      if (restore && !fallback) {
        setLoading("Restoring previous audio…");
        try {
          await restore();
          restored = true;
        } catch {
          playback?.dispose();
          session.remux = null;
        }
      }
      if (!controller.signal.aborted && sessionRef.current === session) {
        setError(restored ? `Unable to switch audio. ${err.message} Your previous audio track was restored.`
          : `${err.message} Choose another audio track or reload the media file.`);
      }
    } finally {
      if (operationRef.current === operation && sessionRef.current === session) {
        operationRef.current = null;
        startProgress(session, video);
        setLoading("");
        onReadyRef.current("sourceready");
      }
    }
  }, [videoRef]);

  const loadFile = useCallback(async (nextFile) => {
    if (!enabledRef.current || !nextFile || !videoRef.current) return;
    const previous = sessionRef.current;
    previous?.stopProgress?.();
    operationRef.current?.controller.abort();
    operationRef.current = null;
    previous?.media?.input.dispose();
    previous?.file.reader?.dispose();
    previous?.sampleController.abort();
    previous?.inspectionController?.abort();
    previous?.remuxController?.abort();
    previous?.remux?.dispose();
    if (previous?.url) URL.revokeObjectURL(previous.url);
    const session = {
      file: nextFile, url: nextFile.reader ? "" : URL.createObjectURL(nextFile), media: null, selected: "", remux: null,
      inspectionController: new AbortController(), sampleController: new AbortController(),
    };
    sessionRef.current = session;
    setFile(nextFile);
    setPreferences(null);
    setDuration(null);
    setTracks([]);
    setSelected("");
    setError("");
    setLoading("Detecting media tracks…");
    onReadyRef.current("filechange");
    if (session.url) videoRef.current.src = session.url;
    const sampling = localSample(nextFile, session.sampleController).then((id) => {
      if (sessionRef.current !== session) return;
      session.preferences = readPreferences(id);
      setPreferences(session.preferences);
      if (!operationRef.current) startProgress(session, videoRef.current);
    });
    let timeout;
    try {
      const { inspectMedia } = await import("../lib/mediaTracks");
      if (sessionRef.current !== session) return;
      let input = nextFile;
      if (nextFile.reader) {
        const { CustomSource } = await import("mediabunny");
        if (sessionRef.current !== session) return;
        const reader = nextFile.reader;
        let metadataRemaining = 32 * 1024 * 1024;
        // The media session owns the channel. Failed inspection must not trigger ICE retries.
        input = new CustomSource({
          getSize: reader.getSize, maxCacheSize: reader.maxCacheSize, prefetchProfile: reader.prefetchProfile,
          read(start, end) {
            if (!session.inspected) {
              metadataRemaining -= end - start;
              if (metadataRemaining < 0) throw new Error("This file exceeds the metadata read limit.");
            }
            return reader.read(start, end);
          },
        });
      }
      const inspection = inspectMedia(input, session.inspectionController.signal);
      const media = await Promise.race([inspection, new Promise((_, reject) => {
        timeout = setTimeout(() => {
          session.inspectionController.abort();
          reject(new Error("Media track detection timed out."));
        }, 15000);
      })]);
      if (sessionRef.current !== session) { media.input.dispose(); return; }
      session.media = media;
      if (Number.isFinite(media.duration) && media.duration > 0) setDuration(media.duration);
      const nativeTracks = videoRef.current.audioTracks;
      if (nativeTracks?.length === media.tracks.length && videoRef.current.readyState >= 2) {
        for (const track of media.tracks) {
          const codec = await track.track.getCodecParameterString().catch(() => "");
          if (codec && videoRef.current.canPlayType(`audio/mp4; codecs="${codec}"`)) track.unsupported = "";
        }
      }
      const mime = nextFile.reader ? "" : await media.input.getMimeType();
      if (nextFile.reader || media.tracks.length > 1) await sampling;
      if (sessionRef.current !== session) return;
      session.inspected = true;
      setTracks(media.tracks);
      const active = media.tracks.find((track) => track.default) || media.tracks[0];
      const preferred = preferredTrack(media.tracks, session.preferences?.audio);
      session.selected = active?.id || "";
      setSelected(session.selected);
      if (nextFile.reader || videoRef.current.error || !videoRef.current.canPlayType(mime)) {
        const playable = preferred?.format ? preferred : active?.format ? active : media.tracks.find((track) => track.format);
        if (playable || media.silentFormat) {
          setLoading("");
          await selectAudio(playable?.id || "", "fallback");
          if (sessionRef.current === session && !playable && media.tracks.length) setError("No audio codec in this file is supported by this browser. Playing video without audio.");
        } else setError("The video or audio codec in this file is unsupported by this browser.");
      } else if (preferred && preferred !== active) {
        await selectAudio(preferred.id, "restore");
      }
    } catch (err) {
      if (sessionRef.current === session) setError(`Unable to detect media tracks. ${err.message}`);
    } finally {
      clearTimeout(timeout);
      if (sessionRef.current === session && !operationRef.current) setLoading("");
    }
  }, [videoRef, selectAudio]);

  const recoverMedia = useCallback(() => {
    const session = sessionRef.current;
    if (!session?.inspected || session.remux || operationRef.current) return;
    const track = session.media.tracks.find((track) => track.id === session.selected && track.format) || session.media.tracks.find((track) => track.format);
    if (track || session.media.silentFormat) selectAudio(track?.id || "", "fallback");
  }, [selectAudio]);

  const clear = useCallback(() => {
    disposeCurrent();
    videoRef.current?.pause();
    if (videoRef.current && videoRef.current.getAttribute("src")) {
      videoRef.current.removeAttribute("src");
      videoRef.current.load();
    }
    setFile(null);
    setPreferences(null);
    setDuration(null);
    setTracks([]);
    setSelected("");
    setLoading("");
    setError("");
  }, [disposeCurrent, videoRef]);
  useEffect(() => { if (!enabled) clear(); }, [enabled, clear]);

  useEffect(() => () => { disposeCurrent(); }, [disposeCurrent]);

  return { clear, file, preferences, isCurrent, duration, onMetadata, tracks, selected, selectAudio, loading, error, loadFile, recoverMedia };
}
