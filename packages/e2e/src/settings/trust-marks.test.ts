import { afterAll, afterEach, expect, test } from "bun:test";
import type { SettingsView } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, waitFor, type Engine } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";
import { fakeVoice, installed } from "./voice-fixture.js";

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

async function open(e: Engine, tab: string, size = { width: 960, height: 720 }): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize(size);
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByText(tab, { exact: true }).click();
  return s;
}

test("on Listens the row under the pointer is lit to its end, and presses wherever it is lit, but Delete only asks", async () => {
  const e = (engine = await startFull());
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const ears = catalog.voiceModels.filter((m) => m.stage === "stt" && m.sizeMb > 0 && !m.isDefault)[0]!;
  await fakeVoice(e, { states: { [ears.id]: installed(ears.sizeMb) } });
  const s = await open(e, "Models");
  await openInner(s, "listens");
  const row = s.locator(".v-pick:visible", { hasText: ears.label });
  const del = row.getByRole("button", { name: /^Delete/ });
  const lit = (): Promise<string[]> => row.evaluate((n) => [n, n.querySelector(".ds-press")!].map((x) => n.ownerDocument.defaultView!.getComputedStyle(x).backgroundImage === "none" ? "plain" : "lit"));
  expect(await lit()).toEqual(["plain", "plain"]);
  const [whole, end] = [(await row.boundingBox())!, (await del.boundingBox())!];
  await del.hover();
  expect(await lit()).toEqual(["lit", "plain"]);
  expect(whole.x + whole.width).toBeGreaterThanOrEqual(end.x + end.width);
  await del.click();
  await s.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  const press = row.locator(".ds-press");
  expect(await press.getAttribute("aria-pressed")).toBe("false");
  await s.mouse.click(end.x - 30, end.y + end.height / 2);
  await waitFor("the model chosen", async () => (await press.getAttribute("aria-pressed")) === "true" || undefined);
}, T);

test.each([[960, 720], [640, 480]])("at %i x %i the notice that a change is saved lies over the page and moves nothing, and goes with the page", async (width, height) => {
  const e = (engine = await startFull());
  const s = await open(e, "Look", { width, height });
  const notice = s.locator("[data-toast]");
  const main = s.locator("#settings-main");
  await main.locator('[data-setting="theme"] label', { hasText: "Light" }).scrollIntoViewIfNeeded();
  const places = (): Promise<unknown> => main.evaluate((n) => {
    const boxes = [n, ...n.querySelectorAll('.st-page[data-tab="look"] [data-setting]')].map((x) => { const b = x.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; });
    return { from: n.scrollTop, boxes };
  });
  const before = await places();
  await main.locator('[data-setting="theme"] label', { hasText: "Light" }).click();
  await notice.getByRole("button", { name: "Undo" }).hover();
  expect(await places()).toEqual(before);
  await s.locator("#settings-sidebar").getByText("Models", { exact: true }).click();
  await notice.waitFor({ state: "hidden" });
}, T);

test.each([["of one line", 0], ["of several lines", 150]])("the end of a page can be read above a notice %s, and does not move under the pointer when the notice is over", async (_, height) => {
  const e = (engine = await startFull());
  const s = await open(e, "General", { width: 640, height: 480 });
  await s.addStyleTag({ content: `[data-toast] { min-height: ${height}px; }` });
  const main = s.locator("#settings-main");
  const space = (): Promise<number> => main.evaluate((n) => Number.parseFloat(n.ownerDocument.defaultView!.getComputedStyle(n).paddingBottom));
  const usual = await space();
  await main.locator('[name="hotkey-voice"]').click();
  await s.keyboard.press("Alt+J");
  const notice = s.locator("[data-toast]");
  await notice.getByRole("button", { name: "Undo" }).waitFor();
  const reset = main.locator('[data-action="reset-start"]');
  await main.evaluate((n) => { n.scrollTop = n.scrollHeight; });
  const before = (await reset.boundingBox())!;
  expect(before.y + before.height).toBeLessThanOrEqual((await notice.boundingBox())!.y);
  await notice.waitFor({ state: "hidden", timeout: 20_000 });
  expect(await reset.boundingBox()).toEqual(before);
  await main.evaluate((n) => { n.scrollTop = 0; });
  await waitFor("the room given back", async () => (await space()) === usual || undefined);
  await main.locator('[name="hotkey-voice"]').click();
  await s.keyboard.press("Alt+K");
  await notice.getByRole("button", { name: "Undo" }).waitFor();
  await s.locator("#settings-sidebar").getByText("Models", { exact: true }).click();
  await notice.waitFor({ state: "hidden" });
  expect(await space()).toBe(usual);
}, T);

test("a field in use from the keyboard is not left under the notice", async () => {
  const e = (engine = await startFull());
  const s = await open(e, "Look", { width: 640, height: 480 });
  const main = s.locator("#settings-main");
  const toggle = main.getByRole("switch", { name: "Same colour everywhere" });
  await toggle.focus();
  await toggle.evaluate((n) => { const pane = n.closest("main")!; pane.scrollTop += n.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + 20; });
  await s.keyboard.press("Space");
  const notice = s.locator("[data-toast]");
  await notice.getByRole("button", { name: "Undo" }).waitFor();
  const at = (await toggle.boundingBox())!;
  expect(at.y + at.height).toBeLessThanOrEqual((await notice.boundingBox())!.y);
}, T);

test("with the notice open, Tab brings the next field above it, and a mouse press on a field in use scrolls nothing", async () => {
  const e = (engine = await startFull());
  const s = await open(e, "Look");
  const main = s.locator("#settings-main");
  const notice = s.locator("[data-toast]");
  const toggle = main.getByRole("switch", { name: "Same colour everywhere" });
  const low = (): Promise<number> => toggle.evaluate((n) => { const pane = n.closest("main")!; pane.scrollTop += n.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + 20; return pane.scrollTop; });
  await main.locator('[data-setting="theme"] label', { hasText: "Light" }).click();
  await notice.getByRole("button", { name: "Undo" }).waitFor();
  await low();
  for (let i = 0; i < 20 && !(await toggle.evaluate((n) => n === n.ownerDocument.activeElement)); i++) await s.keyboard.press("Tab");
  const at = (await toggle.boundingBox())!;
  expect(at.y + at.height).toBeLessThanOrEqual((await notice.boundingBox())!.y);
  await notice.waitFor({ state: "hidden", timeout: 20_000 });
  const from = await low();
  const spot = (await toggle.boundingBox())!;
  await s.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await notice.getByRole("button", { name: "Undo" }).waitFor();
  expect(await main.evaluate((n) => n.scrollTop)).toBe(from);
}, T);

test("a button of the model catalogue that grows under the pointer makes no sideways scroll", async () => {
  const e = (engine = await startFull());
  await e.context.route((u) => u.pathname === "/settings/model-catalog", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { results: [{ repo: "maker/tiny", publisher: "maker", downloads: 1200, licence: "mit" }] } }));
  const s = await open(e, "Models");
  await openInner(s, "get-models");
  await s.locator('[data-place="mac"]').click();
  await s.getByRole("button", { name: "Browse all models" }).click();
  await s.locator('[data-action="catalog-search"]:visible').click();
  await s.locator('[data-action="catalog-add"]:visible').hover();
  const list = s.locator(".em-results:visible");
  const grown = (): Promise<boolean> => s.locator('[data-action="catalog-add"]:visible').evaluate((n) => n.ownerDocument.defaultView!.getComputedStyle(n).scale === "1.02");
  await waitFor("the button grown", async () => (await grown()) || undefined);
  expect(await list.evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
}, T);
