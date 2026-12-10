/**
 * The presence with a (fake) WebGL context: the GPU orb sits over the CSS orb, survives a
 * same-look setPref, and comes back after the GPU drops the context.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mountPresence } from "./render.js";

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

beforeEach(() => {
  g.WebGLRenderingContext = FakeGl;
  proto.getContext = () => fake;
});
afterEach(() => {
  if (hadGl) g.WebGLRenderingContext = originalGl;
  else delete g.WebGLRenderingContext;
  proto.getContext = originalGetContext;
  document.body.replaceChildren();
});

const ORB = { mode: "orb", character: "ember" } as const;
const mount = () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const h = mountPresence(host, ORB);
  const gpu = () => host.querySelector(".presence-orb.has-gl canvas.presence-orb-gl");
  return { host, h, gpu };
};

test("with WebGL the orb is drawn on the GPU over the CSS orb", () => {
  const t = mount();
  expect(t.gpu()).not.toBeNull();
  expect(t.host.querySelector(".presence-orb-core")).not.toBeNull(); // fallback kept underneath
  t.h.destroy();
});

test("the same look again keeps the GPU orb (no flash, no new context)", () => {
  const t = mount();
  const canvas = t.gpu();
  t.h.setPref(ORB);
  expect(t.gpu()).toBe(canvas);
  t.h.setPref({ mode: "character", character: "bit" });
  expect(t.gpu()).toBeNull();
  t.h.destroy();
});

test("after the GPU drops the context the CSS orb shows, then the GPU orb returns on a later update", () => {
  let now = 10_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    t.gpu()!.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
    expect(t.gpu()).toBeNull();
    t.h.update({ state: "listening", label: "", elapsedMs: 0 });
    expect(t.gpu()).toBeNull(); // too soon
    now += 1_100;
    t.h.update({ state: "thinking", label: "", elapsedMs: 0 });
    expect(t.gpu()).not.toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("repeated losses within a minute leave it on the CSS orb", () => {
  let now = 50_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    for (let i = 0; i < 3; i++) {
      t.gpu()?.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
      now += 1_100;
      t.h.update({ state: i % 2 === 0 ? "listening" : "idle", label: "", elapsedMs: 0 });
    }
    expect(t.gpu()).toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("a settings echo of the same orb after GPU losses does not reset the loss budget", () => {
  let now = 90_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = mount();
    for (let i = 0; i < 3; i++) {
      t.gpu()?.dispatchEvent(new window.Event("webglcontextlost", { cancelable: true }) as unknown as Event);
      now += 1_100;
      t.h.setPref(ORB); // echo
      t.h.update({ state: i % 2 === 0 ? "listening" : "idle", label: "", elapsedMs: 0 });
    }
    expect(t.gpu()).toBeNull();
    t.h.destroy();
  } finally {
    clock.mockRestore();
  }
});

test("destroy on a presence that stays on screen shows the CSS orb, not a dead canvas", () => {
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
    proto.getContext = () => { attempts++; return null; }; // the GPU is gone for now
    for (let i = 0; i < 600; i++) {
      now += 16; // ~10 s of voice frames at 60 Hz
      t.h.setLevel(0.5);
    }
    // At most one try per GL_RETRY_MS, and at most 3 losses a minute: 2 tries here, not 600.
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
