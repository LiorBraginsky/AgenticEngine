import { describe, expect, it } from "bun:test";
import { BODIES, pathOf } from "./vendored/chibi/data.js";
import { Motion } from "./vendored/chibi/motion.js";

const STEP = 1 / 60;
const run = (m: Motion, seconds: number): void => {
  for (let i = 0; i < seconds / STEP; i++) m.step(STEP);
};
const make = (state: ConstructorParameters<typeof Motion>[0] = "idle", place: ConstructorParameters<typeof Motion>[1] = "free", muted = false): Motion => {
  const m = new Motion(state, place);
  m.setMuted(muted);
  m.settle();
  return m;
};
const BODY = { idle: "pockets", listening: "listen", thinking: "think", working: "work", speaking: "speak" } as const;
const STATES = Object.keys(BODY) as (keyof typeof BODY)[];

describe("import", () => {
  it("draws nothing yet", async () => {
    expect("Path2D" in globalThis).toBe(false);
    expect((await import("./vendored/chibi/index.js")).mountAvatar).toBeTypeOf("function");
  });
});

describe("states", () => {
  it("every state is reached from every other, at every place, muted or not", () => {
    for (const a of STATES) for (const b of STATES) for (const place of ["free", "left", "right"] as const) for (const muted of [false, true]) {
      const m = make(a, place, muted);
      m.setState(b);
      run(m, 5);
      const covers = muted && (b === "idle" || b === "listening");
      expect(m.body, `${a} ${b} ${place} ${muted}`).toBe(covers ? "mute" : b === "idle" && place !== "free" ? "edge" : BODY[b]);
      expect(m.busy).toBe(false);
    }
  });
  it("stays finite whatever happens", () => {
    const m = make();
    for (let i = 0; i < 4000; i++) {
      if (i % 37 === 0) m.setState(STATES[(i / 37) % 5]!);
      if (i % 53 === 0) m.setPlace((["left", "right", "free"] as const)[(i / 53) % 3]!);
      if (i % 91 === 0) m.setMuted(i % 2 === 0);
      if (i % 113 === 0) m.sleep((i % 3) - 1);
      if (i % 50 === 0) m.setVelocity(i % 100 ? 0.8 : 0);
      m.step(STEP);
      expect(m.p.mute >= 0 && m.p.mute <= 1).toBe(true);
    }
    expect(m.snapshot().every(Number.isFinite)).toBe(true);
  });
  it("goes between drawn poses through each of them once", () => {
    const standing = BODIES.filter((b) => !["work", "edge", "doze"].includes(b) && !/\d|down/.test(b));
    for (const a of standing) for (const b of standing) {
      if (a === b) continue;
      const path = pathOf(a, b);
      expect(path[0]).toBe(a);
      expect(path.at(-1)).toBe(b);
      expect(new Set(path).size).toBe(path.length);
    }
  });
});

describe("mute", () => {
  it("covers the ears in small steps, both ways, and lets go before anything else", () => {
    const m = make();
    for (const on of [true, false]) {
      m.setMuted(on);
      let seen = 0, last = m.p.mute;
      for (let i = 0; i < 120; i++) {
        m.step(STEP);
        expect(Math.abs(m.p.mute - last)).toBeLessThan(0.05);
        if (m.p.mute > 0 && m.p.mute < 1) seen++;
        last = m.p.mute;
      }
      expect(seen).toBeGreaterThan(30);
      expect(m.p.mute).toBe(on ? 1 : 0);
    }
  });
});

describe("places", () => {
  it("shows the whole figure on the visible side of an edge, unless it leans there", () => {
    const m = make("idle", "right");
    expect(m.n.offset).toBe(0);
    m.setState("speaking");
    run(m, 4);
    expect(m.n.offset).toBeCloseTo(-700, 0);
    m.setPlace("left");
    run(m, 4);
    expect(m.n.offset).toBeCloseTo(700, 0);
  });
  it("sleeps with the back to the edge it was told, and wakes for a state", () => {
    const m = make("idle", "left");
    for (const [side, left] of [[1, 0], [-1, 1]] as const) {
      m.sleep(side);
      run(m, 5);
      expect([m.body, m.n.left, Math.round(Math.abs(m.n.offset))]).toEqual(["doze", left, 0]);
    }
    m.setState("listening");
    run(m, 4);
    expect(m.body).toBe("listen");
  });
  it("naps by itself after a while, only in its own place", () => {
    const free = make(), edge = make("idle", "left");
    run(free, 31);
    run(edge, 31);
    expect([free.body, edge.body]).toEqual(["doze", "edge"]);
  });
});

describe("voice", () => {
  it("talks by itself, and follows a level while there is one", () => {
    const m = make("speaking"), loudest = (seconds: number, level?: number): number => {
      let most = 0;
      for (let i = 0; i < seconds / STEP; i++) {
        if (level !== undefined) m.setLevel(level);
        m.step(STEP);
        most = Math.max(most, m.talk.value);
      }
      return most;
    };
    expect(loudest(4)).toBeGreaterThan(0.4);
    loudest(0.5, 0.1);
    expect(loudest(1, 0.1)).toBeLessThan(0.15);
    loudest(3.2, 0);
    expect(loudest(4, 0)).toBeGreaterThan(0.4);
  });
});

describe("pose", () => {
  it("carries the movement to another window", () => {
    const a = make("working");
    run(a, 1.3);
    const b = make("working");
    expect(b.restore(JSON.parse(JSON.stringify(a.snapshot())) as number[])).toBe(true);
    run(a, 0.5);
    run(b, 0.5);
    expect(b.snapshot()).toEqual(a.snapshot());
  });
  it("keeps the state the host has set", () => {
    const b = make("listening");
    expect(b.restore(make("working").snapshot())).toBe(true);
    run(b, 4);
    expect(b.body).toBe("listen");
  });
  it("ignores a pose it does not know", () => {
    const m = make(), own = m.snapshot();
    expect(m.restore([])).toBe(false);
    expect(m.restore(own.map(() => 1))).toBe(false);
    expect(m.restore(own.map((v, i) => (i === 7 ? NaN : v)))).toBe(false);
    expect(m.restore(own.map((v, i) => (i === 2 ? 99 : v)))).toBe(false);
  });
});
