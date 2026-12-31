import { describe, expect, it } from "bun:test";
import { Motion } from "./motion.js";
import { ACTIVITIES, MOODS } from "./types.js";

const DT = 1 / 60;
const run = (m: Motion, seconds: number): void => {
  for (let t = 0; t < seconds; t += DT) m.step(DT);
};

describe("Motion", () => {
  it("stays finite and inside the canvas for every activity x mood at full voice", () => {
    for (const state of ACTIVITIES) for (const mood of MOODS) {
      const m = new Motion(state);
      m.setMood(mood, 1);
      m.setLevel(1);
      for (let i = 0; i < 240; i++) {
        const f = m.step(DT);
        const numbers = Object.values(f).flat().filter((v) => typeof v === "number");
        expect(numbers.length).toBeGreaterThan(0);
        expect(numbers.every((v) => Number.isFinite(v))).toBe(true);
        expect(f.scale * (1 + f.stretch) + Math.abs(f.y)).toBeLessThan(1.5);
      }
    }
  });

  it("is calmer under reduced motion in every activity", () => {
    for (const state of ACTIVITIES) {
      const [usual, calm] = [new Motion(state, 0.5), new Motion(state, 0.5)];
      calm.reduced = true;
      run(usual, 3);
      run(calm, 3);
      expect(calm.calm).toBe(true);
      expect([state, calm.frame.wobble < usual.frame.wobble]).toEqual([state, true]);
    }
  });

  it("never jumps when interrupted mid-transition", () => {
    const m = new Motion("idle");
    m.setMood("calm", 1);
    let prev = [...m.step(DT).a, m.frame.scale];
    for (let i = 0; i < 400; i++) {
      if (i % 7 === 0) m.setState(ACTIVITIES[(i / 7) % ACTIVITIES.length]!);
      if (i % 11 === 0) m.setMood(MOODS[(i / 11) % MOODS.length]!, 1);
      const f = m.step(DT);
      const now = [...f.a, f.scale];
      now.forEach((v, k) => expect(Math.abs(v - prev[k]!)).toBeLessThan(0.2));
      prev = now;
    }
  });

  it("goes on from another orb's snapshot frame for frame, even in the middle of a change", () => {
    const from = new Motion("idle", 0.2);
    run(from, 3);
    from.setLevel(0.6);
    from.setState("speaking");
    run(from, 0.1);
    const to = new Motion("idle", 0.9);
    to.setState("speaking");
    expect(to.restore(JSON.parse(JSON.stringify(from.snapshot())) as number[])).toBe(true);
    for (let i = 0; i < 30; i++) {
      const [a, b] = [structuredClone(from.step(DT)), structuredClone(to.step(DT))];
      expect(b).toEqual(a);
    }
    expect(to.restore([1, 2, 3])).toBe(false);
  });

  it("settles an activity in about 300 ms and a mood more slowly", () => {
    const m = new Motion("idle");
    m.setState("speaking");
    m.setMood("focused", 1);
    run(m, 0.3);
    expect(m.frame.energy).toBeGreaterThan(0.28 + 0.47 * 0.88);
    expect(m.frame.focus).toBeLessThan(0.75);
    run(m, 0.5);
    expect(m.frame.focus).toBeGreaterThan(0.93);
  });

  it("changes gently when asked: a soft start, no pop, there in about a second and a half", () => {
    const quick = new Motion("idle");
    const gentle = new Motion("idle");
    gentle.gentle = true;
    for (const m of [quick, gentle]) m.setState("working");
    run(quick, 0.1);
    for (let i = 0; i < 6; i++) {
      const { scale } = gentle.frame;
      gentle.step(DT);
      expect(Math.abs(gentle.frame.scale - scale)).toBeLessThan(0.003);
    }
    expect(quick.frame.shape).toBeGreaterThan(0.4);
    expect(gentle.frame.shape).toBeLessThan(0.02);
    let largest = 0;
    for (let i = 0; i < 90; i++) {
      const { shape, scale } = gentle.frame;
      gentle.step(DT);
      expect(Math.abs(gentle.frame.scale - scale)).toBeLessThan(0.003);
      largest = Math.max(largest, Math.abs(gentle.frame.shape - shape));
    }
    expect(largest).toBeLessThan(0.05);
    expect(gentle.frame.shape).toBeGreaterThan(0.9);
  });

  it("treats zero intensity as neutral and survives bad levels", () => {
    const a = new Motion("idle");
    const b = new Motion("idle");
    b.setMood("grumpy", 0);
    b.setLevel(Number.NaN);
    run(a, 1);
    run(b, 1);
    expect(b.frame.sharp).toBe(0);
    expect(b.frame.a).toEqual(a.frame.a);
  });

  it("is calm only when idle and quiet", () => {
    const m = new Motion("idle");
    run(m, 1);
    expect(m.calm).toBe(true);
    m.setLevel(0.5);
    expect(m.calm).toBe(false);
  });
});
