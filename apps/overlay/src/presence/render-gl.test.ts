import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mountPresence, type PresenceHandle } from "./render.js";
import type { MountAvatar } from "./avatar/index.js";

const mountAvatar: MountAvatar = (canvas, opts = {}) => {
  if (canvas.getContext("webgl") === null) return null;
  let drawn = false;
  let pending = 0;
  const ask = (): void => {
    if (pending !== 0) return;
    pending = window.requestAnimationFrame(() => {
      pending = 0;
      if (canvas.clientWidth === 0 || drawn) return;
      drawn = true;
      opts.onFirstDraw?.();
    });
  };
  const destroy = (): void => window.cancelAnimationFrame(pending);
  canvas.addEventListener("webglcontextlost", () => { destroy(); opts.onStop?.(); });
  if (opts.reducedMotion !== undefined) canvas.dataset["reduced"] = String(opts.reducedMotion);
  ask();
  return {
    setState: ask, setLevel: () => {}, setMood: () => {}, setTheme: () => {},
    setReducedMotion: (on) => { canvas.dataset["reduced"] = String(on); },
    wake: ask, pose: () => ({ at: 0, values: [] }), paint: ask, destroy,
  };
};

class FakeGl {
  VERTEX_SHADER = 1; FRAGMENT_SHADER = 2; COMPILE_STATUS = 3; LINK_STATUS = 4;
  ARRAY_BUFFER = 5; STATIC_DRAW = 6; FLOAT = 7; COLOR_BUFFER_BIT = 8; TRIANGLES = 9;
  getShaderParameter(): boolean { return true; }
  getProgramParameter(): boolean { return true; }
  getExtension(): { loseContext(): void } { return { loseContext: () => {} }; }
}
const fake = new Proxy(new FakeGl(), {
  get: (t, p, r) => (p in t ? Reflect.get(t, p, r) : () => ({})),
});
const g = globalThis as unknown as { WebGLRenderingContext?: unknown };
const hadGl = "WebGLRenderingContext" in g;
const originalGl = g.WebGLRenderingContext;
const proto = (window as unknown as { HTMLCanvasElement: { prototype: { getContext: unknown } } }).HTMLCanvasElement.prototype;
const originalGetContext = proto.getContext;
const originalRaf = window.requestAnimationFrame;
const originalCancelRaf = window.cancelAnimationFrame;
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
const frame = () => {
  const due = [...frames.values()];
  frames = new Map();
  for (const cb of due) cb(0);
};

beforeEach(() => {
  g.WebGLRenderingContext = FakeGl;
  proto.getContext = () => fake;
  window.requestAnimationFrame = (cb) => { frames.set(nextFrame, cb); return nextFrame++; };
  window.cancelAnimationFrame = (id) => { frames.delete(id); };
  Object.defineProperty(window.HTMLCanvasElement.prototype, "clientWidth", { configurable: true, get: () => 28 });
  Object.defineProperty(window.HTMLCanvasElement.prototype, "clientHeight", { configurable: true, get: () => 28 });
});
afterEach(() => {
  if (hadGl) g.WebGLRenderingContext = originalGl;
  else delete g.WebGLRenderingContext;
  proto.getContext = originalGetContext;
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCancelRaf;
  delete (window.HTMLCanvasElement.prototype as { clientWidth?: number }).clientWidth;
  delete (window.HTMLCanvasElement.prototype as { clientHeight?: number }).clientHeight;
  frames = new Map();
  for (const h of live.splice(0)) h.destroy();
  document.body.replaceChildren();
});

const ORB = { mode: "orb", character: "ember" } as const;
const live: PresenceHandle[] = [];
const mount = () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const h = mountPresence(host, ORB, "lg", "idle", { mountAvatar });
  live.push(h);
  const gpu = () => host.querySelector(".presence-orb canvas.presence-orb-gl");
  return { host, h, gpu };
};

test("with WebGL the orb is drawn on the GPU over the still orb", () => {
  const t = mount();
  expect(t.gpu()).not.toBeNull();
  expect(t.host.querySelector(".presence-orb-still")).not.toBeNull();
  t.h.destroy();
});

test("the same look again keeps the GPU orb (no flash, no new context)", () => {
  const t = mount();
  const canvas = t.gpu();
  t.h.setPref(ORB);
  expect(t.gpu()).toBe(canvas);
  t.h.setPref({ mode: "voice-only", character: "bit" });
  expect(t.gpu()).toBeNull();
  t.h.destroy();
});

test("after the GPU drops the context the still orb shows, then the GPU orb returns on a later update", () => {
  let now = 10_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    expect(t.gpu()).toBeNull();
    t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    expect(t.gpu()).toBeNull();
    now += 1_100;
    t.h.update({ state: "thinking", label: "", elapsedMs: 0 });
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("failed GPU retries back off (1 s, 2 s, 4 s ...); a success starts over", () => {
  let now = 50_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    const lose = () => t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    const poke = () => t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    let attempts = 0;
    lose();
    proto.getContext = () => { attempts++; return null; };
    now += 1_100; poke();
    now += 1_100; poke();
    now += 1_000; poke();
    now += 3_000; poke();
    expect(attempts).toBe(2);
    proto.getContext = () => fake;
    now += 1_100; poke();
    expect(t.gpu()).not.toBeNull();
    frame();
    now += 10_000;
    lose();
    now += 1_100; poke();
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("a settings echo of the same orb keeps the back-off (no fresh context per echo)", () => {
  let now = 90_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    t.h.setPref(ORB);
    expect(t.gpu()).toBeNull();
    now += 1_100;
    t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("destroy on a presence that stays on screen shows the still orb, not a dead canvas", () => {
  const t = mount();
  t.h.destroy();
  expect(t.host.querySelector("canvas")).toBeNull();
  expect(t.host.querySelector(".presence-orb.has-gl")).toBeNull();
  expect(t.host.querySelector(".presence-orb")).not.toBeNull();
});

test("after a loss, retries that cannot get the GPU are bounded (no remount every voice frame)", () => {
  let now = 200_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    let attempts = 0;
    proto.getContext = () => { attempts++; return null; };
    for (let i = 0; i < 600; i++) {
      now += 16;
      t.h.setLevel(0.5);
    }
    expect(attempts).toBeGreaterThan(0);
    expect(attempts).toBeLessThanOrEqual(3);
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("a lost GPU orb inside a hidden strip waits until the strip is shown to retry", () => {
  let now = 300_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.host.hidden = true;
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    now += 1_100;
    t.h.update({ state: "thinking", label: "", elapsedMs: 0 });
    expect(t.gpu()).toBeNull();
    t.host.hidden = false;
    t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("a retry keeps the still orb element, so its animation doesn't restart", () => {
  let now = 400_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    const orb = t.host.querySelector(".presence-orb");
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    now += 1_100;
    t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    expect(t.gpu()).not.toBeNull();
    expect(t.host.querySelector(".presence-orb")).toBe(orb);
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("a WebView that can't build the GPU orb at all gives up after GL_MAX_FAILS tries", () => {
  let now = 200_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  let attempts = 0;
  proto.getContext = () => { attempts++; return null; };
  try {
    const t = mount();
    for (let i = 0; i < 20; i++) {
      now += 61_000;
      t.h.update({ state: "listening", label: "", elapsedMs: 0 });
      t.h.setLevel(0.5);
    }
    expect(attempts).toBe(8);
    t.h.wake();
    t.h.wake();
    expect(attempts).toBe(9);
    expect(t.gpu()).toBeNull();
    expect(t.host.querySelector(".presence-orb")).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("after the GPU orb has worked, failed rebuilds stop after a bounded number in a row", () => {
  let now = 300_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    frame();
    now += 10_000;
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    let attempts = 0;
    proto.getContext = () => { attempts++; return null; };
    for (let i = 0; i < 30; i++) {
      now += 61_000;
      t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    }
    expect(attempts).toBe(8);
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("wake retries a due GPU orb at once (the pill was just shown)", () => {
  let now = 400_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    now += 1_100;
    t.h.wake();
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("an orb lost before its first frame backs off and counts toward the limit: no create-and-lose loop", () => {
  let now = 500_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    let builds = 0;
    proto.getContext = () => { builds++; return fake; };
    for (let i = 0; i < 40; i++) {
      t.gpu()?.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
      now += 1_100;
      t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    }
    expect(builds).toBeLessThanOrEqual(5);
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("Reduce motion turned on off screen calms the same orb, with no rebuild", () => {
  const t = mount();
  const canvas = t.gpu();
  const mm = spyOn(window, "matchMedia").mockImplementation(
    (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList,
  );
  try {
    t.h.update({ state: "thinking", label: "", elapsedMs: 0 });
    expect(t.gpu()).toBe(canvas);
    expect((canvas as HTMLElement).dataset["reduced"]).toBe("true");
    t.h.destroy();
  } finally {
    mm.mockRestore();
  }
});

test("after giving up on the GPU, picking another look and Orb again tries once more", () => {
  let now = 600_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  let attempts = 0;
  proto.getContext = () => { attempts++; return null; };
  try {
    const t = mount();
    for (let i = 0; i < 20; i++) {
      now += 61_000;
      t.h.update({ state: "idle", label: "", elapsedMs: 0 });
    }
    expect(attempts).toBe(8);
    proto.getContext = () => fake;
    t.h.setPref({ mode: "voice-only", character: "bit" });
    t.h.setPref(ORB);
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("a presence hidden by CSS (palette behind the voice pill) does not retry the GPU orb", () => {
  let now = 700_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    t.host.style.display = "none";
    now += 5_000;
    t.h.setLevel(0.5);
    t.h.update({ state: "speaking", label: "", elapsedMs: 0 });
    expect(t.gpu()).toBeNull();
    t.host.style.display = "";
    t.h.wake();
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("an update to a presence whose strip was hidden asks for a frame at once (no stale colours)", () => {
  const t = mount();
  frame();
  const canvas = t.gpu()!;
  Object.defineProperty(canvas, "clientWidth", { configurable: true, get: () => 0 });
  t.h.wake();
  frame();
  expect(frames.size).toBe(0);
  Object.defineProperty(canvas, "clientWidth", { configurable: true, get: () => 28 });
  t.h.update({ state: "thinking", label: "", elapsedMs: 0 });
  expect(frames.size).toBe(1);
  t.h.destroy();
});

test("a retry asked for too soon comes back by itself when due (an idle palette still recovers)", async () => {
  let now = 800_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    t.h.wake();
    expect(t.gpu()).toBeNull();
    now += 1_100;
    const deadline = performance.now() + 3_000;
    while (t.gpu() === null && performance.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(t.gpu()).not.toBeNull();
  } finally {
    clock.mockRestore();
  }
});

test("an orb that keeps losing its context right after its first frame gives up, not every second", () => {
  let now = 900_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    let builds = 0;
    proto.getContext = () => { builds++; return fake; };
    for (let i = 0; i < 60; i++) {
      frame();
      t.gpu()?.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
      now += 1_100;
      t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    }
    expect(builds).toBeLessThanOrEqual(6);
  } finally {
    clock.mockRestore();
  }
});
