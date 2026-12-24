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
  __e2eDeliver(event: string, payload: unknown): void;
}

const COUNT = `(() => {
  const seen = window.__orb = { linked: 0, frames: 0 };
  const link = WebGL2RenderingContext.prototype.linkProgram;
  WebGL2RenderingContext.prototype.linkProgram = function (program) { seen.linked++; return link.call(this, program); };
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (...args) { seen.frames++; return draw.apply(this, args); };
})();`;

const counted = (page: Page): Promise<Counted["__orb"]> => page.evaluate(() => ({ ...(globalThis as unknown as Counted).__orb }));

async function drawnFor(page: Page, frames: number): Promise<number> {
  const from = (await counted(page)).frames;
  return waitFor(`${frames} more orb frames`, async () => {
    const now = await counted(page);
    return now.frames >= from + frames ? now.linked : undefined;
  }, 30_000);
}

test("the orb prepares its graphics once, so its first reaction does not stop the window", async () => {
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

  for (const n of [0, 1, 2, 3]) await step(n).locator(".ob-next").click();
  await step(4).waitFor();
  expect(await drawnFor(widget, SETTLED_FRAMES)).toBe(prepared);
}, T);
