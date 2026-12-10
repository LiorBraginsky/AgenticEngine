import { test, expect } from "bun:test";
import { levelActive, receiveLevel, SILENT, STALE_AFTER_MS, stepLevel } from "./level.js";
import { parsePresenceLevel } from "./events.js";

test("rises fast toward a received level and falls back slower", () => {
  let m = receiveLevel(SILENT, 1, 0);
  m = stepLevel(m, 40, 40);
  const up = m.value;
  expect(up).toBeGreaterThan(0.6);
  m = receiveLevel(m, 0, 40);
  m = stepLevel(m, 40, 80);
  expect(up - m.value).toBeLessThan(up * 0.3); // release is slower than attack
});

test("a level that stops arriving fades to silence and goes inactive", () => {
  let m = receiveLevel(SILENT, 0.8, 0);
  let t = 0;
  for (let i = 0; i < 100; i++) { t += 16; m = stepLevel(m, 16, t); }
  expect(t).toBeGreaterThan(STALE_AFTER_MS);
  expect(m.value).toBe(0);
  expect(levelActive(m, t)).toBe(false);
});

test("silence is inactive; a fresh level is active", () => {
  expect(levelActive(SILENT, 1000)).toBe(false);
  expect(levelActive(receiveLevel(SILENT, 0.3, 1000), 1010)).toBe(true);
});

test("level payloads are validated and clamped", () => {
  expect(parsePresenceLevel({ level: 0.5 })).toBe(0.5);
  expect(parsePresenceLevel({ level: 7 })).toBe(1);
  expect(parsePresenceLevel({ level: -1 })).toBe(0);
  expect(parsePresenceLevel({ level: Number.NaN })).toBeUndefined();
  expect(parsePresenceLevel({ level: "0.5" })).toBeUndefined();
  expect(parsePresenceLevel(null)).toBeUndefined();
});
