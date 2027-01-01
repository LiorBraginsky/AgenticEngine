import { afterAll, afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, REPO_ROOT, settled, waitFor } from "./harness.js";

const T = 60_000;
const ONBOARDED = `for (const key of ["engine.ui.onboarded", "engine.ui.memory-asked"]) localStorage.setItem(key, "1")`;
const NO_POPOVER = "for (const name of ['showPopover', 'hidePopover', 'togglePopover', 'popover']) delete HTMLElement.prototype[name]";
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

async function componentCode(): Promise<string> {
  const { outputs } = await Bun.build({ entrypoints: [join(REPO_ROOT, "apps/overlay/src/ui/index.ts")], target: "browser", format: "esm" });
  const [code] = outputs;
  if (code === undefined) throw new Error("the design system did not build");
  return code.text();
}

const MOUNT = `(code) => import(URL.createObjectURL(new Blob([code], { type: "text/javascript" }))).then(({ tooltip, toggle, dropdown }) => {
  globalThis.mount = ({ at, points = 2, id = "sample" }) => {
    document.getElementById(id)?.remove();
    const row = document.createElement("label");
    row.id = id;
    row.className = "field";
    row.dataset.tipRow = "";
    Object.assign(row.style, { position: "fixed", zIndex: "3", width: "360px", left: "240px", background: "var(--ds-win)", ...at });
    const words = document.createElement("span");
    words.className = "field-text";
    const name = Object.assign(document.createElement("span"), { className: "field-label", id: id + "-name", textContent: "Summarise my days" });
    const hint = Object.assign(document.createElement("span"), { className: "hint", textContent: "Your AI reads your conversations" });
    words.append(tooltip(name, { about: "this", points: Array.from({ length: points }, (_, i) => ({ title: "Point " + i, text: "Words that explain one thing and take more than a single line of the panel." })) }), hint);
    const control = toggle({ checked: false });
    control.setAttribute("aria-labelledby", name.id);
    row.append(words, control);
    document.querySelector("main").append(row);
  };
  globalThis.mountList = () => {
    const list = dropdown({ label: "List", value: "a", groups: [{ options: [{ value: "a", label: "A" }] }], onChange: () => undefined }).el;
    list.id = "list";
    Object.assign(list.style, { position: "fixed", zIndex: "3", top: "500px", left: "240px" });
    document.querySelector("main").append(list);
  };
})`;

async function openSettings(initScripts: string[] = []): Promise<Page> {
  const e = (engine = await Engine.start({ initScripts: [ONBOARDED, ...initScripts] }));
  const page = await e.open("settings", "settings.html");
  await page.locator("#settings-root .card").first().waitFor({ state: "attached" });
  await settled(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(`(${MOUNT})(${JSON.stringify(await componentCode())})`);
  return page;
}

const mount = (page: Page, opts: Record<string, unknown>): Promise<void> => page.evaluate(`mount(${JSON.stringify(opts)})`);
const partsOf = (page: Page, id = "sample") => ({ row: page.locator(`#${id}`), sign: page.locator(`#${id} .ds-tip-sign`), panel: page.locator(`#${id} [role=tooltip]`), toggle: page.locator(`#${id} [role=switch]`) });
const opacity = (page: Page): Promise<string> => page.evaluate("getComputedStyle(document.querySelector('#sample .ds-tip-sign')).opacity");

interface Placed { side: string; gap: number; inside: boolean; onTop: boolean; scrolls: boolean }
const placed = (page: Page): Promise<Placed> => page.evaluate(`(() => {
  const panel = document.querySelector("#sample [role=tooltip]");
  const [p, text, sign] = [panel, document.querySelector("#sample .field-text"), document.querySelector("#sample .ds-tip-sign")].map((n) => n.getBoundingClientRect());
  const up = panel.dataset.side === "up";
  return {
    side: panel.dataset.side, gap: Math.round(up ? sign.top - p.bottom : p.top - text.bottom),
    inside: p.left >= 12 && p.top >= 12 && p.right <= innerWidth - 12 && p.bottom <= innerHeight - 12,
    onTop: [[p.left + 20, p.top + 8], [p.right - 20, p.bottom - 8]].every(([x, y]) => panel.contains(document.elementFromPoint(x, y))),
    scrolls: panel.scrollHeight > panel.clientHeight,
  };
})()`);

for (const [name, scripts] of [["in the top layer", []], ["without the Popover API", [NO_POPOVER]]] as const) {
  test(`${name}: it opens under the row, flips at the bottom and never leaves the window`, async () => {
    const page = await openSettings([...scripts]);
    const { sign, panel } = partsOf(page);
    const ok = { inside: true, onTop: true, gap: 8, scrolls: false };
    await mount(page, { at: { top: "60px" } });
    await sign.click();
    expect(await placed(page)).toEqual({ ...ok, side: "down" });
    await mount(page, { at: { bottom: "10px" } });
    await sign.click();
    expect(await placed(page)).toEqual({ ...ok, side: "up" });
    await page.setViewportSize({ width: 640, height: 480 });
    await mount(page, { at: { top: "200px", left: "270px" }, points: 6 });
    await sign.click();
    expect(await placed(page)).toEqual({ ...ok, side: "down", scrolls: true });
    await sign.focus();
    await page.keyboard.press("ArrowDown");
    expect(await panel.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  }, T);
}

test("the sign shows when the row is pointed at, opens without a press, and lets the pointer move onto the explanation", async () => {
  const page = await openSettings();
  const { row, sign, panel, toggle } = partsOf(page);
  await mount(page, { at: { top: "60px" } });
  await page.mouse.move(700, 600);
  expect(await opacity(page)).toBe("0");
  await toggle.hover();
  expect(await opacity(page)).toBe("0.75");
  expect(await panel.isVisible()).toBe(false);
  await sign.hover();
  await panel.waitFor({ state: "visible" });
  await panel.hover();
  await panel.click();
  expect(await toggle.isChecked()).toBe(false);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await row.locator(".hint").click();
  expect([await toggle.isChecked(), await panel.isVisible()]).toEqual([true, false]);
  await sign.hover();
  await panel.waitFor({ state: "visible" });
  await page.mouse.move(700, 600, { steps: 5 });
  await panel.waitFor({ state: "hidden" });
}, T);

test("a press pins it without touching the switch of the row, and the next one opened takes its place", async () => {
  const page = await openSettings();
  const { sign, panel, toggle } = partsOf(page);
  await mount(page, { at: { top: "60px" } });
  await mount(page, { at: { top: "420px" }, id: "other" });
  await sign.click();
  expect([await panel.isVisible(), await toggle.isChecked()]).toEqual([true, false]);
  const other = partsOf(page, "other");
  await other.sign.hover();
  await other.panel.waitFor({ state: "visible" });
  await panel.waitFor({ state: "hidden" });
  await sign.click();
  await page.locator("#sample").evaluate((node) => node.remove());
  await other.sign.click();
  await other.panel.waitFor({ state: "visible" });
  await page.mouse.click(700, 600);
  await other.panel.waitFor({ state: "hidden" });
}, T);

test("with the keyboard: Tab to the sign shows it, Esc closes it, and leaving closes it", async () => {
  const page = await openSettings();
  const { sign, panel, toggle } = partsOf(page);
  await mount(page, { at: { top: "60px" } });
  await toggle.focus();
  await page.keyboard.press("Shift+Tab");
  await panel.waitFor({ state: "visible" });
  expect([await opacity(page), await sign.getAttribute("aria-expanded")]).toEqual(["1", "true"]);
  await page.keyboard.press("Escape");
  expect([await panel.isVisible(), await sign.evaluate((node) => node.matches(":focus"))]).toEqual([false, true]);
  await page.keyboard.press("Enter");
  expect(await panel.isVisible()).toBe(true);
  await page.keyboard.press("Enter");
  expect(await panel.isVisible()).toBe(false);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await panel.waitFor({ state: "visible" });
  await page.keyboard.press("Tab");
  await panel.waitFor({ state: "hidden" });
}, T);

test("the words are readable on the panel in light and in dark", async () => {
  const page = await openSettings();
  const { sign } = partsOf(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await mount(page, { at: { top: "60px" } });
    await sign.click();
    const contrast = await page.evaluate<number>(`(() => {
      const panel = getComputedStyle(document.querySelector("#sample [role=tooltip]"));
      const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const light = (colour) => {
        pen.fillStyle = colour;
        pen.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...pen.getImageData(0, 0, 1, 1).data].map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [a, b] = [light(panel.backgroundColor), light(panel.color)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    })()`);
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  }
}, T);

test("a page that goes out of sight takes its explanation along", async () => {
  const page = await openSettings();
  const { row, sign, panel } = partsOf(page);
  await mount(page, { at: { top: "60px" } });
  await sign.click();
  await row.evaluate((node) => { node.style.display = "none"; });
  await waitFor("the explanation to close", async () => (await sign.getAttribute("aria-expanded")) === "false" || undefined);
  await row.evaluate((node) => { node.style.display = ""; });
  expect(await panel.isVisible()).toBe(false);
}, T);

test("a redraw keeps the place read so far and the panel on top", async () => {
  const page = await openSettings();
  const { row, sign, panel } = partsOf(page);
  await page.setViewportSize({ width: 640, height: 480 });
  await mount(page, { at: { top: "200px" }, points: 6 });
  await sign.click();
  await panel.evaluate((node) => { node.scrollTop = 40; });
  await row.evaluate((node) => { node.parentElement?.append(node); });
  await waitFor("the panel on top again", async () => (await panel.evaluate((node) => node.matches(":popover-open"))) || undefined);
  await panel.evaluate((node) => { node.scrollTop = 40; });
  await page.evaluate("document.querySelector('main').append(Object.assign(document.createElement('i'), { id: 'saved' })); new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))");
  expect(await panel.evaluate((node) => node.scrollTop)).toBe(40);
}, T);

test("Esc closes an open list first and the pinned explanation second", async () => {
  const page = await openSettings();
  const { sign, panel } = partsOf(page);
  await mount(page, { at: { top: "60px" } });
  await page.evaluate("mountList()");
  await sign.click();
  const trigger = page.locator("#list .dd-trigger");
  await trigger.focus();
  await page.keyboard.press("Enter");
  expect([await trigger.getAttribute("aria-expanded"), await panel.isVisible()]).toEqual(["true", true]);
  await page.keyboard.press("Escape");
  expect([await trigger.getAttribute("aria-expanded"), await panel.isVisible()]).toEqual(["false", true]);
  await page.keyboard.press("Escape");
  expect(await panel.isVisible()).toBe(false);
}, T);

test("after Esc it stays closed when the row is drawn anew under the pointer and gets the focus back", async () => {
  const page = await openSettings();
  const { sign, panel } = partsOf(page);
  const redraw = async (): Promise<void> => {
    await mount(page, { at: { top: "60px" } });
    await page.locator('#sample [name="about this"]').focus();
    const shown = panel.waitFor({ state: "visible", timeout: 600 }).then(() => true, () => false);
    expect(await shown).toBe(false);
  };
  await mount(page, { at: { top: "60px" } });
  await sign.click();
  await page.keyboard.press("Escape");
  await redraw();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await redraw();
  await page.mouse.move(700, 600);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await sign.hover();
  await panel.waitFor({ state: "visible" });
}, T);
