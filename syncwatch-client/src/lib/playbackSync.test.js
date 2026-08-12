import test from "node:test";
import assert from "node:assert/strict";
import { youtubePlaybackCorrection, youtubeSeekPending, youtubeSeekSettled } from "./playbackSync.js";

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

test("keeps a YouTube seek pending until its deadline", () => {
  assert.equal(youtubeSeekPending(100, 4100, 4099), true);
  assert.equal(youtubeSeekPending(100, 4100, 4100), false);
});

test("confirms paused YouTube seeks when the position reaches its target", () => {
  assert.equal(youtubeSeekSettled(100, 12, 12.4, 250, 2), true);
  assert.equal(youtubeSeekSettled(100, 12, 12.4, 250, 3), false);
});
