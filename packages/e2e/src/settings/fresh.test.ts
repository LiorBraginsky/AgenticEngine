import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { SettingsView } from "@agentic/contracts";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, settled, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";

const T = 60_000;
const RECHECK_MS = 3000;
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

const TWO_MODELS = {
  version: 1,
  agent: "llm",
  models: { brain: "openai-compat:one@first", fast: null, memory: null },
  endpoints: { first: { baseUrl: "http://127.0.0.1:9/v1", profile: "generic" } },
  myModels: [{ ref: "openai-compat:one@first", name: "Model One" }, { ref: "openai-compat:two@first", name: "Model Two" }],
};

const isDaemon = (u: URL): boolean => u.port === "7777";
const asks = (path: string) => (r: { url(): string }): boolean => new URL(r.url()).pathname === path;

async function startRealTurns(): Promise<Engine> {
  const e = await startFull();
  await e.context.route((u) => isDaemon(u) && u.pathname === "/settings/turns", async (route) =>
    route.fulfill({ json: (await engineApi(e, "GET", "/settings/turns")).body }));
  return e;
}

async function openTab(e: Engine, name: string): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByRole("button", { name, exact: true }).click();
  return s;
}

async function cutOff(e: Engine): Promise<{ isOn: boolean }> {
  const cut = { isOn: false };
  await e.context.route(isDaemon, (route) => (cut.isOn ? route.abort() : route.fallback()));
  return cut;
}

async function changeSettings(e: Engine, change: (settings: SettingsView["settings"]) => void): Promise<void> {
  const { settings } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  change(settings);
  expect((await engineApi(e, "PUT", "/settings", settings)).status).toBe(200);
}

test("a model picked in the palette is shown as the one that answers in Settings, which is open and not touched", async () => {
  const e = (engine = await Engine.start({ llmProvider: null, settings: TWO_MODELS }));
  await e.open("widget", "widget.html");
  const s = await openTab(e, "Models");
  const answers = s.locator('[data-job="thinks"]');
  await answers.getByText("Model One").waitFor();
  const main = await e.open("main", "index.html");
  await main.evaluate("window.dispatchEvent(new Event('focus'))");
  await main.getByRole("combobox", { name: /^Model:/ }).click();
  await main.getByRole("option", { name: /Model Two/ }).click();
  await answers.getByText("Model Two").waitFor();
  await waitFor("the list to follow", async () => (await s.getByRole("radio", { name: /Model Two/ }).getAttribute("aria-checked")) === "true" || undefined);
}, T);

test("Settings says by itself that Engine is gone and that it is back, and reads again the list it could not read", async () => {
  const e = (engine = await startRealTurns());
  const folders = [{ id: "11111111-1111-4111-8111-111111111111", path: "/Users/me/Notes", internet: false }];
  await e.context.route((u) => u.pathname === "/tasks/folders", (route) => route.fulfill({ json: { folders } }));
  const cut = await cutOff(e);
  const s = await openTab(e, "Permissions");
  const list = s.locator("#task-folders-root");
  await list.getByText("/Users/me/Notes").waitFor();
  const foot = s.locator(".st-side-status");
  cut.isOn = true;
  await foot.getByText("Engine unreachable").waitFor();
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await list.getByText("I couldn’t read the list.").waitFor();
  cut.isOn = false;
  await foot.getByText("Engine connected").waitFor();
  await list.getByText("/Users/me/Notes").waitFor();
  expect(await list.getByRole("button", { name: "Try again" }).count()).toBe(0);
}, T);

test("a half-typed key keeps its text, selection and keyboard while Engine goes, comes back and settings change", async () => {
  const e = (engine = await startRealTurns());
  const cut = await cutOff(e);
  const s = await openTab(e, "Models");
  await openInner(s, "service-key");
  const key = s.locator(".sp-form input").first();
  await key.fill("half-typed");
  await key.evaluate((n) => { (n as unknown as { setSelectionRange(a: number, b: number): void }).setSelectionRange(2, 6); });
  await s.evaluate("window.__blurs = 0; document.activeElement.addEventListener('blur', () => { window.__blurs += 1; })");
  const now = (): Promise<unknown> => s.evaluate("[document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd, window.__blurs]");
  const foot = s.locator(".st-side-status");
  cut.isOn = true;
  await foot.getByText("Engine unreachable").waitFor();
  cut.isOn = false;
  await foot.getByText("Engine connected").waitFor();
  expect(await now()).toEqual(["half-typed", 2, 6, 0]);
  const read = s.waitForResponse(asks("/settings"));
  await changeSettings(e, (d) => { d.voice.silenceMinutes = 5; });
  await read;
  await s.waitForResponse(asks("/settings/turns"));
  expect(await now()).toEqual(["half-typed", 2, 6, 0]);
}, T);

test("an open list stays open when settings change elsewhere; the page follows once it is closed", async () => {
  const e = (engine = await startRealTurns());
  const s = await openTab(e, "Voice and language");
  const minutes = s.getByRole("combobox", { name: "Turn the microphone off after silence" });
  await minutes.click();
  const option = s.getByRole("option", { name: "5 minutes" });
  await option.waitFor();
  await changeSettings(e, (d) => { d.voice.silenceMinutes = 5; });
  for (let i = 0; i < 2; i += 1) await s.waitForResponse(asks("/settings/turns"));
  expect(await option.isVisible()).toBe(true);
  await s.keyboard.press("Escape");
  await waitFor("the page to follow", async () => ((await minutes.textContent()) ?? "").includes("5 minutes") || undefined);
}, T);

test("unsaved rules stay as typed when Engine goes and comes back", async () => {
  const e = (engine = await startRealTurns());
  const cut = await cutOff(e);
  const s = await openTab(e, "Memory");
  await openInner(s, "rules");
  const text = s.getByRole("textbox", { name: "Rules" });
  await text.pressSequentially("Never guess.");
  const typed = await text.inputValue();
  const foot = s.locator(".st-side-status");
  cut.isOn = true;
  await foot.getByText("Engine unreachable").waitFor();
  cut.isOn = false;
  await foot.getByText("Engine connected").waitFor();
  expect(await text.inputValue()).toBe(typed);
  expect(typed).toContain("Never guess.");
}, T);

test("a hidden Settings asks nothing; shown again it catches up at once; in quiet it asks one light question every few seconds", async () => {
  const e = (engine = await startRealTurns());
  await e.context.clock.install();
  const s = await openTab(e, "Look");
  const asked: string[] = [];
  const hide = (on: boolean): Promise<unknown> => s.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${on} }); document.dispatchEvent(new Event("visibilitychange"))`);
  const step = async (): Promise<void> => {
    const reply = s.waitForResponse(asks("/settings/turns"));
    await s.clock.runFor(RECHECK_MS);
    await (await reply).finished();
  };
  await step();
  await hide(true);
  await s.clock.pauseAt(Date.now() + 60_000);
  s.on("request", (r) => { const u = new URL(r.url()); if (isDaemon(u)) asked.push(u.pathname); });
  await s.clock.runFor(4 * RECHECK_MS);
  await changeSettings(e, (d) => { d.appearance = { ...d.appearance!, theme: "dark" }; });
  expect(asked).toEqual([]);
  await hide(false);
  await s.locator('input[name="theme"][value="dark"]:checked').waitFor({ state: "attached" });
  expect(asked.slice(0, 2)).toEqual(["/settings/turns", "/settings"]);
  await settled(s);
  await step();
  await settled(s);
  asked.length = 0;
  for (let i = 0; i < 3; i += 1) await step();
  expect(asked).toEqual(Array(3).fill("/settings/turns"));
}, T);
