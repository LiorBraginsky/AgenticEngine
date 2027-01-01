import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";

const T = 60_000;
let engine: Engine | undefined;
afterEach(async () => {
  const e = engine;
  engine = undefined;
  await e?.stop();
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

async function goTo(widget: Page, words: string): Promise<void> {
  while (!(await widget.getByText(words, { exact: true }).isVisible())) {
    const step = await widget.locator(".onboarding-card").getAttribute("data-step");
    await widget.locator(".ob-next").click();
    await widget.locator(`.onboarding-card:not([data-step="${step}"])`).waitFor();
  }
}
const TAKEN = "is used by another app or by macOS. Pick another.";
const says = (widget: Page, words: string): Promise<void> => widget.locator("[role=status]").getByText(words, { exact: true }).waitFor();

test("the shortcuts step says under its own tile that a shortcut is taken, as it opens and after another is recorded; the last page does not tell to press it", async () => {
  const e = (engine = await Engine.start({ memoryQuestion: true }));
  let taken: Record<string, unknown> = { voice: { accelerator: "CommandOrControl+Control+O", problem: "taken" } };
  e.handlers.set("apply_hotkeys", () => taken);
  await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  await goTo(widget, "Two ways to call me");
  await says(widget, `⌘⌃O ${TAKEN}`);
  await e.shot(widget, "onboarding-shortcut-taken");
  taken = { ...taken, palette: { accelerator: "Alt+K", problem: "taken" } };
  await widget.locator('[data-hotkey="palette"]').click();
  await widget.keyboard.press("Alt+KeyK");
  await says(widget, `⌥K ${TAKEN}`);
  await says(widget, `⌘⌃O ${TAKEN}`);
  expect(await widget.locator(".ob-next").isEnabled()).toBe(true);
  await goTo(widget, "Your memory stays yours");
  await widget.getByText("You can start now", { exact: true }).waitFor();
  expect(await widget.locator(".onboarding-card").innerText()).not.toContain("⌘⌃O");
}, T);

test("a shortcut recorded while the languages are still being saved takes them and voice along", async () => {
  const e = (engine = await Engine.start({ memoryQuestion: true }));
  const main = await e.open("main", "index.html");
  const refused = Promise.withResolvers<void>();
  let down = true;
  await main.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() !== "PUT" || !down) return route.fallback();
    refused.resolve();
    return route.abort();
  });
  const widget = await e.open("widget", "widget.html");
  await goTo(widget, "Which languages do we speak?");
  await widget.locator(".ob-add").click();
  await widget.locator('.ob-addlang[data-language="uk"]').click();
  await goTo(widget, "Two ways to call me");
  await refused.promise;
  await widget.locator('[data-hotkey="palette"]').click();
  await widget.keyboard.press("Alt+KeyK");
  await widget.locator('[data-hotkey="palette"] kbd', { hasText: "K" }).waitFor();
  await waitFor("the shortcut told to main", () => e.calls.some((c) => c.args["event"] === "usage-chosen" && JSON.stringify(c.args["payload"]).includes("Alt+K")) || undefined);
  down = false;
  const saved = await waitFor("everything saved", () => {
    const s = JSON.parse(e.readData("settings.json") ?? "{}") as { voice?: { enabled?: boolean; tts?: { languages?: object } }; hotkeys?: { palette?: string } };
    return s.hotkeys?.palette === "Alt+K" ? s : undefined;
  });
  expect(saved.voice).toMatchObject({ enabled: true, tts: { languages: { uk: "pokka" } } });
}, T);
