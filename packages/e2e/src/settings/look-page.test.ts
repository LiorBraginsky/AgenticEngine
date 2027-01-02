import { afterAll, afterEach, expect, test } from "bun:test";
import { defaultColor, type AppearancePref } from "@agentic/contracts";
import type { Locator, Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";

const T = 60_000;
const FRAMES = 60;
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

const fill = (h: number) => ({ dots: [{ h, s: 0.85 }], intensity: 0.8, grain: 0.2 });
const LOOK: AppearancePref = { theme: "light", pill: { position: "top-right", custom: null, style: "captions" }, color: defaultColor() };

const COUNT = `(() => {
  window.__frames = 0;
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (...args) { window.__frames++; return draw.apply(this, args); };
})();`;

async function openLook(appearance: AppearancePref, more: Record<string, unknown> = {}): Promise<Page> {
  const e = (engine = await Engine.start({ initScripts: [COUNT], settings: { version: 1, appearance, ...more } }));
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 960, height: 720 });
  await s.getByText("Engine connected").waitFor();
  await s.locator('.ds-side-item[data-id="look"]').click();
  await s.locator(".lk-desk").waitFor();
  return s;
}

const css = (at: Locator, name: string): Promise<string> =>
  at.evaluate((el, property) => (globalThis as unknown as { getComputedStyle(e: unknown): { getPropertyValue(n: string): string } }).getComputedStyle(el).getPropertyValue(property), name);
const frames = (s: Page): Promise<number> => s.evaluate("window.__frames");
const screenFrames = (s: Page): Promise<void> => s.evaluate(`new Promise((done) => { let left = ${FRAMES}; const next = () => { if (left-- > 0) requestAnimationFrame(next); else done(); }; next(); })`);
const saved = (e: Engine): AppearancePref => (JSON.parse(e.readData("settings.json") ?? "{}") as { appearance: AppearancePref }).appearance;
const refuseSaves = (s: Page): Promise<unknown> => s.route((u) => u.pathname === "/settings", (route) => (route.request().method() === "PUT" ? route.abort() : route.fallback()));

test("the preview shows every choice of the page before anything is saved, and nothing under it moves", async () => {
  const s = await openLook(LOOK);
  const [pill, palette, heading] = [s.locator("#voice-pill"), s.locator(".lk-palette"), s.getByRole("heading", { name: "Orb and voice pill" })];
  await refuseSaves(s);
  const below = (): Promise<number> => waitFor("the section under the colours", async () => {
    const [head, desk] = [await heading.boundingBox(), await s.locator(".lk-desk").boundingBox()];
    return head && desk ? head.y - desk.y : undefined;
  });
  const distance = await below();
  const pick = (name: string): Promise<void> => s.locator("label", { has: s.getByRole("radio", { name, exact: true }) }).click();
  const light = await css(pill, "background-color");

  await pick("Dark");
  expect(await css(pill, "background-color")).not.toBe(light);
  await s.getByRole("button", { name: "Coral", exact: true }).click();
  expect([await css(pill, "background-color"), await css(palette, "background-color")]).toEqual(["oklch(0.372 0.085 35)", "oklch(0.372 0.085 35)"]);
  const sheet = palette.locator(".pl-body");
  const glass = await css(sheet, "background-image");
  expect(glass).toContain("linear-gradient");
  await pick("Solid");
  expect([await css(sheet, "background-image"), await css(sheet, "background-color")]).toEqual(["none", "rgb(31, 31, 30)"]);
  await pick("Off");
  expect(await css(sheet, "background-color")).toBe("rgba(0, 0, 0, 0)");
  await s.getByRole("switch", { name: "Same colour everywhere" }).click();
  await pick("Voice pill");
  await s.getByRole("button", { name: "Sky", exact: true }).click();
  expect([await css(pill, "background-color"), await css(palette, "background-color")]).toEqual(["oklch(0.372 0.075 240)", "oklch(0.372 0.085 35)"]);

  const [orb, asked] = [pill.locator(".presence-visual"), pill.getByText("What’s tomorrow?")];
  expect([await orb.isVisible(), await asked.isVisible()]).toEqual([true, true]);
  await s.getByRole("button", { name: "How Engine appears" }).click();
  await pick("Voice only");
  await s.locator("#settings-back").click();
  expect([await orb.isVisible(), await asked.isVisible(), await pill.getByText("Two meetings").isVisible()]).toEqual([false, true, true]);
  expect(await s.getByText("One line").count()).toBe(0);
  expect([saved(engine!), await below()]).toEqual([LOOK, distance]);
}, T);

test("in the smallest window every kind of window can be pressed", async () => {
  const s = await openLook({ ...LOOK, color: { ...defaultColor(), same: false } });
  await s.setViewportSize({ width: 640, height: 480 });
  const [kinds, same] = [await s.locator(".wc-kinds").boundingBox(), await s.getByRole("switch", { name: "Same colour everywhere" }).boundingBox()];
  expect(kinds!.x + kinds!.width).toBeLessThanOrEqual(same!.x);
}, T);

test("a window that kept the plain colour looks plain in the preview, though Settings itself is coloured", async () => {
  const plain = await openLook(LOOK);
  const seen = async (s: Page): Promise<string[]> => [await css(s.locator("#voice-pill"), "background-color"), await css(s.locator("#voice-pill"), "color"), await css(s.locator(".lk-palette .pl-search"), "color")];
  const today = await seen(plain);
  await engine!.stop();
  const base = defaultColor();
  const s = await openLook({ ...LOOK, color: { ...base, same: false, fills: { ...base.fills, windows: fill(35) } } });
  expect(await css(s.locator("body"), "background-color")).toBe("oklch(0.896 0.068 35)");
  expect(await seen(s)).toEqual(today);
}, 2 * T);

test("the places are reached with the keyboard: Space moves the pill there, saves that place alone and keeps the focus", async () => {
  const s = await openLook({ ...LOOK, pill: { position: "custom", custom: { x: 0.2, y: 0.45 }, style: "compact" } });
  await s.emulateMedia({ reducedMotion: "reduce" });
  const places = s.getByRole("group", { name: "Voice pill position" });
  const desk = (await places.boundingBox())!;
  const at = async (): Promise<{ x: number; y: number; width: number; height: number }> => (await s.locator("#voice-pill").boundingBox())!;
  const dragged = await at();
  expect([Math.round(dragged.x - desk.x), Math.round(dragged.y - desk.y)]).toEqual([Math.round(0.2 * (desk.width - dragged.width)), Math.round(0.45 * (desk.height - dragged.height))]);
  expect(await places.getByRole("button", { pressed: true }).count()).toBe(0);

  await s.keyboard.press("Control+2");
  const spot = places.getByRole("button", { name: "Bottom left" });
  for (let presses = 0; !(await spot.evaluate((n) => n === n.ownerDocument.activeElement)); presses += 1) {
    if (presses > 30) throw new Error("Tab never reached the place");
    await s.keyboard.press("Tab");
  }
  await s.keyboard.press("Space");
  await waitFor("the place saved", () => saved(engine!).pill.position === "bottom-left" || undefined);
  expect(saved(engine!)).toEqual({ ...LOOK, pill: { position: "bottom-left", custom: { x: 0.2, y: 0.45 }, style: "compact" } });
  expect(await at()).toEqual((await spot.boundingBox())!);
  expect([await spot.getAttribute("aria-pressed"), await spot.evaluate((n) => n === n.ownerDocument.activeElement)]).toEqual(["true", true]);
}, T);

test("the orb of the preview draws only while the page is on screen, and stays the same orb under reduced motion", async () => {
  const s = await openLook(LOOK);
  const moving = async (): Promise<void> => {
    const from = await frames(s);
    await waitFor("the orb drawing", async () => (await frames(s)) > from + 3 || undefined);
  };
  const still = async (): Promise<number> => {
    const from = await frames(s);
    await screenFrames(s);
    return (await frames(s)) - from;
  };
  await moving();
  await s.locator('.ds-side-item[data-id="general"]').click();
  expect(await still()).toBe(0);
  await s.locator('.ds-side-item[data-id="look"]').click();
  await moving();
  await s.locator("#settings-main").evaluate((n) => { n.scrollTop = n.scrollHeight; });
  await s.setViewportSize({ width: 960, height: 480 });
  await waitFor("no orb drawing off screen", async () => (await still()) === 0 || undefined);
  await s.locator("#settings-main").evaluate((n) => { n.scrollTop = 0; });
  await moving();
  await s.emulateMedia({ reducedMotion: "reduce" });
  await moving();
  expect([await s.locator("#voice-pill .presence-orb.has-gl canvas").isVisible(), await s.locator("#voice-pill .presence-orb-still").isVisible()]).toEqual([true, false]);
  await s.locator('.ds-side-item[data-id="general"]').click();
  await waitFor("no orb drawing off screen under reduced motion", async () => (await still()) === 0 || undefined);
}, T);

test("a character picked on its page is saved and comes alive there and in the floating window, one at a time", async () => {
  const s = await openLook(LOOK);
  const orb = await engine!.open("orb", "orb.html");
  const look = (): unknown => (JSON.parse(engine!.readData("settings.json") ?? "{}") as { presence?: unknown }).presence;
  await s.getByRole("button", { name: "How Engine appears" }).click();
  const pictures = new Set<string>();
  for (const [name, character] of [["Forest spirit", "spirit"], ["Chibi", "chibi"], ["Pixel mage", "mage"]] as const) {
    await s.locator("label", { has: s.getByRole("radio", { name, exact: true }) }).click();
    await s.locator(".lk-stage .has-gl canvas").waitFor();
    expect(await s.locator(".lk-stage canvas").count()).toBe(1);
    await waitFor(`${character} saved`, () => Bun.deepEquals(look(), { mode: "orb", character }) || undefined);
    await orb.evaluate((c) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("presence-pref", { mode: "orb", character: c }), character);
    await orb.locator(".has-gl canvas").waitFor();
    await waitFor(`${character} in the floating window`, async () => {
      const src = await orb.locator(".presence-character-still").getAttribute("src");
      const isNew = src !== null && !pictures.has(src);
      if (isNew) pictures.add(src);
      return isNew || undefined;
    });
  }
  await s.locator("#settings-back").click();
  await s.locator(".ds-press-sub", { hasText: "Pixel mage" }).waitFor();
  await waitFor("the row to take the focus back", async () => (await s.evaluate("document.activeElement?.closest('[data-setting]')?.dataset.setting")) === "presence" || undefined);
  expect(await s.locator(".lk-stage canvas").count()).toBe(0);
}, T);

test("the page of looks fits every width of the window", async () => {
  const s = await openLook(LOOK);
  await s.getByRole("button", { name: "How Engine appears" }).click();
  await s.locator(".lk-stage .has-gl canvas").waitFor();
  for (const font of ["", "DejaVu Sans, Verdana, sans-serif"]) for (const width of [640, 761, 840, 921, 960]) {
    await s.evaluate(`document.documentElement.style.setProperty("--ds-font", ${JSON.stringify(font)})`);
    await s.setViewportSize({ width, height: 720 });
    const [list, states, room] = [await s.getByRole("radiogroup", { name: "How Engine appears" }).boundingBox(), await s.getByRole("radiogroup", { name: "Show it" }).boundingBox(), await s.locator(".lk-show").boundingBox()];
    expect({ font, width, fits: states!.x >= room!.x && states!.x + states!.width <= room!.x + room!.width }).toEqual({ font, width, fits: true });
    expect({ font, width, apart: states!.x >= list!.x + list!.width || states!.y + states!.height <= list!.y }).toEqual({ font, width, apart: true });
  }
}, T);
