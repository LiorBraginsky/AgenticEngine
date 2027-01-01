import { afterAll, afterEach, expect, test } from "bun:test";
import { approvalCardArgs, defaultColor, type ColorPref } from "@agentic/contracts";
import type { Locator, Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, settled, waitFor, type EngineOptions } from "./harness.js";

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
const GRAPHITE_LIGHT = "oklch(0.94 0 255)";
const background = (at: Locator): Promise<string> =>
  at.first().evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundColor: string } }).getComputedStyle(el).backgroundColor);

async function openEngine(options: EngineOptions = { memoryQuestion: true, initScripts: [ONBOARDED] }): Promise<Engine> {
  const e = (engine = await Engine.start(options));
  for (const [cmd, answer] of Object.entries({ cursor_position: { x: 700, y: 400 }, primary_monitor: monitor, available_monitors: [monitor], outer_position: { x: 500, y: 100 }, current_monitor: monitor, scale_factor: 1 })) e.handlers.set(`plugin:window|${cmd}`, () => answer);
  return e;
}

test("a chosen colour fills the open windows at once and a window opened later, and choosing none brings back Graphite", async () => {
  const e = await openEngine();
  const main = await e.open("main", "index.html");
  const settings = await e.open("settings", "settings.html");
  const tasks = await e.open("tasks", "tasks.html");
  const windows = { palette: main.locator(".palette"), Settings: settings.locator("body"), Tasks: tasks.locator(".tk-card") };
  const colours = async (): Promise<Record<string, string>> => Object.fromEntries(await Promise.all(Object.entries(windows).map(async ([name, at]) => [name, await background(at)] as const)));
  await settings.locator("#settings-root .card").first().waitFor({ state: "attached" });
  await settled(settings);
  const before = await colours();
  expect(new Set(Object.values(before))).toEqual(new Set([GRAPHITE_LIGHT]));

  await send(settings, "appearance-pref", look(CORAL));
  await waitFor("every window in the chosen colour", async () => (Object.values(await colours()).every((colour) => colour === CORAL_LIGHT) ? true : undefined));
  const memory = await e.open("memory", "memory.html");
  await memory.locator(".mem-shell").waitFor({ state: "attached" });
  expect(await background(memory.locator("body"))).toBe(CORAL_LIGHT);

  await send(settings, "appearance-pref", look(defaultColor()));
  await waitFor("every window as before", async () => (Bun.deepEquals(await colours(), before) ? true : undefined));
}, T);

test("in the palette one tile slides behind the selected row, with the keys and with the pointer", async () => {
  const e = await openEngine();
  const main = await e.open("main", "index.html");
  await main.locator(".pl-item").nth(3).waitFor();
  const list = main.locator(".pl-list");
  const tile = (): Promise<{ top: string; seconds: string }> => list.evaluate((el) => {
    const { top, transitionDuration } = (globalThis as unknown as { getComputedStyle(e: unknown, part: string): { top: string; transitionDuration: string } }).getComputedStyle(el, "::before");
    return { top, seconds: transitionDuration };
  });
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
  expect(seen).toEqual(["oklch(0.46 0 255)", "oklch(0.46 0.111 35)", "oklch(0.82 0.102 35)"]);
}, T);

test("the chosen theme wins over the system's on the answer card, for one already on screen and for an approval that comes later", async () => {
  const e = await openEngine();
  const widget = await e.open("widget", "widget.html");
  await widget.emulateMedia({ colorScheme: "dark" });
  await settled(widget);
  await send(widget, "show-text", { content: "Here is your answer." });
  const card = widget.locator("#widget-content .color-picker-widget");
  await card.waitFor();
  expect(await background(card)).not.toBe(GRAPHITE_LIGHT);
  await send(widget, "appearance-pref", { ...look(defaultColor()), theme: "light" });
  await becomes(card, GRAPHITE_LIGHT);
  await send(widget, "clear", null);
  await send(widget, "show-app", approvalCardArgs({ id: "a1", connectorName: "Notion", toolName: "create_page", arguments: { title: "Weekly plan" } }));
  const allow = widget.frameLocator("#widget-content iframe").locator("#allow");
  await allow.waitFor();
  await becomes(allow, "oklch(0.46 0 255)");
}, T);

test("an approval card is set in the fonts, sizes and corner the design system has", async () => {
  const e = await openEngine();
  const widget = await e.open("widget", "widget.html");
  await settled(widget);
  const show = async (id: string): Promise<{ look: string[]; fits: boolean }> => {
    await send(widget, "show-app", approvalCardArgs({ id, connectorName: "Notion", toolName: "create_page", arguments: { title: id } }));
    const card = widget.frameLocator("#widget-content iframe");
    await card.getByText(`title: ${id}`).waitFor();
    return card.locator("body").evaluate((body) => {
      const read = (at: string, what: string): string => body.ownerDocument.defaultView!.getComputedStyle(body.querySelector(at)!).getPropertyValue(what);
      const width = body.ownerDocument.documentElement.clientWidth;
      return {
        look: [read("#allow", "font-size"), read("#allow", "border-top-left-radius"), read("h1", "font-size"), read(".note", "font-size"), read(".v", "font-size"), read("#allow", "font-family"), read("#args", "font-family")],
        fits: [...body.querySelectorAll("button")].every((b) => { const at = b.getBoundingClientRect(); return b.scrollHeight <= b.clientHeight && b.scrollWidth <= b.clientWidth && at.left >= 0 && at.right <= width; }),
      };
    });
  };
  const first = await show("first");
  expect([first.look.slice(0, 5), first.fits]).toEqual([["13px", "6px", "15px", "12px", "12px"], true]);
  await widget.addStyleTag({ content: ":root { --ds-text-body: 16px; --ds-radius-ctl: 3px; --ds-text-heading: 19px; --ds-text-small: 14px; --ds-font: serif; --ds-font-mono: cursive; }" });
  expect(await show("second")).toEqual({ look: ["16px", "3px", "19px", "14px", "14px", "serif", "cursive"], fits: true });
}, T);

async function openAppearance(e: Engine): Promise<{ palette: Locator; settings: Page; saves: () => number }> {
  const main = await e.open("main", "index.html");
  const settings = await e.open("settings", "settings.html");
  let saves = 0;
  settings.on("request", (request) => { if (request.method() === "PUT") saves += 1; });
  await main.locator(".palette").waitFor();
  await settings.locator("#color-root").waitFor({ state: "attached" });
  await settings.getByText("Engine connected").waitFor();
  await settings.keyboard.press("Control+2");
  await settings.getByText("Window colour").waitFor();
  return { palette: main.locator(".palette"), settings, saves: () => saves };
}

const becomes = (at: Locator, colour: string): Promise<true> => waitFor(`the colour ${colour}`, async () => (await background(at)) === colour || undefined);

const focused = (page: Page): Promise<string | null> => page.evaluate("document.activeElement.getAttribute('aria-label') ?? document.activeElement.closest('label')?.textContent ?? document.activeElement.textContent");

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

  await tabTo(settings, "Mix your own");
  await settings.keyboard.press("Space");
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
  await settings.getByRole("button", { name: "Mix your own" }).click();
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

test("a dot dragged slowly through the middle turns grey once and stays under the pointer, and the page stays still; hidden mid-drag it keeps its colour", async () => {
  const { settings } = await openAppearance(await openEngine());
  const dot = settings.getByRole("slider", { name: "Colour 1, use arrow keys" });
  const main = settings.locator("#settings-main");
  const colour = async (): Promise<string> => (await dot.getAttribute("aria-valuetext"))!.split(",")[0]!;
  await settings.getByRole("button", { name: "Mix your own" }).click();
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
  expect(tops.size).toBe(1);
  expect(furthest).toBeLessThan(10);
  await settings.keyboard.press("Control+1");
  expect(await dot.isVisible()).toBe(false);
  await settings.mouse.move(middle.x + 60, middle.y);
  await settings.mouse.up();
  await settings.keyboard.press("Control+2");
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

const stored = (e: Engine): { appearance?: { color?: ColorPref }; memory?: { facts?: string } } => JSON.parse(e.readData("settings.json") ?? "{}") as ReturnType<typeof stored>;
const inCoral = (color: ColorPref): ColorPref => ({ ...color, fills: { ...color.fills, windows: CORAL.fills.windows } });

async function toTheColourStep(settings: Record<string, unknown> = {}): Promise<{ e: Engine; palette: Locator; widget: Page; next: Locator; card: Locator }> {
  const e = await openEngine({ settings: { version: 1, ...settings } });
  const main = await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  const next = widget.locator(".ob-next");
  for (let i = 0; i < 4; i += 1) await next.click();
  await widget.getByText("Pick your colour").waitFor();
  return { e, palette: main.locator(".palette"), widget, next, card: widget.locator(".onboarding-card") };
}

test("first run, with the keyboard: the stored colour is chosen, a picked one is worn at once and by every window at the end, and colours per kind stay", async () => {
  const own = { dots: [{ h: 240, s: 0.75 }], intensity: 0.8, grain: 0.2 };
  const before: ColorPref = { ...defaultColor(), same: false, fills: { ...defaultColor().fills, windows: own, palette: own } };
  const { e, widget, next, card } = await toTheColourStep({ appearance: look(before) });
  const settings = await e.open("settings", "settings.html");
  const page = settings.locator("body");
  await becomes(card, "oklch(0.896 0.06 240)");
  await becomes(page, "oklch(0.896 0.06 240)");
  const circle = (name: string): Locator => widget.getByRole("button", { name, exact: true });
  expect(await circle("Sky").getAttribute("aria-pressed")).toBe("true");
  await tabTo(widget, "Coral");
  await widget.keyboard.press("Space");
  await becomes(card, CORAL_LIGHT);
  await widget.locator(".ob-back").click();
  await next.click();
  expect([await circle("Coral").getAttribute("aria-pressed"), await background(card)]).toEqual(["true", CORAL_LIGHT]);
  expect([stored(e).appearance?.color, await background(page)]).toEqual([before, "oklch(0.896 0.06 240)"]);

  for (let i = 0; i < 4; i += 1) await next.click();
  await becomes(page, CORAL_LIGHT);
  const saved = await waitFor("the colour saved by main", () => (Bun.deepEquals(stored(e).appearance?.color, before) ? undefined : stored(e).appearance));
  expect(saved).toEqual(look(inCoral(before)));
}, T);

interface FirstRun { fill: string; shadow: string; sides: number[]; inOrder: boolean; spare: number }
async function firstRun(): Promise<{ e: Engine; widget: Page; looksLike(step: number, wanted: (now: FirstRun) => boolean): Promise<true> }> {
  const e = await openEngine({ settings: { version: 1 } });
  await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  await widget.emulateMedia({ colorScheme: "light" });
  await widget.setViewportSize({ width: 496, height: 875 });
  const now = async (step: number): Promise<FirstRun | null> => {
    const page = await widget.evaluate<(Omit<FirstRun, "spare"> & { height: number }) | null>(`(() => {
      const card = document.querySelector('.onboarding-card[data-step="${step}"]');
      if (card === null) return null;
      const panel = card.querySelector(".ob-body");
      const [outer, inner, top, bottom] = [card, panel, card.querySelector(".ob-skip"), card.querySelector(".ob-next")].map((el) => el.getBoundingClientRect());
      return {
        fill: getComputedStyle(card).backgroundColor,
        shadow: getComputedStyle(panel).boxShadow,
        sides: [inner.left - outer.left, outer.right - inner.right],
        inOrder: outer.top <= top.top && top.bottom <= inner.top && inner.bottom <= bottom.top && bottom.bottom <= outer.bottom,
        height: outer.height,
      };
    })()`);
    const size = e.callsOf("plugin:window|set_size").findLast((call) => call.from === "widget")?.args as { value: { Logical: { height: number } } } | undefined;
    return page === null || size === undefined ? null : { ...page, spare: Math.abs(size.value.Logical.height - page.height) };
  };
  const looksLike = async (step: number, wanted: (now: FirstRun) => boolean): Promise<true> => {
    let last: FirstRun | null = null;
    return waitFor(`step ${step} as wanted`, async () => {
      last = await now(step);
      return (last !== null && wanted(last)) || undefined;
    }).catch((error: unknown) => { throw new Error(`step ${step} stayed ${JSON.stringify(last)}`, { cause: error }); });
  };
  return { e, widget, looksLike };
}

test("first run: every step is a Graphite window as high as its card, with the content on the sunken panel, Skip above it and the buttons below", async () => {
  const { widget, looksLike } = await firstRun();
  for (let step = 0; step < 8; step += 1) {
    await looksLike(step, (now) => now.fill === GRAPHITE_LIGHT && now.shadow.includes("inset") && Bun.deepEquals(now.sides, [12, 12]) && now.inOrder && now.spare < 1);
    if (step < 7) await widget.locator(".ob-next").click();
  }
}, T);

test("first run: the window follows the card when the inner panel is turned off", async () => {
  const { widget, looksLike } = await firstRun();
  await looksLike(0, (now) => now.shadow.includes("inset") && now.spare < 1);
  await send(widget, "appearance-pref", look({ ...defaultColor(), panel: { ...defaultColor().panel, kind: "off" } }));
  await looksLike(0, (now) => now.shadow === "none" && now.spare < 1);
}, T);

test("first run: Skip keeps a colour that was picked, and the palette wears it", async () => {
  const { e, palette, widget } = await toTheColourStep();
  await widget.getByRole("button", { name: "Coral", exact: true }).click();
  await widget.locator(".ob-skip").click();
  await becomes(palette, CORAL_LIGHT);
  await waitFor("the colour saved by main", () => Bun.deepEquals(stored(e).appearance?.color, inCoral(defaultColor())) || undefined);
}, T);

test("first run: Continue without a pick stores no colour and repaints nothing", async () => {
  const { e, next } = await toTheColourStep();
  for (let i = 0; i < 4; i += 1) await next.click();
  await waitFor("the other answers saved by main", () => stored(e).memory?.facts === "off" || undefined);
  expect(stored(e).appearance?.color ?? defaultColor()).toEqual(defaultColor());
  expect(e.callsOf("plugin:event|emit").map((call) => call.args["event"])).not.toContain("appearance-pref");
}, T);

test("first run: Mix my own fits the window on every screen, and a drag on the field mixes without moving the window", async () => {
  const { e, widget, next, card } = await toTheColourStep();
  const height = (): number => {
    const { value } = e.callsOf("plugin:window|set_size").findLast((call) => call.from === "widget")!.args as { value: { Logical: { height: number } } };
    return value.Logical.height;
  };
  const field = widget.locator(".wc-field");
  const grain = widget.getByRole("slider", { name: "Grain" });
  const inWindow = (at: Locator): Promise<boolean> =>
    at.evaluate((el, windowHeight) => {
      interface Node { contains(other: unknown): boolean; getBoundingClientRect(): { x: number; width: number; bottom: number } }
      const node = el as unknown as Node;
      const { x, width, bottom } = node.getBoundingClientRect();
      const { document } = globalThis as unknown as { document: { elementFromPoint(x: number, y: number): unknown } };
      return bottom <= windowHeight && node.contains(document.elementFromPoint(x + width / 2, bottom - 2));
    }, height());

  await widget.setViewportSize({ width: 520, height: 875 });
  await widget.getByRole("button", { name: "Mix my own" }).click();
  await settled(widget);
  await waitFor("the window as high as the card", async () => (await Promise.all([widget.locator(".ob-skip"), field, grain, next].map(inWindow))).every(Boolean) || undefined);

  const box = (await field.boundingBox())!;
  await widget.mouse.move(box.x + 60, box.y + 60);
  await widget.mouse.down();
  await widget.mouse.move(box.x + 60, box.y + 20, { steps: 4 });
  const seen = await background(card);
  await widget.mouse.move(box.x + 380, box.y + 20, { steps: 4 });
  await widget.mouse.up();
  await settled(widget);
  expect(await background(card)).not.toBe(seen);
  const dot = (await widget.getByRole("slider", { name: "Colour 1, use arrow keys" }).boundingBox())!;
  const now = (await field.boundingBox())!;
  expect(dot.x + dot.width / 2 - now.x).toBeGreaterThan(300);
  expect(e.callsOf("plugin:window|outer_position").filter((call) => call.from === "widget")).toEqual([]);

  await widget.setViewportSize({ width: 520, height: 560 });
  await widget.getByRole("button", { name: "Coral", exact: true }).click();
  await waitFor("Continue in the smaller window", async () => (height() <= 560 && (await inWindow(next))) || undefined);
  expect(await inWindow(grain)).toBe(false);
  await grain.scrollIntoViewIfNeeded();
  await grain.press("ArrowRight");
  await settled(widget);
  expect([await inWindow(grain), await inWindow(next)]).toEqual([true, true]);
}, T);

test("first run: a card that comes while a dot is moved by a held key leaves no unsaved colour behind", async () => {
  const { widget, palette } = await toTheColourStep();
  const main = palette.page();
  await widget.getByRole("button", { name: "Coral", exact: true }).click();
  await widget.getByRole("button", { name: "Mix my own" }).click();
  await widget.getByRole("slider", { name: "Colour 1, use arrow keys" }).focus();
  await widget.keyboard.down("ArrowRight");
  await send(main, "show-text", { content: "Hello from Engine" });
  await widget.getByText("Hello from Engine").waitFor();
  await widget.keyboard.up("ArrowRight");
  await send(main, "appearance-pref", look(defaultColor()));
  await settled(widget);
  const written = (page: Page): Promise<unknown> => page.evaluate("document.getElementById('window-look').textContent");
  expect(await written(widget)).toBe(await written(main));
}, T);

test("first run on a small screen: the language list opens where it can be seen, and the buttons stay in the window", async () => {
  const e = await openEngine({ settings: { version: 1 } });
  await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  await widget.setViewportSize({ width: 496, height: 420 });
  const next = widget.locator(".ob-next");
  await next.click();
  for (const l of ["uk", "de", "pl", "fr"]) {
    await widget.locator(".ob-add").click();
    await widget.locator(`.ob-addlang[data-language="${l}"]`).click();
  }
  await widget.locator(".ob-add").click();
  await settled(widget);
  const list = (await widget.locator(".ob-scrolls").boundingBox())!;
  const field = (await widget.locator(".ob-langsearch:focus").boundingBox())!;
  expect([field.y >= list.y, field.y + field.height <= list.y + list.height]).toEqual([true, true]);
  expect(await widget.locator(".ob-scrolls").evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
}, T);

interface Hit { closest(selector: string): unknown; matches(selector: string): boolean }
const at = (page: Page, x: number, y: number): Promise<"drags" | "page"> =>
  page.evaluate(([left, top]) => {
    const hit = (globalThis as unknown as { document: { elementFromPoint(x: number, y: number): Hit | null } }).document.elementFromPoint(left, top);
    return hit?.matches("[data-tauri-drag-region]") === true ? "drags" as const : "page" as const;
  }, [x, y] as const);
const titleBarCalls = (e: Engine): unknown[] => e.callsOf("set_page_under_title_bar").map(({ from, args }) => [from, args["under"]]);
const LIGHTS = { right: 80, bottom: 28 };

test("Settings and Memory reach under the title bar, in Graphite as in a colour: the window drags by the top and the lights cover nothing", async () => {
  const e = await openEngine();
  const settings = await e.open("settings", "settings.html");
  const memory = await e.open("memory", "memory.html");
  const first = { settings: settings.locator(".ds-side-item").first(), memory: memory.locator("#mem-title") };
  await settings.locator("#settings-root .card").first().waitFor({ state: "attached" });
  const tops = async (): Promise<number[]> => Promise.all(Object.values(first).map(async (el) => (await el.boundingBox())!.y));
  const overTheTop = async (): Promise<string[]> => Promise.all([at(settings, 100, 10), at(settings, 500, 10), at(memory, 40, 10), at(memory, 500, 10)]);
  await waitFor("both windows told", async () => (titleBarCalls(e).length === 2 ? true : undefined));
  expect(titleBarCalls(e).toSorted()).toEqual([["memory", true], ["settings", true]]);
  expect(await overTheTop()).toEqual(["drags", "drags", "drags", "drags"]);
  expect((await settings.getByPlaceholder("Find a setting").boundingBox())!.y).toBeGreaterThan(LIGHTS.bottom);
  for (const top of await tops()) expect(top).toBeGreaterThan(LIGHTS.bottom);
  expect(await at(settings, LIGHTS.right, LIGHTS.bottom)).toBe("drags");

  await settings.locator('[data-setting="advanced"]').getByRole("button").click();
  const control = settings.locator("#settings-root :is(button, select, input):visible").first();
  await control.evaluate((el) => {
    const node = el as unknown as { getBoundingClientRect(): { top: number }; closest(s: string): { scrollTop: number } };
    node.closest("main").scrollTop += node.getBoundingClientRect().top - 12;
  });
  const box = (await control.boundingBox())!;
  expect(box.y).toBeLessThan(LIGHTS.bottom);
  expect(await at(settings, box.x + box.width / 2, box.y + box.height / 2)).toBe("page");

  await settings.locator('.ds-side-item[data-id="general"]').click();
  const inGraphite = await tops();
  await send(settings, "appearance-pref", look(CORAL));
  await Promise.all([becomes(settings.locator("body"), CORAL_LIGHT), becomes(memory.locator("body"), CORAL_LIGHT)]);
  expect(await tops()).toEqual(inGraphite);
  expect(await overTheTop()).toEqual(["drags", "drags", "drags", "drags"]);
  expect(titleBarCalls(e)).toHaveLength(2);
}, T);

test("nothing fixed lies behind a scrolled page of Settings: WebKit then leaves strips of the page unpainted", async () => {
  const e = await openEngine();
  const settings = await e.open("settings", "settings.html");
  await settings.locator("#settings-root .card").first().waitFor({ state: "attached" });
  const fixed = await settings.locator("#settings-main *").evaluateAll((all) => all.flatMap((el) => {
    const { position, zIndex } = (globalThis as unknown as { getComputedStyle(e: unknown): { position: string; zIndex: string } }).getComputedStyle(el);
    return position === "fixed" || position === "sticky" ? [{ name: (el as unknown as { className: string }).className, behind: Number(zIndex) < 0 }] : [];
  }));
  expect(fixed).toContainEqual({ name: "ds-top-strip", behind: false });
  expect(fixed.filter(({ behind }) => behind)).toEqual([]);
  const underTheStrip = await settings.locator('#settings-main > *, #settings-root > *, [data-cards="status"] > *').evaluateAll((all) => all.flatMap((el) => {
    const { position, display } = (globalThis as unknown as { getComputedStyle(e: unknown): { position: string; display: string } }).getComputedStyle(el);
    return position === "static" && display !== "contents" ? [(el as unknown as { className: string }).className] : [];
  }));
  expect(underTheStrip).toEqual([]);
}, T);

test("where the scroll bar takes a column of its own, the coloured band of every tab stands the same way from both edges and nothing moves between tabs", async () => {
  const e = await openEngine();
  const settings = await e.open("settings", "settings.html");
  await settings.locator("#settings-root .card").first().waitFor({ state: "attached" });
  const page = settings.locator("#settings-main");
  const edges = async (tab: string, band: string): Promise<number[]> => {
    await settings.locator(`.ds-side-item[data-id="${tab}"]`).click();
    const [outer, inner, title] = await Promise.all([page.boundingBox(), settings.locator(band).first().boundingBox(), settings.locator("#settings-title").boundingBox()]);
    return [inner!.x - outer!.x, outer!.x + outer!.width - inner!.x - inner!.width, title!.x - outer!.x];
  };
  const bands = [["general", ".hotkey-stage"], ["look", ".lk-desk"], ["voice", ".v-stage"], ["models", ".ds-band"]] as const;
  await settings.locator("#settings-main[data-bar]").waitFor();
  const tooWide = (): Promise<number> => page.evaluate((n) => { const el = n as unknown as { scrollWidth: number; clientWidth: number }; return el.scrollWidth - el.clientWidth; });
  const bar = await page.evaluate((n) => { const el = n as unknown as { offsetWidth: number; clientWidth: number }; return el.offsetWidth - el.clientWidth; });
  for (const [tab, band] of bands) expect([tab, ...await edges(tab, band), await tooWide()]).toEqual([tab, 16, bar, 32, 0]);
  await settings.addStyleTag({ content: "#settings-main { scrollbar-width: none; }" });
  await settings.locator("#settings-main:not([data-bar])").waitFor();
  for (const [tab, band] of bands) expect([tab, ...await edges(tab, band)]).toEqual([tab, 0, 0, 32]);
}, T);
