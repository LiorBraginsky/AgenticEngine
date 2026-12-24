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

async function openAppearance(e: Engine): Promise<{ palette: Locator; settings: Page; saves: () => number }> {
  const main = await e.open("main", "index.html");
  const settings = await e.open("settings", "settings.html");
  let saves = 0;
  settings.on("request", (request) => { if (request.method() === "PUT") saves += 1; });
  await main.locator(".palette").waitFor();
  await settings.locator("#color-root").waitFor({ state: "attached" });
  await settings.getByText("Engine connected").waitFor();
  await settings.keyboard.press("Control+4");
  await settings.getByText("Window colour").waitFor();
  return { palette: main.locator(".palette"), settings, saves: () => saves };
}

const becomes = (at: Locator, colour: string): Promise<true> => waitFor(`the colour ${colour}`, async () => (await background(at)) === colour || undefined);

const focused = (page: Page): Promise<string | null> => page.evaluate("document.activeElement.getAttribute('aria-label') ?? document.activeElement.closest('label')?.textContent ?? null");

async function tabTo(page: Page, name: string): Promise<void> {
  for (let presses = 0; (await focused(page)) !== name; presses += 1) {
    if (presses > 60) throw new Error(`Tab never reached ${name}`);
    await page.keyboard.press("Tab");
  }
}

test("with the keyboard alone: a colour picked in Settings repaints the open palette, dots and sliders move with the arrows, and Undo goes back step by step", async () => {
  const { palette, settings } = await openAppearance(await openEngine());
  const today = await background(palette);
  const pressed = (name: string): Promise<string | null> => settings.getByRole("button", { name, exact: true }).getAttribute("aria-pressed");
  await tabTo(settings, "Coral");
  await settings.keyboard.press("Space");
  await becomes(palette, CORAL_LIGHT);
  expect([await pressed("Coral"), await settings.getByRole("radio", { name: "Glass" }).isChecked()]).toEqual(["true", true]);

  for (const name of ["Colour 1, use arrow keys", "Intensity"]) {
    await tabTo(settings, name);
    await settings.keyboard.press("ArrowDown");
    await waitFor(`another colour in the palette after ${name}`, async () => (await background(palette)) !== CORAL_LIGHT || undefined);
    expect(await focused(settings)).toBe(name);
    await settings.keyboard.press("Control+z");
    await becomes(palette, CORAL_LIGHT);
    await becomes(settings.locator("body"), CORAL_LIGHT);
    expect(await pressed("Coral")).toBe("true");
  }
  await settings.keyboard.press("Control+z");
  await becomes(palette, today);
}, T);

test("with the keyboard alone: the palette gets a colour of its own and the other windows keep theirs", async () => {
  const { palette, settings } = await openAppearance(await openEngine());
  await tabTo(settings, "Coral");
  await settings.keyboard.press("Space");
  await becomes(palette, CORAL_LIGHT);
  await tabTo(settings, "Same colour everywhere");
  await settings.keyboard.press("Space");
  await tabTo(settings, "Windows");
  await settings.keyboard.press("ArrowRight");
  expect(await focused(settings)).toBe("Palette");
  await tabTo(settings, "Sky");
  await settings.keyboard.press("Space");
  await becomes(palette, "oklch(0.896 0.06 240)");
  expect(await background(settings.locator("body"))).toBe(CORAL_LIGHT);
}, T);

test("dragging a dot repaints Settings at every step, reaches every window as one save, and one Undo takes it back", async () => {
  const { palette, settings, saves } = await openAppearance(await openEngine());
  const page = settings.locator("body");
  const today = { palette: await background(palette), page: await background(page) };
  const dot = settings.getByRole("slider", { name: "Colour 1, use arrow keys" });
  await settings.locator(".wc-field").scrollIntoViewIfNeeded();
  const field = (await settings.locator(".wc-field").boundingBox())!;
  const middle = { x: field.x + field.width / 2, y: field.y + field.height / 2 };
  const seen: string[] = [];
  await settings.mouse.move(field.x + 60, middle.y + 30);
  await settings.mouse.down();
  for (const [x, y] of [[field.x + 60, middle.y], [field.x + 60, field.y - 40], [field.x - 40, field.y - 40]] as const) {
    await settings.mouse.move(x, y, { steps: 4 });
    await settings.evaluate("window.dispatchEvent(new Event('focus'))");
    await send(settings, "appearance-pref", look(defaultColor()));
    await settled(settings);
    seen.push(await background(page));
  }
  expect([new Set([today.page, ...seen]).size, saves(), await background(palette)]).toEqual([4, 0, today.palette]);
  const at = (await dot.boundingBox())!;
  expect([at.x >= field.x, at.y >= field.y]).toEqual([true, true]);
  await settings.mouse.up();
  await becomes(palette, seen.at(-1)!);
  expect([saves(), await focused(settings)]).toEqual([1, "Colour 1, use arrow keys"]);
  await settings.getByRole("button", { name: "Undo" }).click();
  await becomes(palette, today.palette);
  await becomes(page, today.page);
}, T);

test("a dot dragged slowly through the middle turns grey once and stays under the pointer, though the page moves; hidden mid-drag it keeps its colour", async () => {
  const { settings } = await openAppearance(await openEngine());
  const dot = settings.getByRole("slider", { name: "Colour 1, use arrow keys" });
  const main = settings.locator("#settings-main");
  const colour = async (): Promise<string> => (await dot.getAttribute("aria-valuetext"))!.split(",")[0]!;
  await settings.locator(".wc-field").scrollIntoViewIfNeeded();
  const field = (await settings.locator(".wc-field").boundingBox())!;
  const middle = { x: Math.round(field.x + field.width / 2), y: field.y + field.height / 2 };
  const seen: string[] = [];
  const tops = new Set<number>();
  let furthest = 0;
  await settings.mouse.move(middle.x - 40, middle.y);
  await settings.mouse.down();
  for (let x = middle.x - 40; x <= middle.x + 40; x += 1) {
    await settings.mouse.move(x, middle.y);
    await settled(settings);
    const now = await colour();
    if (now !== seen.at(-1)) seen.push(now);
    tops.add((await main.boundingBox())!.y);
    const at = (await dot.boundingBox())!;
    furthest = Math.max(furthest, Math.hypot(at.x + at.width / 2 - x, at.y + at.height / 2 - middle.y));
  }
  expect(seen).toEqual(["teal", "grey", "orange"]);
  expect(tops.size).toBe(2);
  expect(furthest).toBeLessThan(10);
  await settings.keyboard.press("Control+1");
  expect(await dot.isVisible()).toBe(false);
  await settings.mouse.move(middle.x + 60, middle.y);
  await settings.mouse.up();
  await settings.keyboard.press("Control+4");
  expect(await dot.isVisible()).toBe(true);
  const at = (await dot.boundingBox())!;
  expect([await colour(), Math.abs(at.x + at.width / 2 - middle.x - 60) < 10]).toEqual(["orange", true]);
}, T);

test("a slow save of one colour does not show it again over the next one", async () => {
  const { palette, settings } = await openAppearance(await openEngine());
  let [asked, answer] = [false, (): void => {}];
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await settings.route((url) => url.pathname === "/settings", async (route) => {
    if (route.request().method() === "PUT" && !asked) {
      asked = true;
      await held;
    }
    await route.fallback();
  });
  await settings.getByRole("button", { name: "Sky", exact: true }).click();
  await waitFor("the first save on its way", () => asked || undefined);
  await settings.getByRole("button", { name: "Coral", exact: true }).click();
  await settings.evaluate(`{
    globalThis.shown = new Set();
    const look = () => { shown.add(getComputedStyle(document.body).backgroundColor); requestAnimationFrame(look); };
    look();
  }`);
  answer();
  await becomes(palette, CORAL_LIGHT);
  expect(await settings.evaluate("[...shown]")).toEqual([CORAL_LIGHT]);
}, T);
