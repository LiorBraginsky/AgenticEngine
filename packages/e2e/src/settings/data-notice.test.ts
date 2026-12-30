import { afterAll, afterEach, expect, test } from "bun:test";
import type { DataRetention, SettingsView } from "@agentic/contracts";
import type { Locator, Page, Route } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { startFull } from "./full-settings.js";

const T = 60_000;
const KEY = "model:xai";
const TYPED = "xAI asks you not to send personal data unless Zero Data Retention is on. Engine checks this once the key is saved. About this setting";
const KEPT = "xAI keeps your requests for 30 days. Zero Data Retention is off, so leave personal data out. Turn it on in xAI Console";
const NOT_KEPT = "Zero Data Retention is on: xAI doesn't save what you send.";
const CONSOLE = "https://console.x.ai/team/default/settings/team";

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

async function withKey(e: Engine, start: { saved: boolean; retention: DataRetention; refusal?: { reason: string; otherKey?: string } }) {
  const state = { ...start, asked: 0, links: [] as unknown[] };
  const headers = { "access-control-allow-origin": "*" };
  await e.context.route((u) => u.pathname === "/settings" || u.pathname === "/settings/key", async (route: Route) => {
    const typed = new URL(route.request().url()).pathname === "/settings/key";
    if (route.request().method() !== (typed ? "POST" : "GET")) return route.fallback();
    state.saved ||= typed;
    const view = await (await route.fetch({ url: `http://127.0.0.1:${e.port}/settings`, method: "GET" })).json() as SettingsView;
    const keys = view.status.keys.map((k) => (k.provider === KEY ? { ...k, state: state.saved ? "present" : "missing" } : k));
    return route.fulfill({ json: { ...view, keyEntry: true, status: { ...view.status, keys } }, headers });
  });
  await e.context.route((u) => u.pathname === "/settings/remote-models", (route) => {
    if (!route.request().url().endsWith("?provider=xai")) return route.fulfill({ json: { reachable: false, reason: "unreachable" }, headers });
    state.asked++;
    if (state.refusal) return route.fulfill({ json: { reachable: false, ...state.refusal }, headers });
    return route.fulfill({ json: { reachable: true, models: [{ id: "grok-4.7", name: "Grok 4.7", free: false, inPrice: 2, outPrice: 6 }], retention: state.retention }, headers });
  });
  await e.context.route((u) => u.pathname === "/connectors/open-link", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    state.links.push(route.request().postDataJSON());
    return route.fulfill({ status: 204, headers });
  });
  return state;
}

async function modelsPage(e: Engine): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByText("Models", { exact: true }).click();
  await s.locator('[data-service="Grok"]').waitFor();
  return s;
}

const says = (what: Locator, text: string): Promise<true> => waitFor(text, async () => (await what.count()) === 1 && (await what.textContent()) === text || undefined);
const looksLikeText = (link: Locator): Promise<boolean> =>
  link.evaluate((n) => {
    const s = n.ownerDocument.defaultView!.getComputedStyle(n);
    return s.backgroundColor === "rgba(0, 0, 0, 0)" && s.textDecorationLine === "underline" && s.fontSize === n.ownerDocument.defaultView!.getComputedStyle(n.parentElement!).fontSize;
  });

test("a service with a data condition: the rule while its key is typed, then what the vendor says, asked again when the window comes back", async () => {
  const e = (engine = await startFull());
  const state = await withKey(e, { saved: false, retention: "kept" });
  const s = await modelsPage(e);
  const row = s.locator('[data-service="Grok"]');
  const [line, badge] = [row.locator('[data-note="data"]'), row.locator(".sv-kept")];
  expect([await s.locator('[data-note="data"]').count(), state.asked]).toEqual([0, 0]);
  await row.getByRole("button", { name: "Connect: Grok" }).click();
  await says(line, TYPED);
  expect(await looksLikeText(line.getByRole("button"))).toBe(true);
  await row.locator("input").fill("only a test");
  await row.locator("input").press("Enter");
  await says(line, KEPT);
  expect([await badge.innerText(), await s.locator('[data-note="data"]').count(), state.asked]).toEqual(["Kept 30 days", 1, 1]);
  await line.getByRole("button", { name: "Turn it on in xAI Console" }).click();
  await waitFor("the link", () => state.links.length > 0 || undefined);
  expect(state.links).toEqual([{ url: CONSOLE }]);
  state.retention = "not_kept";
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await says(line, NOT_KEPT);
  expect([await badge.innerText(), await line.getByRole("button").count(), state.asked]).toEqual(["Not kept", 0, 2]);
}, T);

test("Connect a service: the same rule under the field, and the row above follows the new key before a model is picked", async () => {
  const e = (engine = await startFull());
  const state = await withKey(e, { saved: true, retention: "not_kept" });
  const s = await modelsPage(e);
  const row = s.locator('[data-service="Grok"] [data-note="data"]');
  await says(row, NOT_KEPT);
  await s.getByRole("button", { name: "Connect a service" }).click();
  const setup = s.locator("#quick-setup-root");
  await setup.locator(`[data-choice="${KEY}"]`).click();
  await setup.locator("[data-action=replace-key]").click();
  await says(setup.locator('[data-note="data"]'), TYPED);
  state.retention = "kept";
  await setup.locator("input").fill("only a test");
  await setup.locator("input").press("Enter");
  await setup.locator("[data-action=use-remote]").waitFor();
  await says(row, KEPT);
}, T);

test("a key the service refuses: a badge and advice at once after saving, then no credit, then the usual line when all is well", async () => {
  const e = (engine = await startFull());
  const state = await withKey(e, { saved: false, retention: "kept", refusal: { reason: "key_refused" } });
  const s = await modelsPage(e);
  const row = s.locator('[data-service="Grok"]');
  const [line, badge] = [row.locator('[data-note="data"]'), row.locator(".sv-kept")];
  await row.getByRole("button", { name: "Connect: Grok" }).click();
  await row.locator("input").fill("only a test");
  await row.locator("input").press("Enter");
  await says(line, "xAI didn't accept this key. Create a new one, copy it whole and paste it with Change key. Open xAI Console");
  expect(await badge.innerText()).toBe("Key refused");
  await line.getByRole("button", { name: "Open xAI Console" }).click();
  await waitFor("the link", () => state.links.length > 0 || undefined);
  expect(state.links).toEqual([{ url: "https://console.x.ai/team/default/api-keys" }]);
  const back = (): Promise<unknown> => s.evaluate("window.dispatchEvent(new Event('focus'))");
  state.refusal = { reason: "no_credit" };
  await back();
  await says(line, "The key works, but your xAI account has no credit or reached its spending limit. Add credit in xAI Console");
  expect(await badge.innerText()).toBe("No credit");
  delete state.refusal;
  await back();
  await says(line, KEPT);
  expect(await badge.innerText()).toBe("Kept 30 days");
}, T);

test("first run: the same rule under the field, with a link that looks like one", async () => {
  const e = (engine = await Engine.start({ memoryQuestion: true }));
  const state = await withKey(e, { saved: false, retention: "kept" });
  await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  for (let i = 0; i < 3; i += 1) await widget.locator(".ob-next").click();
  await widget.locator(`.ob-prov[data-choice="${KEY}"]`).click();
  await widget.locator(".ob-next").click();
  const line = widget.locator('.ob-flow [data-note="data"]');
  await says(line, TYPED);
  const link = line.getByRole("button", { name: "About this setting" });
  expect(await looksLikeText(link)).toBe(true);
  await link.click();
  await waitFor("the link", () => state.links.length > 0 || undefined);
  expect(state.links).toEqual([{ url: CONSOLE }]);
}, T);
