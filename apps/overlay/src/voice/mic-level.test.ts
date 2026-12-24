import { expect, test } from "bun:test";
import { createMicLevel } from "./mic-level.js";
import { MIC_FRAME_MS } from "./pcm.js";

const tone = (db: number): Int16Array => {
  const amp = 32_768 * Math.SQRT2 * 10 ** (db / 20);
  return Int16Array.from({ length: 640 }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * i) / 64)));
};
const hold = (level: (f: Int16Array) => number, db: number, ms: number): number => {
  let last = 0;
  for (let t = 0; t < ms; t += MIC_FRAME_MS) last = level(tone(db));
  return last;
};

test("silence and an empty frame are zero", () => {
  const level = createMicLevel();
  expect(level(new Int16Array(640))).toBe(0);
  expect(level(new Int16Array(0))).toBe(0);
});

test("a louder voice gives a higher level, up to one", () => {
  const at = (db: number): number => createMicLevel()(tone(db));
  expect(at(-35)).toBeGreaterThan(0.1);
  expect(at(-25)).toBeGreaterThan(at(-35) + 0.2);
  expect(at(-10)).toBe(1);
});

test("a quiet room does not move it, even after full silence", () => {
  const level = createMicLevel();
  hold(level, -90, 5_000);
  expect(level(tone(-54))).toBe(0);
});

test("a steady noise fades to zero, and a voice over it still shows", () => {
  const level = createMicLevel();
  expect(hold(level, -38, 10_000)).toBe(0);
  expect(level(tone(-18))).toBeGreaterThan(0.6);
});

test("a long speech with short pauses does not fade", () => {
  const level = createMicLevel();
  let last = 0;
  for (let i = 0; i < 60; i++) {
    last = hold(level, -22, 900);
    hold(level, -55, 120);
  }
  expect(last).toBeGreaterThan(0.6);
});
