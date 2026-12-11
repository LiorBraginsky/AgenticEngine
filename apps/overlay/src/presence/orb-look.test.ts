import { expect, test } from "bun:test";
import { approachLook, ORB_LOOKS, type OrbLook } from "./orb-look.js";
import type { PresenceState } from "./state.js";

const STATES: readonly PresenceState[] = ["idle", "listening", "thinking", "working", "speaking", "attention"];

test("every presence state has a look with colours in 0..1", () => {
  for (const s of STATES) {
    const look = ORB_LOOKS[s];
    for (const ch of [...look.a, ...look.b, ...look.c]) {
      expect(ch).toBeGreaterThanOrEqual(0);
      expect(ch).toBeLessThanOrEqual(1);
    }
  }
});

test("each state has its own main colour, so the state reads before anything is said", () => {
  const keys = STATES.map((s) => ORB_LOOKS[s].a.map((v) => v.toFixed(2)).join(","));
  expect(new Set(keys).size).toBe(STATES.length);
});

test("thinking and working swirl faster than idle; only working shows the orbiting spark", () => {
  expect(ORB_LOOKS.thinking.spin).toBeGreaterThan(ORB_LOOKS.idle.spin);
  expect(ORB_LOOKS.working.spin).toBeGreaterThan(1);
  for (const s of STATES.filter((x) => x !== "working")) expect(ORB_LOOKS[s].spin).toBeLessThanOrEqual(1);
});

test("approachLook flows toward the target and never overshoots", () => {
  const from: OrbLook = ORB_LOOKS.idle;
  const to: OrbLook = ORB_LOOKS.thinking;
  expect(approachLook(from, to, 0)).toBe(from);
  const step = approachLook(from, to, 1 / 60);
  expect(step.a[0]).toBeGreaterThan(from.a[0]);
  expect(step.a[0]).toBeLessThan(to.a[0]);
  const done = approachLook(from, to, 10);
  expect(done.a[0]).toBeCloseTo(to.a[0], 5);
  expect(done.spin).toBeCloseTo(to.spin, 5);
});

test("approachLook ignores a negative frame time (clock going backwards)", () => {
  expect(approachLook(ORB_LOOKS.idle, ORB_LOOKS.speaking, -1)).toBe(ORB_LOOKS.idle);
});
