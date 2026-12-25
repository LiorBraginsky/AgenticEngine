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

const MOUNT = `(code) => import(URL.createObjectURL(new Blob([code], { type: "text/javascript" }))).then(({ dropdown, row }) => {
  globalThis.changes = [];
  const options = (n) => Array.from({ length: n }, (_, i) => ({ value: "v" + i, label: "Option " + i, note: "Second line" }));
  globalThis.mount = ({ into = "main", at, n = 4, value = "v0", ...rest }) => {
    globalThis.host?.remove();
    globalThis.host = document.createElement("div");
    host.id = "sample";
    Object.assign(host.style, { position: "fixed", zIndex: "3", ...at });
    globalThis.dd = dropdown({ label: "Sample", value, groups: [{ options: options(n) }], onChange: (v) => changes.push(v), ...rest });
    host.append(dd.el);
    document.querySelector(into).append(host);
  };
  globalThis.mountRow = (opts, label) => {
    mount(opts);
    host.classList.add("ds");
    host.append(row({ label, control: dd.el }));
  };
  globalThis.redraw = (n, value) => {
    const old = host;
    globalThis.host = old.cloneNode(false);
    old.replaceWith(host);
    host.append(dd.el);
    dd.update([{ options: options(n) }], value);
  };
})`;

async function openSettings(initScripts: string[] = []): Promise<Page> {
  const e = (engine = await Engine.start({ initScripts: [ONBOARDED, ...initScripts] }));
  const page = await e.open("settings", "settings.html");
  await page.locator("#settings-root .card").first().waitFor({ state: "attached" });
  await settled(page);
  await page.evaluate(`(${MOUNT})(${JSON.stringify(await componentCode())})`);
  return page;
}

const mount = (page: Page, opts: Record<string, unknown>): Promise<void> => page.evaluate(`mount(${JSON.stringify(opts)})`);

interface Placed { side: string; left: number; right: number; top: number; bottom: number; gap: number; startsWith: boolean; endsWith: boolean; inside: boolean; scrolls: boolean; onTop: boolean; activeInView: boolean }
const placed = (page: Page): Promise<Placed> => page.evaluate(`(() => {
  const [t, p, l, a] = [".dd-trigger", ".dd-panel", ".dd-list", "[data-active]"].map((s) => host.querySelector(s).getBoundingClientRect());
  const panel = host.querySelector(".dd-panel"), list = host.querySelector(".dd-list");
  const near = (x, y) => Math.abs(x - y) <= 1;
  return {
    side: panel.dataset.side, left: p.left, right: p.right, top: p.top, bottom: p.bottom,
    gap: Math.round(panel.dataset.side === "up" ? t.top - p.bottom : p.top - t.bottom),
    startsWith: near(t.left, p.left), endsWith: near(t.right, p.right),
    inside: p.left >= 8 && p.top >= 8 && p.right <= innerWidth - 8 && p.bottom <= innerHeight - 8,
    scrolls: list.scrollHeight > list.clientHeight,
    onTop: [[p.left + 20, p.top + 12], [p.right - 20, p.bottom - 12]].every(([x, y]) => panel.contains(document.elementFromPoint(x, y))),
    activeInView: a.top >= l.top && a.bottom <= l.bottom,
  };
})()`);
const still = (page: Page): Promise<void> => page.evaluate("Promise.all(host.querySelector('.dd-panel').getAnimations({ subtree: true }).map((a) => a.finished)).then(() => undefined)");
async function openAt(page: Page, opts: Record<string, unknown>, key = "Enter"): Promise<Placed> {
  await mount(page, opts);
  await page.locator("#sample .dd-trigger").focus();
  await page.keyboard.press(key);
  await still(page);
  return placed(page);
}

for (const [name, scripts] of [["in the top layer", []], ["without the Popover API", [NO_POPOVER]]] as const) {
  test(`${name}: the list opens under the control, flips at the bottom, turns at the right edge and never leaves the window`, async () => {
    const page = await openSettings([...scripts]);
    expect(await page.evaluate("typeof document.body.showPopover")).toBe(scripts.length === 0 ? "function" : "undefined");
    const ok = { inside: true, onTop: true, activeInView: true, gap: 5 };
    expect(await openAt(page, { at: { left: "300px", top: "60px" } })).toMatchObject({ ...ok, side: "down", startsWith: true, scrolls: false });
    expect(await openAt(page, { at: { right: "20px", top: "60px" } })).toMatchObject({ ...ok, side: "down", endsWith: true });
    expect(await openAt(page, { at: { left: "300px", bottom: "20px" } })).toMatchObject({ ...ok, side: "up", startsWith: true });
    await page.setViewportSize({ width: 640, height: 480 });
    const small = await openAt(page, { at: { right: "0px", top: "260px" }, n: 40, value: "v30" });
    expect(small).toMatchObject({ ...ok, side: "up", scrolls: true });
    await page.keyboard.press("End");
    expect((await placed(page)).activeInView).toBe(true);
    await page.keyboard.press("Enter");
    expect(await page.evaluate("[changes, dd.value]")).toEqual([["v39"], "v39"]);
  }, T);
}

test("the open list follows its control when the page scrolls or the window shrinks, and closes when the control leaves", async () => {
  const page = await openSettings();
  await page.evaluate(`(() => {
    const box = document.createElement("div");
    box.id = "scroller";
    box.style.cssText = "position:fixed;left:300px;top:0;width:300px;height:100vh;overflow:auto";
    const tall = document.createElement("div");
    tall.style.height = "3000px";
    box.append(tall);
    document.querySelector("main").append(box);
  })()`);
  const before = await openAt(page, { into: "#scroller", at: { position: "absolute", top: "300px" } });
  await page.evaluate("document.getElementById('scroller').scrollTop = 100");
  await waitFor("the list to follow", async () => { const now = await placed(page); return (now.top === before.top - 100 && now.gap === 5) || undefined; });
  await page.setViewportSize({ width: 700, height: 320 });
  await waitFor("the list to fit the smaller window", async () => { const now = await placed(page); return now.inside && now.gap === 5 ? true : undefined; });
  await page.evaluate("document.getElementById('scroller').scrollTop = 1500");
  await page.locator("#sample .dd-panel").waitFor({ state: "hidden" });
  expect(await page.locator("#sample .dd-trigger").getAttribute("aria-expanded")).toBe("false");
}, T);

test("nothing behind the list shows through it, in light and in dark", async () => {
  const page = await openSettings();
  const colours: string[] = [];
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await openAt(page, { at: { left: "300px", top: "60px" } });
    const { colour, win } = await page.evaluate<{ colour: string; win: string }>(`(() => {
      const probe = document.createElement("i");
      probe.style.color = "var(--ds-win)";
      host.append(probe);
      const win = getComputedStyle(probe).color;
      probe.remove();
      return { colour: getComputedStyle(host.querySelector(".dd-panel")).backgroundColor, win };
    })()`);
    expect(colour).toBe(win);
    colours.push(colour);
    const at = await placed(page);
    const clip = { x: at.left + 10, y: at.top + 10, width: at.right - at.left - 20, height: at.bottom - at.top - 20 };
    const over = async (behind: string): Promise<string> => {
      await page.evaluate(`document.querySelector("main").style.background = "${behind}"`);
      return (await page.screenshot({ clip })).toString("base64");
    };
    expect(await over("rgb(255, 0, 0)") === await over("rgb(0, 0, 255)")).toBe(true);
  }
  expect(new Set(colours).size).toBe(2);
}, T);

const styles = (page: Page, into: string, selector: string): Promise<Record<string, string>> => page.evaluate(`(() => {
  const css = getComputedStyle(document.querySelector(${JSON.stringify(`${into} ${selector}`)}));
  return Object.fromEntries([...css].filter((name) => !name.startsWith("--")).map((name) => [name, css.getPropertyValue(name)]));
})()`);

test("the css Settings writes for bare buttons and fields does not reach it", async () => {
  const page = await openSettings();
  const parts = [".dd-trigger", ".dd-trigger .ds-icon", ".dd-panel", ".dd-search", ".dd-input", ".dd-list", ".dd-option", ".dd-label", ".dd-note", ".dd-none"];
  const looks = async (into: string): Promise<Record<string, string>[]> => {
    await openAt(page, { into, at: { left: "300px", top: "60px" }, search: true });
    const all: Record<string, string>[] = [];
    for (const part of parts) all.push(await styles(page, into, part));
    await mount(page, { into, at: { left: "300px", top: "60px" }, disabled: true });
    all.push(await styles(page, into, ".dd-trigger"));
    return all;
  };
  const free = await looks(".st-shell");
  expect(await looks("main")).toEqual(free);

  await mount(page, { at: { left: "300px", top: "60px" } });
  await page.locator("#sample .dd-trigger").hover();
  await page.mouse.down();
  expect(await styles(page, "main", ".dd-trigger")).toMatchObject({ filter: "none" });
  await page.mouse.up();
  await page.evaluate("(() => { const b = document.createElement('button'); b.id = 'bare'; b.textContent = 'x'; document.querySelector('main').append(b); })()");
  const [bare, ours] = [await styles(page, "main", "#bare"), await styles(page, "main", ".dd-trigger")];
  expect(ours["background-color"]).not.toBe(bare["background-color"]);
}, T);

test("with a real pointer: hover, click, drag and a click outside; a redraw of the page leaves the open list where it was", async () => {
  const page = await openSettings();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mount(page, { at: { left: "300px", top: "60px" }, n: 40 });
  const [trigger, panel] = [page.locator("#sample .dd-trigger"), page.locator("#sample .dd-panel")];
  const active = (): Promise<string | null> => page.locator("[data-active] .dd-label").textContent();
  await trigger.click();
  await page.locator("#sample .dd-option").nth(2).hover();
  expect(await active()).toBe("Option 2");
  await page.evaluate("redraw(30, 'v1')");
  expect([await panel.isVisible(), await active(), await page.evaluate("document.activeElement === host.querySelector('.dd-input')")]).toEqual([true, "Option 2", true]);
  expect(await placed(page)).toMatchObject({ gap: 5, inside: true, onTop: true });
  await page.locator("#sample .dd-option").nth(3).click();
  expect([await panel.isVisible(), await page.evaluate("dd.value")]).toEqual([false, "v3"]);

  const from = (await trigger.boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, (await page.locator("#sample .dd-option").nth(1).boundingBox())!.y + 10, { steps: 4 });
  await page.mouse.up();
  expect([await panel.isVisible(), await page.evaluate("dd.value")]).toEqual([false, "v1"]);

  await trigger.click();
  await page.mouse.click(from.x + 20, 630);
  expect([await panel.isVisible(), await page.evaluate("changes")]).toEqual([false, ["v3", "v1"]]);
  expect((await styles(page, "main", ".dd-tile"))["transition-duration"]).toBe("0s");
}, T);

const focused = (page: Page): Promise<string> => page.evaluate("document.activeElement.className || document.activeElement.localName");
const SEARCHED = { at: { left: "300px", top: "60px" }, n: 40 };

test("a window that loses focus and a control that scrolls away give the focus back to the control, a click outside does not", async () => {
  const page = await openSettings();
  const [trigger, panel] = [page.locator("#sample .dd-trigger"), page.locator("#sample .dd-panel")];
  await openAt(page, SEARCHED);
  expect(await focused(page)).toBe("dd-input");
  await page.evaluate("window.dispatchEvent(new Event('blur'))");
  expect([await panel.isVisible(), await focused(page)]).toEqual([false, "dd-trigger"]);

  await trigger.press("Enter");
  await page.evaluate("host.style.top = '-200px'; window.dispatchEvent(new Event('scroll'))");
  expect([await panel.isVisible(), await focused(page)]).toEqual([false, "dd-trigger"]);

  await openAt(page, SEARCHED);
  await page.evaluate("globalThis.returns = 0; host.querySelector('.dd-trigger').addEventListener('focus', () => { returns += 1; })");
  await page.mouse.click(320, 630);
  expect([await panel.isVisible(), await focused(page) === "dd-trigger", await page.evaluate("returns")]).toEqual([false, false, 0]);
}, T);

for (const n of [4, 40]) {
  test(`with ${n} options: the list closes when the page under it is switched, and when the focus goes elsewhere`, async () => {
    const page = await openSettings();
    await page.keyboard.press("Meta+1");
    const panel = page.locator("#sample .dd-panel");
    await page.evaluate("[...document.querySelectorAll('main .card')].find((c) => c.checkVisibility()).parentElement.id = 'shown'");
    await openAt(page, { ...SEARCHED, n, into: "#shown" });
    await page.keyboard.press("Meta+2");
    expect(await page.locator("#shown .dd-trigger").isVisible()).toBe(false);
    await waitFor("the list to close", async () => await page.locator("#sample .dd-trigger").getAttribute("aria-expanded") === "false" || undefined);
    await page.keyboard.press("Meta+1");
    expect([await page.locator("#sample .dd-trigger").isVisible(), await panel.isVisible()]).toEqual([true, false]);

    await page.locator("#sample .dd-trigger").press("Enter");
    expect(await panel.isVisible()).toBe(true);
    await page.keyboard.press("Meta+f");
    expect([await panel.isVisible(), await page.evaluate("document.activeElement.localName === 'input' && !host.contains(document.activeElement)")]).toEqual([false, true]);
  }, T);
}

for (const [name, scripts] of [["in the top layer", []], ["without the Popover API", [NO_POPOVER]]] as const) {
  test(`${name}: an open list that is moved works on, and one that is removed is closed and lets Escape through`, async () => {
    const page = await openSettings([...scripts]);
    const panel = page.locator("#sample .dd-panel");
    await openAt(page, { ...SEARCHED, value: "v30" });
    await page.evaluate("document.querySelector('.st-shell').append(host)");
    await still(page);
    expect([await panel.isVisible(), await focused(page)]).toEqual([true, "dd-input"]);
    expect(await placed(page)).toMatchObject({ gap: 5, inside: true, onTop: true, activeInView: true });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    expect([await panel.isVisible(), await page.evaluate("dd.value")]).toEqual([false, "v31"]);

    await page.locator("#sample .dd-trigger").press("Enter");
    await page.evaluate("globalThis.escapes = 0; window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) escapes += 1; }); host.remove()");
    await page.keyboard.press("Escape");
    expect(await page.evaluate("escapes")).toBe(1);
    await page.evaluate("document.querySelector('main').append(host)");
    expect([await panel.isVisible(), await page.locator("#sample .dd-trigger").getAttribute("aria-expanded")]).toEqual([false, "false"]);
  }, T);
}

for (const [name, scripts] of [["in the top layer", []], ["without the Popover API", [NO_POPOVER]]] as const) {
  test(`${name}: a redraw keeps the scroll of the open list, chooses nothing and does not fade it in again`, async () => {
    const page = await openSettings([...scripts]);
    const list = (): Promise<{ top: number; fades: number; open: boolean }> => page.evaluate("(() => { const p = host.querySelector('.dd-panel'); return { top: p.querySelector('.dd-list').scrollTop, fades: p.getAnimations().length, open: p.checkVisibility() }; })()");
    for (const again of ["redraw(40, 'v0')", "document.querySelector('.st-shell').append(host)", "host.remove(); dd.update([{ options: Array.from({ length: 40 }, (_, i) => ({ value: 'v' + i, label: 'Option ' + i, note: 'Second line' })) }], 'v0'); document.querySelector('main').append(host)"]) {
      await openAt(page, SEARCHED);
      await page.locator("#sample .dd-option").nth(16).scrollIntoViewIfNeeded();
      await page.locator("#sample .dd-option").nth(16).hover();
      await page.evaluate("host.querySelector('.dd-list').scrollTop += 7; new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
      const { top } = await list();
      expect(top).toBeGreaterThan(100);
      await page.mouse.down();
      await page.evaluate(`(() => { ${again}; })()`);
      expect(await list()).toEqual({ top, fades: 0, open: true });
      await page.mouse.up();
      expect([(await list()).open, await page.evaluate("changes"), await focused(page)]).toEqual([true, [], "dd-input"]);
      expect(await placed(page)).toMatchObject({ gap: 5, onTop: true });
    }
    await page.locator("#sample .dd-option").nth(16).click();
    expect(await page.evaluate("changes")).toEqual(["v16"]);
  }, T);

  test(`${name}: a list or a control without a box does not stay open`, async () => {
    const page = await openSettings([...scripts]);
    await page.evaluate("globalThis.escapes = 0; window.addEventListener('keydown', (e) => { if (e.key === 'Escape') escapes += 1; })");
    for (const hidden of ["host", "host.querySelector('.dd-trigger')", "host.querySelector('.dd-panel')"]) {
      await mount(page, SEARCHED);
      expect(await page.evaluate(`(() => { ${hidden}.style.display = "none"; dd.open(); return host.querySelector(".dd-trigger").getAttribute("aria-expanded"); })()`)).toBe("false");
      await page.keyboard.press("Escape");
    }
    expect(await page.evaluate("escapes")).toBe(3);
  }, T);
}

test("the list closes when its control is scrolled out of its own box, still inside the window", async () => {
  const page = await openSettings();
  await page.evaluate(`(() => {
    const box = document.createElement("div");
    box.id = "scroller";
    box.style.cssText = "position:fixed;left:300px;top:200px;width:300px;height:200px;overflow:auto";
    box.innerHTML = "<div style='height:3000px'></div>";
    document.querySelector("main").append(box);
  })()`);
  await openAt(page, { into: "#scroller", at: { position: "absolute", top: "100px" } });
  await page.evaluate("document.getElementById('scroller').scrollTop = 80");
  await waitFor("the list to follow", async () => (await placed(page)).gap === 5 || undefined);
  await page.evaluate("document.getElementById('scroller').scrollTop = 180");
  await page.locator("#sample .dd-panel").waitFor({ state: "hidden" });
  expect([(await page.locator("#sample .dd-trigger").boundingBox())!.y > 0, await focused(page)]).toEqual([true, "dd-trigger"]);
}, T);

test("a very long name stays inside its row, and right-to-left text keeps its order", async () => {
  const page = await openSettings();
  const label = "A very long model name ".repeat(8);
  await page.evaluate(`mountRow(${JSON.stringify({ at: { left: "300px", top: "60px", width: "380px" }, groups: [{ options: [{ value: "v0", label }] }] })}, "Model")`);
  const [row, trigger, name] = await page.evaluate<{ left: number; right: number; width: number }[]>("['.ds-row', '.dd-trigger', '.ds-row-label'].map((s) => host.querySelector(s).getBoundingClientRect().toJSON())");
  expect(trigger!.right).toBeLessThanOrEqual(row!.right);
  expect(trigger!.left).toBeGreaterThanOrEqual(name!.right);
  expect(name!.width).toBeGreaterThan(30);

  const text = "עברית (Hebrew)!";
  await openAt(page, { at: { left: "300px", top: "60px" }, groups: [{ options: [{ value: "v0", label: text, note: text, aside: text }, { value: "v1", label: "English" }] }] });
  const ends = await page.evaluate<Record<string, boolean>>(`Object.fromEntries([".dd-value", ".dd-label", ".dd-note", ".dd-aside"].map((s) => {
    const text = host.querySelector(s).firstChild;
    const at = (i) => { const r = document.createRange(); r.setStart(text, i); r.setEnd(text, i + 1); return r.getBoundingClientRect().left; };
    return [s, at(text.length - 1) < at(0)];
  }))`);
  expect(ends).toEqual({ ".dd-value": true, ".dd-label": true, ".dd-note": true, ".dd-aside": true });
  const [first, second] = await page.evaluate<number[]>("[...host.querySelectorAll('.dd-label')].map((l) => { const r = document.createRange(); r.selectNodeContents(l); return Math.round(r.getBoundingClientRect().left); })");
  expect(first).toBe(second!);
}, T);
