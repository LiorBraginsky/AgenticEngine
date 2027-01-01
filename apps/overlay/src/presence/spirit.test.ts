import { describe, expect, it } from "bun:test";
import { ACTS, chooseIdle, JOINTS } from "./vendored/spirit/acts.js";
import { FIGURES } from "./vendored/spirit/figures.js";
import { Motion, ownVoice } from "./vendored/spirit/motion.js";
import { FIGURE_NAMES } from "./vendored/spirit/types.js";

const run = (m: Motion, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i++) m.step(1 / 60, 1);
};
const make = (state: ConstructorParameters<typeof Motion>[0] = "idle", onFigure = (): void => {}): Motion => new Motion(state, "free", onFigure);

describe("figures", () => {
  it.each(FIGURE_NAMES)("%s stays between the hands", (name) => {
    for (let i = 0; i < 420; i++) {
      for (const t of [0, 1.3, 7]) expect(Math.hypot(...FIGURES[name].at(i / 420, i, 420, t))).toBeLessThan(1.25);
    }
  });
  it("change by themselves while working, and only then", () => {
    let opened = 0;
    const m = make("working", () => opened++);
    run(m, 10);
    expect(opened).toBe(3);
    m.setState("idle");
    run(m, 10);
    expect(opened).toBe(3);
  });
  it("can be limited to a list", () => {
    const m = make("working");
    m.setFigures(["cube", "knot"]);
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      run(m, 4.8);
      seen.add(m.figure);
    }
    expect([...seen].sort()).toEqual(["cube", "knot"]);
  });
});

describe("motion", () => {
  it("only names joints the body has", () => {
    for (const act of Object.values(ACTS)) for (const j of Object.keys(act({ t: 1, since: 1, voice: 1, press: 0.5 }))) expect<readonly string[]>(JOINTS).toContain(j);
  });
  it("speaks without a voice level", () => {
    const m = make("speaking");
    let loudest = 0;
    for (let i = 0; i < 600; i++) {
      m.step(1 / 60, 1);
      loudest = Math.max(loudest, m.voice);
    }
    expect(loudest).toBeGreaterThan(0.3);
    for (let t = 0; t < 60; t += 0.05) expect(ownVoice(t)).toBeGreaterThanOrEqual(0);
  });
  it("follows a real voice and its pauses", () => {
    const m = make("speaking");
    m.setLevel(0.5);
    run(m, 1);
    expect(m.voice).toBeCloseTo(0.5, 1);
    m.setLevel(0);
    run(m, 1.5);
    expect(m.voice).toBeLessThan(0.01);
  });
  it("flies for the length of the glide, then leans at the edge", () => {
    const m = make();
    m.setPlace("right");
    run(m, 0.3);
    expect(m.flying).toBeGreaterThan(0.8);
    expect(m.vx).toBeGreaterThan(0);
    run(m, 3);
    expect(m.flying).toBeLessThan(0.01);
    expect(m.calm).toBe(true);
  });
  it("covers his ears when idle or listening, and frees his hands to work", () => {
    const m = make();
    m.setMuted(true);
    run(m, 2);
    expect(m.covering).toBeGreaterThan(0.99);
    m.setState("working");
    run(m, 2);
    expect(m.covering).toBeLessThan(0.01);
  });
  it("stays finite when the state changes all the time", () => {
    const m = make();
    const states = ["listening", "working", "idle", "speaking", "thinking"] as const;
    for (let i = 0; i < 300; i++) {
      m.setState(states[i % 5]!);
      m.setPlace((["left", "right", "free"] as const)[i % 3]!);
      m.step(1 / 30, 1);
    }
    expect(m.snapshot().every(Number.isFinite)).toBe(true);
  });
  it("chooses an idle act for every roll", () => {
    for (const edge of [true, false]) for (const r of [0, 0.5, 0.999999]) expect(chooseIdle(edge, () => r).seconds).toBeGreaterThan(2);
  });
});

describe("pose", () => {
  it("carries the movement to another window", () => {
    const a = make("working");
    run(a, 3.3);
    a.setPlace("left");
    run(a, 0.2);
    const sent = JSON.parse(JSON.stringify(a.snapshot())) as number[];
    expect(sent.length).toBeLessThanOrEqual(128);
    expect(sent.every(Number.isFinite)).toBe(true);
    const b = make("working");
    expect(b.restore(sent)).toBe(true);
    expect(b.pose).toEqual(a.pose);
    expect(b.figure).toBe(a.figure);
    a.step(1 / 60, 1);
    b.step(1 / 60, 1);
    expect(b.pose).toEqual(a.pose);
  });
  it("keeps the state the host has set", () => {
    const b = make("listening");
    expect(b.restore(make("working").snapshot())).toBe(true);
    expect(b.state).toBe("listening");
  });
  it("ignores a pose it does not know", () => {
    const m = make();
    const own = m.snapshot();
    expect(m.restore([])).toBe(false);
    expect(m.restore(own.map(() => 1))).toBe(false);
    expect(m.restore(own.map((v, i) => (i === 7 ? NaN : v)))).toBe(false);
  });
});
