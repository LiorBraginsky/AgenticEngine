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
  await s.locator('[data-service="On this Mac"]').waitFor();
  return s;
}

async function connecting(s: Page): Promise<void> {
  await s.locator("[data-action=connect]").click();
  await s.locator('[data-service="Grok"]:visible').click();
  await s.locator('[name="setup-key"]').waitFor();
}

async function save(s: Page): Promise<void> {
  await s.locator('[name="setup-key"]').fill("only a test");
  await s.locator('[name="setup-key"]').press("Enter");
}

const back = (s: Page): Promise<unknown> => s.evaluate("window.dispatchEvent(new Event('focus'))");

const says = (what: Locator, text: string): Promise<true> => waitFor(text, async () => (await what.count()) === 1 && (await what.textContent()) === text || undefined);
const openSent = (s: Page): Promise<void> => s.locator('[name^="sent "]:visible').click();
const looksLikeText = (link: Locator): Promise<boolean> =>
  link.evaluate((n) => {
    const s = n.ownerDocument.defaultView!.getComputedStyle(n);
    return s.backgroundColor === "rgba(0, 0, 0, 0)" && s.textDecorationLine === "underline" && s.fontSize === n.ownerDocument.defaultView!.getComputedStyle(n.parentElement!).fontSize;
  });

test("a service with a data condition: the rule while its key is typed, then what the vendor says, asked again when the window comes back", async () => {
  const e = (engine = await startFull());
  const state = await withKey(e, { saved: false, retention: "kept" });
  const s = await modelsPage(e);
  const [line, badge] = [s.locator('[data-note="data"]'), s.locator("[data-terms] .ds-badge")];
  expect([await s.locator('[data-note="data"]').count(), state.asked]).toEqual([0, 0]);
  await connecting(s);
  await says(line, TYPED);
  expect(await looksLikeText(line.getByRole("button"))).toBe(true);
  await save(s);
  await says(badge, "Kept 30 days");
  await openSent(s);
  await says(line, KEPT);
  await line.getByRole("button", { name: "Turn it on in xAI Console" }).click();
  await waitFor("the link", () => state.links.length > 0 || undefined);
  expect(state.links).toEqual([{ url: CONSOLE }]);
  state.retention = "not_kept";
  const { asked } = state;
  await back(s);
  await says(line, NOT_KEPT);
  expect([await line.getByRole("button").count(), state.asked]).toEqual([0, asked + 1]);
  await s.locator("#settings-back").click();
  await says(badge, "Not kept");
}, T);

test("Change key: the same rule under the field, and the service's page follows the new key", async () => {
  const e = (engine = await startFull());
  const state = await withKey(e, { saved: true, retention: "not_kept" });
  const s = await modelsPage(e);
  const line = s.locator('[data-note="data"]');
  await s.locator('[data-service="Grok"]').click();
  await says(s.locator("[data-terms] .ds-badge"), "Not kept");
  await s.getByRole("button", { name: "Change key" }).click();
  await says(line, TYPED);
  state.retention = "kept";
  await save(s);
  await s.getByText("New key saved.").waitFor();
  await openSent(s);
  await says(line, KEPT);
}, T);

test("a key the service refuses keeps its field and the list says so; then no credit, then the usual line when all is well", async () => {
  const e = (engine = await startFull());
  const state = await withKey(e, { saved: false, retention: "kept", refusal: { reason: "key_refused" } });
  const s = await modelsPage(e);
  await connecting(s);
  await save(s);
  await says(s.locator('[data-note="key"]'), "xAI didn't accept this key. Create a new one, copy it whole and paste it here.");
  expect(await s.locator('[name="setup-key"]').inputValue()).toBe("");
  await s.locator('#settings-sidebar .ds-side-item[data-id="models"]').click();
  const row = s.locator('[data-service="Grok"]:visible');
  await says(row.locator('.ds-status[data-kind="warn"]'), "Key refused");
  await row.click();
  const account = s.locator('.card-body > [data-note="data"]');
  await says(account, "xAI didn't accept this key. Create a new one, copy it whole and paste it with Change key. Open xAI Console");
  await says(s.locator("[data-key] .ds-status"), "Key refused");
  await account.getByRole("button", { name: "Open xAI Console" }).click();
  await waitFor("the link", () => state.links.length > 0 || undefined);
  expect(state.links).toEqual([{ url: "https://console.x.ai/team/default/api-keys" }]);
  state.refusal = { reason: "no_credit" };
  await back(s);
  await says(account, "The key works, but your xAI account has no credit or reached its spending limit. Add credit in xAI Console");
  await says(s.locator("[data-key] .ds-status"), "No credit");
  delete state.refusal;
  await back(s);
  await openSent(s);
  await says(s.locator('[data-note="data"]'), KEPT);
  expect(await s.locator("[data-key] .ds-status").count()).toBe(0);
}, T);

test("first run: the same rule under the field, with a link that looks like one", async () => {
  const e = (engine = await Engine.start({ memoryQuestion: true }));
  const state = await withKey(e, { saved: false, retention: "kept" });
  await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  for (let i = 0; i < 2; i += 1) await widget.locator(".ob-next").click();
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
