import { afterAll, afterEach, expect, test } from "bun:test";
import { approvalCardArgs, defaultColor, type ColorPref } from "@agentic/contracts";
import type { Locator, Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, settled, waitFor } from "./harness.js";

const T = 60_000;
const ONBOARDED = `if (self === top) for (const key of ["engine.ui.onboarded", "engine.ui.memory-asked"]) localStorage.setItem(key, "1")`;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

const monitor = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
const CORAL: ColorPref = (() => {
  const fill = { dots: [{ h: 35, s: 0.85 }], intensity: 0.8, grain: 0.2 };
  return { ...defaultColor(), fills: { windows: fill, palette: fill, pill: fill, cards: fill } };
})();
const look = (color: ColorPref): object => ({ theme: "system", pill: { position: "top-right", custom: null, style: "captions" }, color });

const send = (from: Page, event: string, payload: unknown): Promise<void> =>
  from.evaluate(([name, value]) => (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: object): Promise<void> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: name, payload: value }), [event, payload] as const);

const CORAL_LIGHT = "oklch(0.896 0.068 35)";
const background = (at: Locator): Promise<string> =>
  at.first().evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundColor: string } }).getComputedStyle(el).backgroundColor);

async function openEngine(): Promise<Engine> {
  const e = (engine = await Engine.start({ memoryQuestion: true, initScripts: [ONBOARDED] }));
  for (const [cmd, answer] of Object.entries({ cursor_position: { x: 700, y: 400 }, primary_monitor: monitor, available_monitors: [monitor], outer_position: { x: 500, y: 100 }, current_monitor: monitor, scale_factor: 1 })) e.handlers.set(`plugin:window|${cmd}`, () => answer);
  return e;
}

test("a chosen colour fills the open windows at once and a window opened later, and choosing none brings back today's look", async () => {
  const e = await openEngine();
  const main = await e.open("main", "index.html");
  const settings = await e.open("settings", "settings.html");
  const tasks = await e.open("tasks", "tasks.html");
  const windows = { palette: main.locator(".palette"), Settings: settings.locator("body"), Tasks: tasks.locator(".tk-card") };
  const colours = async (): Promise<Record<string, string>> => Object.fromEntries(await Promise.all(Object.entries(windows).map(async ([name, at]) => [name, await background(at)] as const)));
  await settings.locator("#settings-root .card").first().waitFor({ state: "attached" });
  await settled(settings);
  const before = await colours();

  await send(settings, "appearance-pref", look(CORAL));
  await waitFor("every window in the chosen colour", async () => (Object.values(await colours()).every((colour) => colour === CORAL_LIGHT) ? true : undefined));
  const memory = await e.open("memory", "memory.html");
  await memory.locator(".mem-shell").waitFor({ state: "attached" });
  expect(await background(memory.locator("body"))).toBe(CORAL_LIGHT);

  await send(settings, "appearance-pref", look(defaultColor()));
  await waitFor("every window as before", async () => (Bun.deepEquals(await colours(), before) ? true : undefined));
}, T);

test("in a coloured palette one tile slides behind the selected row, with the keys and with the pointer", async () => {
  const e = await openEngine();
  const main = await e.open("main", "index.html");
  await main.locator(".pl-item").nth(3).waitFor();
  const list = main.locator(".pl-list");
  const tile = (): Promise<{ top: string; seconds: string }> => list.evaluate((el) => {
    const { top, transitionDuration } = (globalThis as unknown as { getComputedStyle(e: unknown, part: string): { top: string; transitionDuration: string } }).getComputedStyle(el, "::before");
    return { top, seconds: transitionDuration };
  });
  expect((await tile()).top).toBe("auto");
  await send(main, "appearance-pref", look(CORAL));
  const behindTheSelectedRow = async (row: number): Promise<void> => {
    await waitFor(`the tile behind row ${row}`, async () => {
      const [selected, { top }] = [await list.locator('[aria-selected="true"]').evaluate((el) => (el as unknown as { offsetTop: number }).offsetTop), await tile()];
      return selected === 4 + 37 * row && top === `${selected}px` ? true : undefined;
    });
  };
  await behindTheSelectedRow(0);
  await main.locator("#query-input").press("ArrowDown");
  await main.locator("#query-input").press("ArrowDown");
  await behindTheSelectedRow(2);
  await list.locator(".pl-item").nth(1).hover();
  await behindTheSelectedRow(1);
  expect((await tile()).seconds).toBe("0.16s");
  await main.emulateMedia({ reducedMotion: "reduce" });
  expect((await tile()).seconds).toBe("0s");
}, T);

test("an approval card on screen takes the cards' accent and follows the next colour and the system's theme", async () => {
  const e = await openEngine();
  const widget = await e.open("widget", "widget.html");
  await widget.emulateMedia({ colorScheme: "light" });
  await settled(widget);
  await send(widget, "show-app", approvalCardArgs({ id: "a1", connectorName: "Notion", toolName: "create_page", arguments: { title: "Weekly plan" } }));
  const allow = widget.frameLocator("#widget-content iframe").locator("#allow");
  const accent = (): Promise<string> => background(allow);
  await allow.waitFor();
  const seen = [await accent()];
  const next = async (what: string): Promise<void> => {
    seen.push(await waitFor(what, async () => { const now = await accent(); return now === seen.at(-1) ? undefined : now; }));
  };
  await send(widget, "appearance-pref", look(CORAL));
  await next("the accent of the chosen colour");
  await widget.emulateMedia({ colorScheme: "dark" });
  await next("the accent for dark");
  expect(seen).toEqual(["rgb(0, 122, 255)", "oklch(0.46 0.111 35)", "oklch(0.82 0.102 35)"]);
}, T);
