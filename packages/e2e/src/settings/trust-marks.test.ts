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
  await del.hover();
  expect(await lit()).toEqual(["lit", "plain"]);
  const [whole, end] = [(await row.boundingBox())!, (await del.boundingBox())!];
  expect(whole.x + whole.width).toBeGreaterThanOrEqual(end.x + end.width);
  await del.click();
  await s.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  const press = row.locator(".ds-press");
  expect(await press.getAttribute("aria-pressed")).toBe("false");
  await s.mouse.click(end.x - 30, end.y + end.height / 2);
  await waitFor("the model chosen", async () => (await press.getAttribute("aria-pressed")) === "true" || undefined);
}, T);

test.each([[960, 720], [640, 480]])("at %i x %i the notice that a change is saved covers no control of General at any place, and goes with the page", async (width, height) => {
  const e = (engine = await startFull());
  const s = await open(e, "General", { width, height });
  const notice = s.locator("[data-toast]");
  const main = s.locator("#settings-main");
  await main.locator('[name="hotkey-voice"]').click();
  await s.keyboard.press("Alt+J");
  await notice.getByRole("button", { name: "Undo" }).hover();
  const under = (): Promise<number> => main.evaluate((n) => {
    const at = n.querySelector("[data-toast]")!.getBoundingClientRect();
    return n.getBoundingClientRect().bottom > at.top ? n.querySelectorAll(".st-page button, .st-page input").length : 0;
  });
  for (const share of [0, 0.5, 1]) {
    await main.evaluate((n, x) => { n.scrollTop = (n.scrollHeight - n.clientHeight) * x; }, share);
    expect({ share, under: await under() }).toEqual({ share, under: 0 });
  }
  const reset = await main.locator('[data-action="reset-start"]').boundingBox();
  const at = (await notice.boundingBox())!;
  expect([at.height > 0, reset!.y + reset!.height <= at.y]).toEqual([true, true]);
  await s.locator("#settings-sidebar").getByText("Models", { exact: true }).click();
  await notice.waitFor({ state: "hidden" });
  expect(await main.evaluate((n) => n.ownerDocument.defaultView!.getComputedStyle(n).marginBottom)).not.toMatch(/^[3-9]\d/);
}, T);

test("when the notice is over, a page scrolled to its end does not move under the pointer, and the next page has no gap", async () => {
  const e = (engine = await startFull());
  const s = await open(e, "General", { width: 640, height: 480 });
  const main = s.locator("#settings-main");
  await main.locator('[name="hotkey-voice"]').click();
  await s.keyboard.press("Alt+J");
  const notice = s.locator("[data-toast]");
  await notice.getByRole("button", { name: "Undo" }).waitFor();
  const reset = main.locator('[data-action="reset-start"]');
  await main.evaluate((n) => { n.scrollTop = n.scrollHeight; });
  const before = await reset.boundingBox();
  await notice.waitFor({ state: "hidden", timeout: 20_000 });
  expect(await reset.boundingBox()).toEqual(before);
  const gap = (): Promise<number> => main.evaluate((n) => Number.parseFloat(n.ownerDocument.defaultView!.getComputedStyle(n).marginBottom));
  expect(await gap()).toBeGreaterThan(30);
  await main.evaluate((n) => { n.scrollTop = 0; });
  await waitFor("the room given back", async () => (await gap()) <= 8 || undefined);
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
