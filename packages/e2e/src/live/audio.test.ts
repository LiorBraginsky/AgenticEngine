import { expect, test } from "bun:test";
import { readWav, resample, wavBytes, withSilence } from "./audio.js";

test("a WAV written is read back the same", () => {
  const pcm = Int16Array.from([0, 1, -1, 32767, -32768, 1234]);
  const back = readWav(wavBytes(pcm, 24_000));
  expect(back.rate).toBe(24_000);
  expect([...back.pcm]).toEqual([...pcm]);
});

test("resampling 24 kHz → 16 kHz keeps the duration and the level", () => {
  const pcm = new Int16Array(24_000).fill(1000);
  const out = resample(pcm, 24_000, 16_000);
  expect(out.length).toBe(16_000);
  expect(out.every((v) => v === 1000)).toBe(true);
});

test("silence is appended at the end", () => {
  const out = withSilence(Int16Array.from([5, 5]), 0.001, 16_000);
  expect([...out]).toEqual([5, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});
