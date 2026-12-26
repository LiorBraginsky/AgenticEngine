import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine } from "./harness.js";

const T = 60_000;
let engine: Engine | undefined;
afterEach(async () => {
  const e = engine;
  engine = undefined;
  await e?.stop();
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

async function toLastPage(widget: Page): Promise<void> {
  const last = widget.getByText("Your memory stays yours");
  while (!(await last.isVisible())) {
    const step = await widget.locator(".onboarding-card").getAttribute("data-step");
    await widget.locator(".ob-next").click();
    await widget.locator(`.onboarding-card:not([data-step="${step}"])`).waitFor();
  }
}

test("setup's last page says that the shortcut picked in setup is taken by another app", async () => {
  const e = (engine = await Engine.start({ memoryQuestion: true }));
  e.handlers.set("apply_hotkeys", () => ({ palette: { accelerator: "Alt+K", problem: "taken" } }));
  await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  await widget.locator(".ob-next").click();
  await widget.locator('.ob-key[data-hotkey="palette"]').click();
  await widget.keyboard.press("Alt+KeyK");
  await widget.locator('.ob-way[data-usage="keyboard"] .ds-key', { hasText: "K" }).waitFor();
  await toLastPage(widget);
  await widget.locator(".ob-open[data-problem]").waitFor();
  expect(await widget.locator(".ob-open").innerText()).toContain("choose Open Engine in the menu bar");
  await e.shot(widget, "onboarding-shortcut-taken");
}, T);
