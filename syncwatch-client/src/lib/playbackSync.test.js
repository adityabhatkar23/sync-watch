import test from "node:test";
import assert from "node:assert/strict";
import { youtubePlaybackCorrection } from "./playbackSync.js";

test("waits through an asynchronous YouTube seek cooldown", () => {
  assert.deepEqual(youtubePlaybackCorrection({
    drift: 1.1,
    mode: "seek",
    isPlaying: true,
    nominalRate: 1,
    ready: true,
    buffering: false,
    seeking: false,
    force: false,
    seekCooldown: true,
  }), { mode: "waiting", rate: 1, seek: false });
});

test("uses supported YouTube rates only while catching up", () => {
  assert.deepEqual(youtubePlaybackCorrection({
    drift: 0.5,
    mode: "idle",
    isPlaying: true,
    nominalRate: 1,
    ready: true,
    buffering: false,
    seeking: false,
    force: false,
  }), { mode: "rate", rate: 1.25, seek: false });
});
