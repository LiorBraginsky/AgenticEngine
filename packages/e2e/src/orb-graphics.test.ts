import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";

const T = 90_000;
const SETTLED_FRAMES = 60;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  await e?.stop();
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

interface Counted {
  __orb: { linked: number; frames: number };
  __compiled: boolean;
  __e2eDeliver(event: string, payload: unknown): void;
  requestAnimationFrame(next: () => void): void;
}

const COUNT = `(() => {
  const seen = window.__orb = { linked: 0, frames: 0 };
  const link = WebGL2RenderingContext.prototype.linkProgram;
  WebGL2RenderingContext.prototype.linkProgram = function (program) { seen.linked++; return link.call(this, program); };
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (...args) { seen.frames++; return draw.apply(this, args); };
})();`;

const SLOW_COMPILER = `(() => {
  const COMPLETION_STATUS = 0x91b1;
  window.__compiled = false;
  const extension = WebGL2RenderingContext.prototype.getExtension;
  WebGL2RenderingContext.prototype.getExtension = function (name) {
    return name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: COMPLETION_STATUS } : extension.call(this, name);
  };
  const parameter = WebGL2RenderingContext.prototype.getProgramParameter;
  WebGL2RenderingContext.prototype.getProgramParameter = function (program, name) {
    return name === COMPLETION_STATUS ? window.__compiled : parameter.call(this, program, name);
  };
})();`;

const counted = (page: Page): Promise<Counted["__orb"]> => page.evaluate(() => ({ ...(globalThis as unknown as Counted).__orb }));

async function drawnFor(page: Page, frames: number): Promise<number> {
  const from = (await counted(page)).frames;
  return waitFor(`${frames} more orb frames`, async () => {
    const now = await counted(page);
    return now.frames >= from + frames ? now.linked : undefined;
  }, 30_000);
}

test("the orb prepares its graphics once, so its first reaction compiles nothing", async () => {
  engine = await Engine.start({ initScripts: [COUNT] });
  const orb = await engine.open("orb", "orb.html");
  const prepared = await drawnFor(orb, 1);
  expect(prepared).toBeGreaterThan(0);

  for (const state of ["listening", "thinking", "working", "speaking", "attention"]) {
    await orb.evaluate((s) => (globalThis as unknown as Counted).__e2eDeliver("orb-state", { state: s, place: "above" }), state);
    expect(await drawnFor(orb, SETTLED_FRAMES)).toBe(prepared);
  }
}, T);

test("the first run prepares the orb once, though each step mounts its own", async () => {
  engine = await Engine.start({ initScripts: [COUNT] });
  const widget = await engine.open("widget", "widget.html");
  const step = (n: number) => widget.locator(`.onboarding-card[data-step="${n}"]`);
  await step(0).waitFor();
  const prepared = await drawnFor(widget, 1);
  expect(prepared).toBeGreaterThan(0);

  for (const n of [0, 1, 2, 3, 4]) await step(n).locator(".ob-next").click();
  await step(5).waitFor();
  expect(await drawnFor(widget, SETTLED_FRAMES)).toBe(prepared);
}, T);

const screenFrames = (page: Page, n: number): Promise<void> => page.evaluate((left) => new Promise<void>((done) => {
  const page = globalThis as unknown as Counted;
  const next = (): void => { if (left-- > 0) page.requestAnimationFrame(next); else done(); };
  next();
}), n);

test("an orb nobody asked for waits until its graphics are compiled", async () => {
  engine = await Engine.start({ initScripts: [COUNT, SLOW_COMPILER] });
  const orb = await engine.open("orb", "orb.html");
  await waitFor("the shaders sent to the compiler", async () => (await counted(orb)).linked > 0 || undefined);
  await screenFrames(orb, SETTLED_FRAMES);
  expect((await counted(orb)).frames).toBe(0);

  await orb.evaluate(() => { (globalThis as unknown as Counted).__compiled = true; });
  await drawnFor(orb, SETTLED_FRAMES);
}, T);

test("an orb that had to show before that keeps moving", async () => {
  engine = await Engine.start({ initScripts: [COUNT, SLOW_COMPILER] });
  const orb = await engine.open("orb", "orb.html");
  await waitFor("the shaders sent to the compiler", async () => (await counted(orb)).linked > 0 || undefined);
  await orb.evaluate(() => (globalThis as unknown as Counted).__e2eDeliver("orb-state", { state: "listening", place: "above" }));
  await drawnFor(orb, SETTLED_FRAMES);
}, T);
