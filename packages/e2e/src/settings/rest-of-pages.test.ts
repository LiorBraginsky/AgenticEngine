import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { defaultColor, type SettingsView } from "@agentic/contracts";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, settled, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toStrictEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

async function openPage(e: Engine, name: string): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByRole("button", { name, exact: true }).click();
  return s;
}

const focused = (s: Page): Promise<string> => s.evaluate("document.activeElement.getAttribute('aria-label') ?? document.activeElement.tagName");

test("the keyboard stays on a connector's switch after Space turns it off", async () => {
  const e = (engine = await startFull());
  const notes = { id: "notes", name: "Notes", source: "manual", transport: { type: "http", url: "https://notes.invalid/mcp" }, tools: [] };
  await e.context.route((u) => u.pathname === "/connectors/notes", (route) => route.fulfill({ json: { connector: { ...notes, enabled: false, status: "disabled" } } }));
  const s = await openPage(e, "Connectors");
  await s.locator('[name="connector notes"]').press("Enter");
  const power = s.getByRole("switch", { name: "Use Notes" });
  await power.press("Space");
  await s.locator('[name="connector notes"]').getByText("Turned off", { exact: true }).waitFor({ state: "attached" });
  expect([await focused(s), await power.isChecked()]).toEqual(["Use Notes", false]);
}, T);

test("See why shows the checks and stays open, with the keyboard on it, when another setting changes", async () => {
  const e = (engine = await startFull());
  const s = await openPage(e, "Voice and language");
  await openInner(s, "speaks-first");
  await s.getByText("Right now Engine stays quiet").waitFor();
  await s.getByText("You muted it for today.").waitFor();
  const check = s.getByText("Not muted for today");
  expect(await check.isVisible()).toBe(false);
  await s.getByRole("button", { name: "See why" }).press("Enter");
  expect(await check.isVisible()).toBe(true);
  await s.locator('input[name="private-place"]').evaluate((n) => (n as unknown as { click(): void }).click());
  await s.getByText("Saved", { exact: true }).waitFor();
  expect(await check.isVisible()).toBe(true);
  expect(await s.evaluate("document.activeElement.textContent")).toBe("See why");
}, T);

test("the microphone's silence is chosen on Voice and language and the model for memory on Memory; both are saved and can be undone", async () => {
  const e = (engine = await startFull());
  const saved = async (): Promise<SettingsView["settings"]> => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings;
  const s = await openPage(e, "Voice and language");
  const choose = async (list: string, option: string): Promise<void> => {
    await s.getByRole("combobox", { name: list }).click();
    await s.getByRole("option", { name: option }).click();
  };
  await choose("Turn the microphone off after silence", "5 minutes");
  await waitFor("the minutes saved", async () => (await saved()).voice.silenceMinutes === 5 || undefined);
  const model = (await saved()).myModels![1]!;
  await s.locator("#settings-sidebar").getByRole("button", { name: "Memory", exact: true }).click();
  await choose("Model for memory", model.name);
  await waitFor("the model saved", async () => (await saved()).models.memory === model.ref || undefined);
  await s.locator('[data-action="undo"]').click();
  await waitFor("the old choice back", async () => (await saved()).models.memory === null || undefined);
  expect((await saved()).voice.silenceMinutes).toBe(5);
}, T);

test("What connected apps may do on Permissions opens Connectors", async () => {
  const e = (engine = await startFull());
  const s = await openPage(e, "Permissions");
  await s.locator('[data-setting="connected-apps"]').getByRole("button").click();
  await s.getByRole("heading", { level: 1, name: "Connectors" }).waitFor();
}, T);

test("both shortcuts are recorded from the big keys, and a taken one is said under them", async () => {
  const e = (engine = await Engine.start({ settings: { version: 1, voice: { enabled: true } } }));
  e.handlers.set("apply_hotkeys", () => ({ voice: { accelerator: "Alt+J", problem: "taken" } }));
  const s = await openPage(e, "General");
  for (const [name, keys, shown] of [["Open the palette", "Alt+KeyK", "⌥K"], ["Call the orb", "Alt+KeyJ", "⌥J"]] as const) {
    await s.getByRole("button", { name: `${name}: change shortcut` }).click();
    await s.keyboard.press(keys);
    await s.getByRole("button", { name: `${name}: change shortcut, now ${shown}` }).waitFor();
  }
  await s.locator('[data-setting="talk-to-engine"]').getByText("⌥J is used by another app or by macOS. Pick another.").waitFor();
  await waitFor("both saved", async () => (await s.getByText("Saved", { exact: true }).count()) > 0 || undefined);
}, T);

test("a click that ends a recording still lands, though the page has news to show", async () => {
  const e = (engine = await Engine.start({ settings: { version: 1, voice: { enabled: true } } }));
  const s = await openPage(e, "General");
  await s.getByRole("button", { name: "Open the palette: change shortcut" }).click();
  const read = s.waitForResponse((r) => r.url().endsWith("/settings") && r.request().method() === "GET");
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await (await read).finished();
  await s.evaluate("new Promise((r) => setTimeout(r))");
  await s.getByRole("button", { name: "Call the orb: change shortcut" }).click();
  await s.keyboard.press("Alt+KeyJ");
  await s.getByRole("button", { name: "Call the orb: change shortcut, now ⌥J" }).waitFor();
}, T);

test("the window moved by its top strip during a recording: the new keys show at once", async () => {
  const e = (engine = await Engine.start({ settings: { version: 1, voice: { enabled: true } } }));
  const s = await openPage(e, "General");
  await s.getByRole("button", { name: "Open the palette: change shortcut" }).click();
  await s.evaluate("document.addEventListener('mousedown', (e) => e.preventDefault(), { once: true })");
  const strip = (await s.locator("[data-tauri-drag-region]").first().boundingBox())!;
  await s.mouse.move(strip.x + strip.width / 2, strip.y + 3);
  await s.mouse.down();
  await s.keyboard.press("Alt+KeyK");
  await s.getByRole("button", { name: "Open the palette: change shortcut, now ⌥K" }).waitFor();
}, T);

test("the pages fit a small window: nothing is wider than the page", async () => {
  const color = defaultColor();
  const e = (engine = await startFull({ appearance: { theme: "dark", color: { ...color, fills: { ...color.fills, windows: { dots: [{ h: 190, s: 0.85 }, { h: 240, s: 0.85 }], intensity: 0.8, grain: 0.2 } } } } }));
  const s = await openPage(e, "General");
  for (const [width, height] of [[720, 520], [640, 480]] as const) {
    await s.setViewportSize({ width, height });
    for (const page of ["Connectors", "Memory", "Permissions", "Voice and language", "Spending", "General"]) {
      await s.locator("#settings-sidebar").getByRole("button", { name: page, exact: true }).click();
      expect({ page, width, over: await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth) }).toEqual({ page, width, over: 0 });
      for (const inner of page === "Connectors" ? ["connector", "add-connector", "new-connector", "own-connector"] : []) {
        await s.locator("#settings-sidebar").getByRole("button", { name: page, exact: true }).click();
        await openInner(s, inner);
        expect({ inner, width, over: await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth) }).toEqual({ inner, width, over: 0 });
      }
      if (page !== "Spending") continue;
      await s.locator(".us-legend li").first().waitFor();
      const [choices, chart] = [await s.locator(".us-tools").boundingBox(), await s.locator(".us-body").boundingBox()];
      expect(chart!.y).toBeGreaterThanOrEqual(choices!.y + choices!.height);
    }
    for (const page of ["licences", "activity-log"]) {
      await s.locator("#settings-sidebar").getByRole("button", { name: "General", exact: true }).click();
      await s.locator(`[data-setting="${page}"]`).getByRole("button").click();
      expect({ page, width, over: await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth) }).toEqual({ page, width, over: 0 });
    }
  }
}, T);

test("the whole tile of a connector opens its page, also its edge and its arrow, and Back leads to the tiles", async () => {
  const e = (engine = await startFull());
  const s = await openPage(e, "Connectors");
  const tile = s.locator('[name="connector notes"]').locator("xpath=..");
  await tile.waitFor();
  const { width, height } = (await tile.boundingBox()) ?? { width: 0, height: 0 };
  expect(width).toBeGreaterThan(200);
  for (const position of [{ x: 4, y: 4 }, { x: width - 14, y: height / 2 }, { x: width / 2, y: height - 4 }]) {
    await tile.click({ position });
    await s.locator('#settings-main[data-tab="connector"]').waitFor();
    await s.getByRole("heading", { level: 1, name: "Notes" }).waitFor();
    await s.locator("#settings-back").click();
    await s.locator('#settings-main[data-tab="connectors"]').waitFor();
  }
}, T);

test("leaving a connector while Engine still works on it keeps the person where they went, and a refusal waits for them", async () => {
  const e = (engine = await startFull());
  const late: (() => Promise<void>)[] = [];
  await e.context.route((u) => u.pathname === "/connectors/notes", (route) => {
    const isRemoval = route.request().method() === "DELETE";
    late.push(() => route.fulfill(isRemoval ? { status: 204, body: "" } : { status: 400, json: { error: "bad_body", message: "not saved" } }));
  });
  const s = await openPage(e, "Connectors");
  const side = (name: string): Promise<void> => s.locator("#settings-sidebar").getByRole("button", { name, exact: true }).click();
  const answer = async (count: number): Promise<void> => {
    await waitFor("the request", () => Promise.resolve(late.length === count || undefined));
    const listed = s.waitForResponse((r) => new URL(r.url()).pathname === "/connectors");
    await late[count - 1]?.();
    await (await listed).finished();
  };
  await s.locator('[name="connector notes"]').click();
  await s.locator('[data-tool="write"] label', { hasText: "Off" }).click();
  await side("Memory");
  await answer(1);
  await side("Connectors");
  await s.locator("#connectors-root").getByText("not saved", { exact: true }).waitFor();

  await s.locator('[name="connector notes"]').click();
  await s.locator('[name="remove-connector"]').click();
  await s.locator('[name="ask-yes"]').click();
  await side("Memory");
  await answer(2);
  await settled(s);
  expect(await s.locator("#settings-main").getAttribute("data-tab")).toBe("memory");
}, T);

test("after a connector is removed with the keyboard, the keyboard is on Add a connector; the switch keeps it when the window comes back", async () => {
  const e = (engine = await startFull());
  await e.context.route((u) => u.pathname === "/connectors/notes", (route) => route.fulfill({ status: 204, body: "" }));
  const s = await openPage(e, "Connectors");
  await s.locator('[name="connector notes"]').press("Enter");
  await s.getByRole("switch", { name: "Use Notes" }).focus();
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await settled(s);
  expect(await focused(s)).toBe("Use Notes");
  await s.locator('[name="remove-connector"]').press("Enter");
  await s.locator('[name="ask-yes"]').press("Enter");
  await s.locator('#settings-main[data-tab="connectors"]').waitFor();
  expect(await s.evaluate("document.activeElement.getAttribute('name')")).toBe("add-connector");
}, T);
