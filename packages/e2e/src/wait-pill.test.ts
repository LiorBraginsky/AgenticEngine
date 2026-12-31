import { afterAll, afterEach, expect, test } from "bun:test";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine } from "./harness.js";

let engine: Engine | undefined;
afterEach(async () => {
  const e = engine;
  engine = undefined;
  await e?.stop();
}, CLEANUP_LIMIT_MS);
afterAll(closeBrowser);

test("the wait pill keeps its words while voice turns on and off, and leaves when the answer opens", async () => {
  engine = await Engine.start();
  await engine.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  const widget = await engine.open("widget", "widget.html");
  const deliver = (name: string, payload: unknown): Promise<void> =>
    widget.evaluate(([n, p]) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(n as string, p), [name, payload] as const);
  const strip = widget.locator("#presence-strip");

  await deliver("show-loader", { prompt: "What is new?" });
  await strip.waitFor({ state: "visible" });
  for (const type of ["listen-start", "speak-start", "speak-end", "listen-start", "listen-stop"]) {
    await deliver("presence-event", { type });
    expect([type, await strip.isVisible(), await strip.innerText()]).toEqual([type, true, "Thinking…"]);
  }

  await deliver("show-text", { content: "Nothing yet." });
  await widget.locator(".conversation-card").waitFor({ state: "visible" });
  expect(await strip.isVisible()).toBe(false);
  for (const type of ["listen-start", "speak-start", "attention"]) {
    await deliver("presence-event", { type });
    expect([type, await strip.isVisible()]).toEqual([type, false]);
  }
}, 60_000);
