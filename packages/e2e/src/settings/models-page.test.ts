import { afterAll, afterEach, expect, test } from "bun:test";
import type { SettingsView } from "@agentic/contracts";
import type { Page, Route } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { startFull } from "./full-settings.js";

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

async function modelsPage(e: Engine): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 720, height: 520 });
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByText("Models", { exact: true }).click();
  await s.locator("#models-disk-root").waitFor();
  return s;
}

test("the band on top follows one click on another model, and the disk line at the end leads to the list", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  const band = s.locator("#answers-now-root [role=status] p");
  expect(await band.allInnerTexts()).toEqual(["House model", "Answers you now. studio, with your API key."]);
  const other = s.getByRole("radio").nth(1);
  const name = await other.locator(".ml-name").innerText();
  await other.click();
  await waitFor("the band to follow", async () => (await band.allInnerTexts()).join(" ").startsWith(`${name} Answers you now.`) || undefined);

  const boxes = await s.locator("#settings-main > * .st-page[data-tab=models] > section:visible").evaluateAll((all) => all.map((n) => n.id));
  expect(boxes.at(-1)).toBe("models-disk-root");
  const disk = s.locator("#models-disk-root");
  expect(await disk.locator("p").innerText()).toMatch(/^Models take \d+\.\d GB on this Mac\.$/);
  await disk.getByRole("button", { name: "All models" }).click();
  await waitFor("the list focused", async () => (await s.locator("#installed-models-root").evaluate((n) => n.contains(n.ownerDocument.activeElement))) || undefined);
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
}, T);

test("Change key opens in its row, saves through the key route and the page never keeps the key; Connect a service opens below", async () => {
  const e = (engine = await startFull());
  const bodies: unknown[] = [];
  await e.context.route((u) => u.pathname === "/settings/key", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    bodies.push(route.request().postDataJSON());
    const view = await (await route.fetch({ url: `http://127.0.0.1:${e.port}/settings`, method: "GET" })).json() as object;
    return route.fulfill({ json: view, headers: { "access-control-allow-origin": "*" } });
  });
  const s = await modelsPage(e);
  const row = s.locator('[data-service="studio"]');
  await row.getByRole("button", { name: "Change key: studio" }).click();
  const field = row.locator("input");
  await field.fill("only a test");
  await field.press("Enter");
  await row.getByText("Saved to the Keychain.").waitFor();
  expect(await field.count()).toBe(0);
  expect(bodies).toEqual([{ provider: "compat:studio", value: "only a test" }]);
  expect(await s.content()).not.toContain("only a test");
  await s.getByRole("button", { name: "Connect a service" }).click();
  expect(await s.locator("#quick-setup-root [data-choice]").first().isVisible()).toBe(true);
}, T);

test("a key stored in the list is known to Connect a service, which does not ask for it again", async () => {
  const e = (engine = await Engine.start());
  let stored = "";
  let service = "";
  let key = "";
  const viewOf = async (route: Route): Promise<object> => {
    const view = await (await route.fetch({ url: `http://127.0.0.1:${e.port}/settings`, method: "GET" })).json() as SettingsView;
    return { ...view, keyEntry: true, status: { ...view.status, keys: view.status.keys.map((k) => (k.name === stored ? { ...k, state: "present" } : k)) } };
  };
  const json = async (route: Route) => route.fulfill({ json: await viewOf(route), headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "etag", etag: '"1"' } });
  await e.context.route((u) => u.pathname === "/settings", (route) => (route.request().method() === "GET" ? json(route) : route.fallback()));
  await e.context.route((u) => u.pathname === "/settings/key", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    service = (route.request().postDataJSON() as { provider: string }).provider;
    stored = key;
    return json(route);
  });
  const s = await modelsPage(e);
  const row = s.locator("[data-key]", { has: s.getByRole("button", { name: /^Connect: / }) }).first();
  key = (await row.getAttribute("data-key"))!;
  const at = s.locator(`[data-key="${key}"]`);
  await at.getByRole("button", { name: /^Connect: / }).click();
  await at.locator("input").fill("only a test");
  await at.locator("input").press("Enter");
  await at.getByText("Saved to the Keychain.").waitFor();
  await s.locator(`#quick-setup-root [data-choice="${service}"]`).click();
  await s.locator("#quick-setup-root [data-action=use-saved-key]").waitFor();
}, T);

test("a model whose key is gone: the band says it, and Add a key opens the field of its own service", async () => {
  const e = (engine = await startFull());
  await e.context.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings` });
    const view = await res.json() as { status: object };
    return route.fulfill({ response: res, json: { ...view, keyEntry: true, status: { ...view.status, runningAgent: "llm", overriddenByEnv: [] } } });
  });
  const s = await modelsPage(e);
  const band = s.locator("#answers-now-root");
  expect(await band.locator("p").allInnerTexts()).toEqual(["House model", "No key. Connect its service again first."]);
  await s.locator('[data-service="studio"] button').waitFor();
  await band.getByRole("button", { name: "Add a key" }).click();
  const field = s.locator('[data-service="studio"] input');
  await waitFor("the field focused", async () => (await field.evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
}, T);

test("list rows: no line above the first one, and the section Memory focuses is tinted", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await s.getByRole("button", { name: "Add a model" }).click();
  const list = s.locator(".mm-add .ml-list");
  await list.getByRole("checkbox").first().waitFor();
  const lines = await list.evaluate((n) => {
    const row = n.querySelector(".ml-row")!;
    n.prepend(row);
    const view = n.ownerDocument.defaultView!;
    return [row, n.querySelectorAll(".ml-row")[1]!].map((r) => view.getComputedStyle(r).borderTopWidth);
  });
  expect(lines).toEqual(["0px", "1px"]);

  const m = await e.open("memory", "memory.html");
  const section = m.locator(".mem-section").nth(1);
  const back = (): Promise<string> => section.evaluate((n) => n.ownerDocument.defaultView!.getComputedStyle(n).backgroundColor);
  const rest = await back();
  await m.locator(".mem-section").first().focus();
  await m.keyboard.press("Tab");
  expect(await section.evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
  expect(await back()).not.toBe(rest);
}, T);
