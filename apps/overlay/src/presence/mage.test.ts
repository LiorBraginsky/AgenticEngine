import { describe, expect, it } from "bun:test";
import { Motion } from "./vendored/mage/motion.js";
import { buf, W } from "./vendored/mage/pixels.js";
import { FIGURE_NAMES } from "./vendored/mage/types.js";

const run = (m: Motion, ticks: number): void => {
  for (let i = 0; i < ticks; i++) m.tick();
};
const make = (state: ConstructorParameters<typeof Motion>[0] = "idle", place: ConstructorParameters<typeof Motion>[1] = "free"): Motion => new Motion(state, place, () => 0.5);
const picture = (m: Motion): string => {
  m.draw();
  return buf.join();
};
const STATES = ["idle", "listening", "thinking", "working", "speaking"] as const;

describe("states", () => {
  it("each has its own picture, and mute one more", () => {
    const seen = new Set(STATES.map((s) => picture(make(s))));
    const m = make();
    m.setMuted(true);
    m.settle();
    seen.add(picture(m));
    expect(seen.size).toBe(6);
  });
  it("every state is reached from every other within two seconds", () => {
    for (const a of STATES) for (const b of STATES) for (const place of ["free", "left", "right"] as const) {
      const m = make(a, place);
      m.state = b;
      run(m, 24);
      expect(m.mode).toBe(b === "idle" && place !== "free" ? "edge" : b);
    }
  });
  it("covers his ears when idle or listening, and frees his hands to work", () => {
    const m = make();
    m.setMuted(true);
    run(m, 2);
    expect(m.mode).toBe("mute");
    m.state = "working";
    run(m, 20);
    expect(m.mode).toBe("working");
  });
  it("draws something on every tick, whatever happens", () => {
    const m = make();
    for (let i = 0; i < 400; i++) {
      if (i % 7 === 0) m.state = STATES[(i / 7) % 5]!;
      if (i % 11 === 0) m.setPlace((["left", "right", "free"] as const)[(i / 11) % 3]!);
      if (i % 50 === 0) m.setVelocity(i % 100 ? 0.8 : 0, 0);
      m.tick();
      expect(Number.isFinite(m.draw().middle)).toBe(true);
    }
    expect(m.snapshot().every(Number.isFinite)).toBe(true);
  });
});

describe("figures", () => {
  it("come one after another, or from a list", () => {
    const seen = (m: Motion): string[] => [...Array(7)].map(() => {
      run(m, 96);
      return m.figure;
    });
    expect(new Set(seen(make("working")))).toEqual(new Set(FIGURE_NAMES));
    const m = make("working");
    m.setFigures(["moon", "key"]);
    expect(new Set(seen(m))).toEqual(new Set(["moon", "key"]));
  });
});

describe("edges", () => {
  it("dashes for the length of the glide, then looks out from behind the edge", () => {
    const m = make();
    m.setPlace("right");
    expect(m.mode).toBe("rush");
    expect(m.draw().mirrored).toBe(true);
    let ms = 0;
    while (m.mode === "rush") {
      ms += m.interval;
      m.tick();
    }
    expect(ms).toBeCloseTo(420, 0);
    expect(m.mode).toBe("edge");
    expect(m.draw()).toEqual({ mirrored: false, middle: 102 });
  });
  it("never draws beyond the edge while he looks out", () => {
    const m = make("idle", "right");
    for (let i = 0; i < 200; i++) {
      m.tick();
      m.draw();
      expect(buf.every((c, p) => c === 0 || p % W < 132)).toBe(true);
    }
  });
  it("turns the way the window is dragged, and stops with it", () => {
    const m = make();
    m.setVelocity(0.6, 0);
    expect(m.mode).toBe("drag");
    expect(m.draw().mirrored).toBe(true);
    m.setVelocity(0, 0);
    run(m, 6);
    expect(m.mode).toBe("idle");
  });
});

describe("pose", () => {
  it("carries the movement to another window", () => {
    const a = make("working");
    run(a, 50);
    const sent = JSON.parse(JSON.stringify(a.snapshot())) as number[];
    const b = make("working");
    expect(b.restore(sent)).toBe(true);
    run(a, 5);
    run(b, 5);
    expect(picture(b)).toBe(picture(a));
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
    expect(m.restore(own.map((v, i) => (i === 1 ? 99 : v)))).toBe(false);
  });
});
