import { Input, CustomSource, BlobSource, MP4, QTFF, MATROSKA, WEBM, EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource, Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat } from "mediabunny";

import { trackLabel } from "./trackLabels.js";

function playbackFormat(videoCodec, audioCodec, videoParameter, audioParameter) {
  if (!globalThis.MediaSource) return null;
  const codecs = [videoParameter, audioParameter].filter(Boolean).join(", ");
  for (const type of ["mp4", "webm"]) {
    const mime = `video/${type}; codecs="${codecs}"`;
    const format = type === "mp4" ? new Mp4OutputFormat({ fastStart: "fragmented" }) : new WebMOutputFormat({ appendOnly: true });
    if (format.getSupportedVideoCodecs().includes(videoCodec) && (!audioCodec || format.getSupportedAudioCodecs().includes(audioCodec)) && MediaSource.isTypeSupported(mime)) {
      return { type, mime };
    }
  }
  return null;
}

export async function inspectMedia(file, signal) {
  const input = new Input({ source: file instanceof CustomSource ? file : new BlobSource(file, { maxCacheSize: 8 * 1024 * 1024 }), formats: [MP4, QTFF, MATROSKA, WEBM] });
  const cancel = () => input.dispose();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("No video track was found in this file.");
    const videoCodec = await video.getCodec();
    const videoParameter = videoCodec ? await video.getCodecParameterString() : "";
    const audioTracks = await input.getAudioTracks();
    if (audioTracks.length > 64) throw new Error("This file contains too many audio tracks.");
    const tracks = await Promise.all(audioTracks.map(async (track, index) => {
      const [codec, language, title, channels, disposition] = await Promise.all([
        track.getCodec(), track.getLanguageCode(), track.getName(), track.getNumberOfChannels(), track.getDisposition(),
      ]);
      const parameter = codec ? await track.getCodecParameterString() : "";
      const format = codec ? playbackFormat(videoCodec, codec, videoParameter, parameter) : null;
      const info = { id: String(track.id), track, codec: codec || String(await track.getInternalCodecId() || "Unknown"), language, title, channels, default: disposition.default, format };
      return { ...info, label: trackLabel(info, index), unsupported: format ? "" : "Unsupported in this browser" };
    }));
    const format = await input.getFormat();
    const duration = await input.getDurationFromMetadata();
    signal?.throwIfAborted();
    return { input, video, tracks, duration, container: format.name, videoCodec, videoParameter, silentFormat: playbackFormat(videoCodec, null, videoParameter, null) };
  } catch (error) {
    input.dispose();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export async function remuxSegment(media, audio, startTime, endTime, signal) {
  const format = audio ? audio.format : media.silentFormat;
  if (!format) throw new Error("These video or audio codecs cannot be played in this browser.");
  const videoSink = new EncodedPacketSink(media.video);
  const audioSink = audio ? new EncodedPacketSink(audio.track) : null;
  let videoPacket = await videoSink.getKeyPacket(startTime) || await videoSink.getFirstKeyPacket();
  if (!videoPacket) throw new Error("No playable video frames were found.");
  const boundary = await videoSink.getKeyPacket(endTime, { metadataOnly: true });
  const nextBoundary = boundary && boundary.timestamp > videoPacket.timestamp
    ? boundary : await videoSink.getNextKeyPacket(videoPacket, { metadataOnly: true });
  const end = nextBoundary?.timestamp > startTime ? nextBoundary.timestamp : Infinity;
  let audioPacket = audioSink ? await audioSink.getPacket(Math.max(0, videoPacket.timestamp)) || await audioSink.getFirstPacket() : null;
  const videoConfig = await media.video.getDecoderConfig();
  const audioConfig = audio ? await audio.track.getDecoderConfig() : null;
  const output = new Output({
    format: format.type === "mp4" ? new Mp4OutputFormat({ fastStart: "fragmented" }) : new WebMOutputFormat({ appendOnly: true }),
    target: new BufferTarget(),
  });
  const videoSource = new EncodedVideoPacketSource(media.videoCodec);
  const audioSource = audio ? new EncodedAudioPacketSource(await audio.track.getCodec()) : null;
  output.addVideoTrack(videoSource, { rotation: await media.video.getRotation() });
  if (audioSource) output.addAudioTrack(audioSource);
  const check = () => {
    signal?.throwIfAborted();
    if (performance.now() - startedAt > 15000 || bytes > 64 * 1024 * 1024 || count > 100000) {
      throw new Error("This media segment exceeds the browser playback limits.");
    }
  };
  const startedAt = performance.now();
  let bytes = 0;
  let count = 0;
  try {
    await output.start();
    const beforeEnd = () => videoPacket && (!nextBoundary || videoPacket.sequenceNumber < nextBoundary.sequenceNumber);
    while (beforeEnd() || (audioPacket && audioPacket.timestamp < end)) {
      check();
      if (beforeEnd() && (!audioPacket || audioPacket.timestamp >= end || videoPacket.timestamp <= audioPacket.timestamp)) {
        bytes += videoPacket.data.byteLength;
        count++;
        await videoSource.add(videoPacket, { decoderConfig: videoConfig });
        videoPacket = await videoSink.getNextPacket(videoPacket);
      } else {
        bytes += audioPacket.data.byteLength;
        count++;
        await audioSource.add(audioPacket, { decoderConfig: audioConfig });
        audioPacket = await audioSink.getNextPacket(audioPacket);
      }
    }
    check();
    await output.finalize();
    return { data: output.target.buffer, end, mime: format.mime, done: !videoPacket };
  } catch (error) {
    await output.cancel();
    throw error;
  }
}
