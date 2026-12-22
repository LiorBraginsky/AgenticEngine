/**
 * gl-orb lifecycle with a fake WebGL context (happy-dom has none): the frame loop, the colour
 * flow per state, and freeing the context when the view drops the canvas.
 */
import { afterEach, expect, test } from "bun:test";
import { CALM_FRAME_MS, DETACHED_GIVE_UP_MS, HIDDEN_POLL_MS, mountGlOrb, type GlOrbHandle } from "./gl-orb.js";
import { ORB_LOOKS } from "./orb-look.js";

class FakeGl {
  calls: { name: string; args: unknown[] }[] = [];
  lost = false;
  VERTEX_SHADER = 1;
  FRAGMENT_SHADER = 2;
  COMPILE_STATUS = 3;
  LINK_STATUS = 4;
  ARRAY_BUFFER = 5;
  STATIC_DRAW = 6;
  FLOAT = 7;
  COLOR_BUFFER_BIT = 8;
  TRIANGLES = 9;
  compileOk = true;
  getShaderParameter(): boolean { return this.compileOk; }
  getProgramParameter(): boolean { return true; }
  isContextLost(): boolean { return this.lost; }
  getUniformLocation(_prog: unknown, name: string): { name: string } { return { name }; }
  getExtension(name: string): { loseContext(): void } | null {
    return name === "WEBGL_lose_context" ? { loseContext: () => { this.lost = true; } } : null;
  }
}
// Every other GL call is recorded and returns an opaque object.
const gl = new Proxy(new FakeGl(), {
  get(target, prop, recv) {
    if (prop in target) return Reflect.get(target, prop, recv);
    return (...args: unknown[]) => { target.calls.push({ name: String(prop), args }); return {}; };
  },
});
const g = globalThis as unknown as { WebGLRenderingContext?: unknown };
const hadGl = "WebGLRenderingContext" in g;
const originalGl = g.WebGLRenderingContext;
const live: GlOrbHandle[] = [];

function setup(opts: { initial?: "thinking"; compileOk?: boolean } = {}) {
  g.WebGLRenderingContext = FakeGl;
  (gl as unknown as FakeGl).calls = [];
  (gl as unknown as FakeGl).lost = false;
  (gl as unknown as FakeGl).compileOk = opts.compileOk ?? true;
  const canvas = document.createElement("canvas");
  (canvas as unknown as { getContext: () => unknown }).getContext = () => gl;
  // happy-dom has no layout: give the canvas a size, as the real pill/palette slot does.
  Object.defineProperty(canvas, "clientWidth", { configurable: true, get: () => 51 });
  Object.defineProperty(canvas, "clientHeight", { configurable: true, get: () => 51 });
  document.body.appendChild(canvas);
  // A fake clock: timers fire as time advances; animation frames only when frame() runs, as in
  // WebKit, where a window that is not on screen gets no animation frames.
  let t = 1000;
  let nextId = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();
  const frames = new Map<number, (t: number) => void>();
  let stopped = 0;
  let firstDraws = 0;
  let rafCalls = 0;
  const orb = mountGlOrb(canvas, {
    onFirstDraw: () => firstDraws++,
    ...(opts.initial !== undefined ? { initial: opts.initial } : {}),
    now: () => t,
    raf: (cb) => { rafCalls++; frames.set(nextId, cb); return nextId++; },
    cancelRaf: (id) => { frames.delete(id); },
    sleep: (cb, ms) => {
      timers.set(nextId, { at: t + ms, cb });
      return nextId++ as unknown as ReturnType<typeof setTimeout>;
    },
    cancelSleep: (id) => { timers.delete(id as unknown as number); },
    onStop: () => stopped++,
  });
  if (orb !== null) live.push(orb); // destroyed in afterEach (listeners on the shared document)
  /** Time passes with the window off screen: timers fire, no animation frames. */
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      let next: [number, { at: number; cb: () => void }] | undefined;
      for (const e of timers) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at)) next = e;
      if (next === undefined) break;
      timers.delete(next[0]);
      t = next[1].at;
      next[1].cb();
    }
    t = end;
  };
  /** The display refreshes: every pending animation frame runs. */
  const frame = () => {
    const due = [...frames.values()];
    frames.clear();
    for (const cb of due) cb(t);
  };
  /** On screen: time passes, then a display refresh. */
  const tick = (ms: number) => { advance(ms); frame(); };
  const draws = () => (gl as unknown as FakeGl).calls.filter((c) => c.name === "drawArrays").length;
  const colourA = () => {
    const c = (gl as unknown as FakeGl).calls.filter((x) => x.name === "uniform3f");
    return c[c.length - 3]!.args.slice(1) as number[];
  };
  return { firstDraws: () => firstDraws, rafCalls: () => rafCalls, canvas, orb, tick, advance, draws, colourA, stopped: () => stopped, gl: gl as unknown as FakeGl };
}

afterEach(() => {
  for (const o of live.splice(0)) o.destroy();
  if (hadGl) g.WebGLRenderingContext = originalGl;
  else delete g.WebGLRenderingContext;
  document.body.replaceChildren();
});

test("no WebGL in the WebView: mountGlOrb returns null so the CSS orb stays", () => {
  delete g.WebGLRenderingContext;
  expect(mountGlOrb(document.createElement("canvas"))).toBeNull();
});

test("a getContext that throws reads as no WebGL: mountGlOrb returns null", () => {
  g.WebGLRenderingContext = FakeGl;
  const canvas = document.createElement("canvas");
  let asked = 0;
  (canvas as unknown as { getContext: () => unknown }).getContext = () => { asked++; throw new Error("WebGL is locked down"); };
  expect(mountGlOrb(canvas)).toBeNull();
  expect(asked).toBe(1);
});

test("with a voice level it draws every animation frame", () => {
  const t = setup();
  t.orb!.setLevel(0.6);
  t.tick(16);
  t.tick(16);
  t.tick(16);
  expect(t.draws()).toBe(3);
});

test("without a voice level it draws at most every CALM_FRAME_MS (about 30 fps)", () => {
  const t = setup();
  for (let i = 0; i < 6; i++) t.tick(16); // ~100 ms at 60 Hz
  expect(t.draws()).toBe(3);
  t.tick(CALM_FRAME_MS);
  expect(t.draws()).toBe(4);
});

test("a state change flows the colours toward that state's look, not a jump", () => {
  const t = setup();
  t.tick(CALM_FRAME_MS);
  const idle = t.colourA();
  t.orb!.setState("thinking");
  t.tick(CALM_FRAME_MS);
  const mid = t.colourA();
  expect(mid[0]!).toBeGreaterThan(idle[0]!);
  expect(mid[0]!).toBeLessThan(ORB_LOOKS.thinking.a[0] - 0.05);
  for (let i = 0; i < 200; i++) t.tick(16);
  expect(t.colourA()[0]!).toBeCloseTo(ORB_LOOKS.thinking.a[0], 3);
});

test("a canvas dropped by its view frees the GL context after the give-up delay", () => {
  const t = setup();
  t.tick(16);
  t.canvas.remove();
  t.tick(16);
  t.tick(DETACHED_GIVE_UP_MS / 2);
  expect(t.gl.lost).toBe(false);
  t.tick(DETACHED_GIVE_UP_MS);
  expect(t.gl.lost).toBe(true);
  expect(t.stopped()).toBe(1);
  const before = t.draws();
  t.tick(16);
  expect(t.draws()).toBe(before);
});

test("a canvas moved back in time keeps drawing (a re-render that re-attaches it)", () => {
  const t = setup();
  t.canvas.remove();
  t.tick(500);
  document.body.appendChild(t.canvas);
  t.tick(DETACHED_GIVE_UP_MS);
  expect(t.gl.lost).toBe(false);
  expect(t.draws()).toBeGreaterThan(0);
});

test("destroy stops the loop and releases the context once", () => {
  const t = setup();
  t.orb!.destroy();
  t.orb!.destroy();
  expect(t.gl.lost).toBe(true);
  t.tick(16);
  expect(t.draws()).toBe(0);
});

test("a shader the driver rejects frees the context and returns null (CSS orb stays)", () => {
  const t = setup({ compileOk: false });
  expect(t.orb).toBeNull();
  expect(t.gl.lost).toBe(true);
});

test("starts from the presence's current look, so a re-mount doesn't flash idle", () => {
  const t = setup({ initial: "thinking" });
  t.tick(16);
  expect(t.colourA()[0]!).toBeCloseTo(ORB_LOOKS.thinking.a[0], 5);
});

test("a hidden ancestor (zero width) skips drawing", () => {
  const t = setup();
  Object.defineProperty(t.canvas, "clientWidth", { configurable: true, get: () => 0 });
  t.tick(16);
  t.tick(16);
  expect(t.draws()).toBe(0);
});

test("a lost GPU context (GPU switch, sleep) stops the orb and hands back to the fallback", () => {
  const t = setup();
  t.tick(16);
  t.canvas.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
  expect(t.stopped()).toBe(1);
  const before = t.draws();
  t.tick(16);
  expect(t.draws()).toBe(before);
});

test("an orb shown again comes back in the current state's colours, not the old ones", () => {
  const t = setup();
  t.tick(CALM_FRAME_MS);
  Object.defineProperty(t.canvas, "clientWidth", { configurable: true, get: () => 0 }); // hidden
  t.orb!.setState("listening");
  t.tick(CALM_FRAME_MS);
  Object.defineProperty(t.canvas, "clientWidth", { configurable: true, get: () => 51 });
  t.tick(HIDDEN_POLL_MS);
  expect(t.colourA()[0]!).toBeCloseTo(ORB_LOOKS.listening.a[0], 5);
});

test("the caller learns when the first frame is on the canvas (only then hide the CSS orb)", () => {
  const t = setup();
  expect(t.firstDraws()).toBe(0);
  t.tick(16);
  expect(t.firstDraws()).toBe(1);
  t.tick(CALM_FRAME_MS);
  expect(t.firstDraws()).toBe(1);
});

test("a hidden orb shown again draws on wake, without waiting for the next poll", () => {
  const t = setup();
  Object.defineProperty(t.canvas, "clientWidth", { configurable: true, get: () => 0 });
  t.tick(16); // hidden: now polling
  const before = t.draws();
  Object.defineProperty(t.canvas, "clientWidth", { configurable: true, get: () => 51 });
  t.orb!.wake();
  t.tick(0); // the very next display refresh
  expect(t.draws()).toBe(before + 1);
});

test("a window off screen (no animation frames) never draws, and reappears in the state's colours", () => {
  const t = setup();
  t.tick(16);
  const before = t.draws();
  t.orb!.setState("thinking");
  t.orb!.setLevel(0.8);
  t.advance(5_000); // hidden window: document.hidden may stay false, but no frames come
  expect(t.draws()).toBe(before);
  expect(t.gl.lost).toBe(false);
  t.tick(0);
  expect(t.draws()).toBe(before + 1);
  expect(t.colourA()[0]!).toBeCloseTo(ORB_LOOKS.thinking.a[0], 5);
});

test("a hidden orb fed a voice level every frame stays on its slow poll (palette behind the pill)", () => {
  const t = setup();
  Object.defineProperty(t.canvas, "clientWidth", { configurable: true, get: () => 0 });
  t.tick(16); // hidden: polling
  const asked = t.rafCalls();
  for (let i = 0; i < 60; i++) {
    t.orb!.setLevel(0.5);
    t.orb!.setState(i % 2 === 0 ? "speaking" : "listening");
    t.tick(16); // ~1 s of voice frames
  }
  expect(t.rafCalls() - asked).toBeLessThanOrEqual(3); // twice a second, not 60 times
  expect(t.draws()).toBe(0);
});

test("after a long run a state change moves the swirl by spin x frame time, not t x (change in spin)", () => {
  const t = setup();
  t.tick(16);
  t.tick(3_600_000); // an hour on screen
  const spinT = () => {
    const c = t.gl.calls.filter((x) => x.name === "uniform1f" && (x.args[0] as { name?: string }).name === "uSpinT");
    return c[c.length - 1]!.args[1] as number;
  };
  let prev = spinT();
  t.orb!.setState("working"); // spin 0.35 -> 1.6
  for (let i = 0; i < 20; i++) {
    t.tick(CALM_FRAME_MS);
    const now = spinT();
    expect(now - prev).toBeGreaterThan(0);
    expect(now - prev).toBeLessThanOrEqual(0.05 * ORB_LOOKS.working.spin + 1e-6);
    prev = now;
  }
});
