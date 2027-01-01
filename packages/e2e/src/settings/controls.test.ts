import { afterAll, afterEach, expect, test } from "bun:test";
import { defaultColor, type AppearancePref } from "@agentic/contracts";
import type { Locator, Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { openInner, startFull } from "./full-settings.js";
import { CLOUD_SERVICES, fakeVoice } from "./voice-fixture.js";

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

const coral = { dots: [{ h: 35, s: 0.85 }], intensity: 0.8, grain: 0.2 };
const pref = (theme: "light" | "dark", color = defaultColor()): AppearancePref => ({ theme, pill: { position: "top-right", custom: null, style: "captions" }, color });
const LOOKS: Readonly<Record<string, AppearancePref>> = {
  light: pref("light"),
  dark: pref("dark"),
  "a strong colour": pref("light", { ...defaultColor(), fills: { windows: coral, palette: coral, pill: coral, cards: coral } }),
  "a strong colour in the dark": pref("dark", { ...defaultColor(), fills: { windows: coral, palette: coral, pill: coral, cards: coral } }),
};

interface Look { fill: string; layer: string; line: string; opacity: string }
const lookOf = (at: Locator): Promise<Look> => at.evaluate((el) => {
  const css = (globalThis as unknown as { getComputedStyle(e: unknown): Record<string, string> }).getComputedStyle(el);
  return { fill: css["backgroundColor"]!, layer: css["backgroundImage"]!, line: css["textDecorationLine"]!, opacity: css["opacity"]! };
});
const away = (s: Page): Promise<void> => s.mouse.move(1, 1);

async function openPage(e: Engine, id: string): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 960, height: 900 });
  await s.getByText("Engine connected").waitFor();
  await s.locator(`#settings-sidebar .ds-side-item[data-id="${id}"]`).click();
  return s;
}

async function openMac(s: Page): Promise<void> {
  const mac = s.locator('[data-service="On this Mac"]:visible');
  await mac.getByText("Downloaded models take").waitFor();
  await mac.click();
  await s.locator('#installed-models-root [data-action="more-think"]').click();
}

for (const [name, appearance] of Object.entries(LOOKS)) {
  test(`a button in Settings answers the pointer with the quiet tone of the window: ${name}`, async () => {
    const e = (engine = await startFull({ appearance }));
    const s = await openPage(e, "models");
    const tone = await s.locator(".st-shell").evaluate((el) => {
      const page = globalThis as unknown as { document: { createElement(tag: string): { style: { color: string }; remove(): void } }; getComputedStyle(e: unknown): { color: string } };
      const probe = page.document.createElement("i");
      probe.style.color = "var(--ds-sel)";
      (el as unknown as { append(n: unknown): void }).append(probe);
      const { color } = page.getComputedStyle(probe);
      probe.remove();
      return color;
    });
    const quiet = { studio: '[data-action="change-key"]', "On this Mac": '.mm-add [data-action="engine-download"]' };
    for (const [service, button] of Object.entries(quiet)) {
      await s.locator('#settings-sidebar .ds-side-item[data-id="models"]').click();
      if (service === "studio") {
        await s.locator('[data-service="studio"]:visible').click();
        await s.getByText("What studio does for you").waitFor();
      } else await openMac(s);
      const at = s.locator(button).first();
      await at.waitFor();
      await away(s);
      const rest = await lookOf(at);
      expect(rest.layer).toBe("none");
      await at.hover();
      expect(await lookOf(at)).toEqual({ ...rest, layer: `linear-gradient(${tone}, ${tone})` });
    }
  }, T);
}

test("a button that is only words gets a line under the pointer, on every page alike", async () => {
  const e = (engine = await startFull());
  const s = await openPage(e, "models");
  for (const name of ["Connect a service", "Get more", "Browse all models"]) {
    if (name === "Get more") await s.locator('[data-service="On this Mac"]:visible').click();
    if (name === "Browse all models") {
      await s.locator('#settings-sidebar .ds-side-item[data-id="models"]').click();
      await openInner(s, "get-models");
    }
    const at = s.locator("#settings-main button:visible", { hasText: new RegExp(`^${name}$`) }).first();
    await away(s);
    expect({ name, line: (await lookOf(at)).line }).toEqual({ name, line: "none" });
    await at.hover();
    expect({ name, line: (await lookOf(at)).line }).toEqual({ name, line: "underline" });
  }
  await s.locator('#settings-sidebar .ds-side-item[data-id="look"]').click();
  await s.getByRole("button", { name: "Mix your own" }).hover();
  expect((await lookOf(s.getByRole("button", { name: "Mix your own" }))).line).toBe("underline");
}, T);

test("Delete of a voice model in a dark window stands on the window itself, like every red button, and gets half the tone under the pointer so the red stays readable", async () => {
  const e = (engine = await startFull({ appearance: LOOKS["dark"] }));
  const s = await openPage(e, "voice");
  await s.locator('[name="all-voice-models"]').click();
  const at = s.getByRole("button", { name: /^Delete/ }).first();
  await at.waitFor();
  await away(s);
  expect((await lookOf(at)).fill).toBe("rgba(0, 0, 0, 0)");
  await at.hover();
  expect((await lookOf(at)).layer).toMatch(/^linear-gradient\(color\(srgb 1 1 1 \/ 0\.06\d*\), color\(srgb 1 1 1 \/ 0\.06\d*\)\)$/);
}, T);

test("a Listen button without a sample looks switched off and does not answer the pointer", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openPage(e, "voice");
  await s.locator(".v-setup label", { hasText: "Easy" }).click();
  const at = s.locator(".v-only-voice button").first();
  await at.click();
  await waitFor("the answer without a sample", async () => ((await at.getAttribute("aria-disabled")) === "true" ? true : undefined));
  await at.hover();
  expect(await lookOf(at)).toMatchObject({ opacity: "0.45", layer: "none" });
}, T);

test("the first run keeps its own buttons: nothing changes under the pointer", async () => {
  const e = (engine = await Engine.start());
  await e.open("main", "index.html");
  const w = await e.open("widget", "widget.html");
  for (let i = 0; i < 2; i += 1) await w.locator(".ob-next").click();
  await w.locator('.ob-prov[data-choice="local"]').click();
  await w.locator(".ob-next").click();
  for (const at of [w.locator('.ob-flow [data-action="recheck"]'), w.locator(".ob-back")]) {
    await at.waitFor();
    await away(w);
    const rest = await lookOf(at);
    await at.hover();
    expect({ ...(await lookOf(at)), layer: "" }).toEqual({ ...rest, layer: "" });
    expect((await lookOf(at)).layer).toMatch(/^none$|^linear-gradient\(rgba\(0, 0, 0, 0\), rgba\(0, 0, 0, 0\)\)$/);
  }
}, T);
