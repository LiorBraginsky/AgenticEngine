import { describe, test, expect } from "bun:test";
import { createLevelDriver, createLevelRoute, levelActive, receiveLevel, SILENT, STALE_AFTER_MS, stepLevel } from "./level.js";
import { parsePresenceLevel } from "./events.js";

test("rises fast toward a received level and falls back slower", () => {
  let m = receiveLevel(SILENT, 1, 0);
  m = stepLevel(m, 40, 40);
  const up = m.value;
  expect(up).toBeGreaterThan(0.6);
  m = receiveLevel(m, 0, 40);
  m = stepLevel(m, 40, 80);
  expect(up - m.value).toBeLessThan(up * 0.3);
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

describe("createLevelDriver", () => {
  test("runs frames only while there is a level, then stops at silence", () => {
    let now = 0;
    const queue: ((t: number) => void)[] = [];
    const shown: number[] = [];
    const push = createLevelDriver((v) => shown.push(v), { now: () => now, request: (cb) => queue.push(cb) });
    push(0.8);
    push(0.9);
    expect(queue.length).toBe(1);
    let frames = 0;
    while (queue.length > 0 && frames < 500) {
      now += 16;
      queue.shift()!(now);
      frames += 1;
    }
    expect(frames).toBeLessThan(500);
    expect(Math.max(...shown)).toBeGreaterThan(0.5);
    expect(shown[shown.length - 1]).toBe(0);
    push(0.5);
    expect(queue.length).toBe(1);
  });
});

test("the orb window hears a level only while it shows, each value once, and always the return to silence", () => {
  let visible = false;
  const orb: number[] = [];
  const voice: number[] = [];
  const route = createLevelRoute({ orbVisible: () => visible, toOrb: (l) => orb.push(l), toVoice: (l) => voice.push(l) });
  route(0.4);
  route(0);
  expect(orb).toEqual([]);
  visible = true;
  route(0);
  route(0.6);
  visible = false;
  route(0.3);
  route(0);
  route(0);
  expect(orb).toEqual([0.6, 0]);
  expect(voice).toEqual([0.4, 0, 0, 0.6, 0.3, 0, 0]);
});
