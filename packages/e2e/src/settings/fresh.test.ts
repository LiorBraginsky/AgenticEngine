import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { SettingsView } from "@agentic/contracts";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, settled, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";
import { CLOUD_SERVICES, fakeVoice, installed } from "./voice-fixture.js";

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

async function darkElsewhere(e: Engine, s: Page): Promise<void> {
  await changeSettings(e, (d) => { d.appearance = { ...d.appearance!, theme: "dark" }; });
  for (let i = 0; i < 2; i += 1) await (await s.waitForResponse(asks("/settings/turns"))).finished();
  await settled(s);
}

const followed = (s: Page): Promise<void> => s.locator('input[name="theme"][value="dark"]:checked').waitFor({ state: "attached" });
const hasFollowed = async (s: Page): Promise<boolean> => (await s.locator('input[name="theme"][value="dark"]:checked').count()) > 0;

async function goAndComeBack(s: Page, cut: { isOn: boolean }): Promise<void> {
  const foot = s.locator(".st-side-status");
  cut.isOn = true;
  await foot.getByText("Engine unreachable").waitFor();
  cut.isOn = false;
  await foot.getByText("Engine connected").waitFor();
}

test("a model picked in the palette is shown as the one that answers in Settings, which is open and not touched", async () => {
  const e = (engine = await Engine.start({ llmProvider: null, settings: TWO_MODELS }));
  await e.open("widget", "widget.html");
  const s = await openTab(e, "Models");
  const answers = s.locator('[data-job="thinks"]');
  await answers.getByText("Model One").waitFor();
  await openInner(s, "thinks");
  const main = await e.open("main", "index.html");
  await main.evaluate("window.dispatchEvent(new Event('focus'))");
  await main.getByRole("combobox", { name: /^Model:/ }).click();
  await main.getByRole("option", { name: /Model Two/ }).click();
  await waitFor("the list to follow", async () => (await s.getByRole("radio", { name: /Model Two/ }).getAttribute("aria-checked")) === "true" || undefined);
  await s.locator("#settings-back").click();
  await answers.getByText("Model Two").waitFor();
}, T);

test("a question over the page waits for its answer: a voice model chosen meanwhile elsewhere is not deleted, and the row says why", async () => {
  const e = (engine = await startRealTurns());
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const ears = catalog.voiceModels.find((m) => m.stage === "stt" && m.sizeMb > 0 && !m.isDefault)!;
  const voice = await fakeVoice(e, { states: { [ears.id]: installed(ears.sizeMb) } });
  const s = await openTab(e, "Models");
  await s.locator('[data-service="On this Mac"]').click();
  const row = s.locator(`#installed-models-root [data-model="${ears.id}"]`);
  await row.getByRole("button", { name: /^Delete/ }).click();
  const question = s.getByRole("alertdialog");
  await question.waitFor();
  await changeSettings(e, (d) => { d.voice = { ...d.voice, mode: "manual", stt: ears.id }; });
  let reads = 0;
  s.on("request", (r) => { if (asks("/settings")(r)) reads += 1; });
  for (let i = 0; i < 2; i += 1) await (await s.waitForResponse(asks("/settings/turns"))).finished();
  await settled(s);
  expect([await question.isVisible(), reads]).toEqual([true, 0]);
  await question.getByRole("button", { name: "Delete", exact: true }).click();
  await row.getByText("Not deleted: Engine started to use it.").waitFor();
  expect(voice.posts).toEqual([]);
}, T);

test("the keyboard stays on a row of Get more models when settings change elsewhere", async () => {
  const e = (engine = await Engine.start({ llmProvider: null, settings: TWO_MODELS }));
  const s = await openTab(e, "Models");
  await openInner(s, "get-models");
  const row = s.locator(".mm-offers").getByRole("checkbox", { name: /Model Two/ });
  await row.focus();
  await changeSettings(e, (d) => { d.appearance = { ...d.appearance!, theme: "dark" }; });
  await followed(s);
  await settled(s);
  expect(await row.evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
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
  await darkElsewhere(e, s);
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

test("a half-typed server name is not taken away or saved while Engine goes, comes back and settings change; the page follows once it is typed", async () => {
  const e = (engine = await startRealTurns());
  const cut = await cutOff(e);
  const s = await openTab(e, "General");
  await openInner(s, "advanced");
  await s.getByRole("button", { name: "Edit: studio" }).click();
  const name = s.locator('[name="endpoint-name-studio"]');
  await name.fill("my-ha");
  const servers = async (): Promise<string[]> => Object.keys((await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.endpoints);
  const place = (): Promise<unknown> => s.evaluate("[document.activeElement.name, document.activeElement.value]");
  await goAndComeBack(s, cut);
  expect([await place(), await servers()]).toEqual([["endpoint-name-studio", "my-ha"], ["studio"]]);
  await darkElsewhere(e, s);
  expect([await place(), await servers(), await hasFollowed(s)]).toEqual([["endpoint-name-studio", "my-ha"], ["studio"], false]);
  await s.keyboard.type("rbour");
  await s.keyboard.press("Enter");
  await waitFor("the whole name saved", async () => (await servers()).includes("my-harbour") || undefined);
  await s.locator('[name="endpoint-name-my-harbour"]').evaluate((n) => { (n as unknown as { blur(): void }).blur(); });
  await followed(s);
}, T);

test("a half-typed key in the catalogue of connectors stays, also when the window gets the focus", async () => {
  const e = (engine = await startRealTurns());
  const s = await openTab(e, "Connectors");
  await s.getByRole("button", { name: "Add a connector" }).click();
  await s.getByRole("button", { name: "Browse catalog…" }).click();
  const card = s.locator('.cx-catalog-entry:has([data-auth="api-key"])').first();
  await card.getByRole("button", { name: "Add" }).click();
  const key = card.locator('input[type="password"]').first();
  await key.fill("half");
  await darkElsewhere(e, s);
  expect([await key.inputValue(), await key.isVisible(), await hasFollowed(s)]).toEqual(["half", true, false]);
  const again = s.waitForResponse(asks("/connectors/catalog"));
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await (await again).finished();
  await settled(s);
  expect([await key.inputValue(), await key.isVisible()]).toEqual(["half", true]);
}, T);

test("the page stays where it was scrolled to when it follows a change", async () => {
  const e = (engine = await startRealTurns());
  const s = await openTab(e, "General");
  await openInner(s, "advanced");
  await s.locator('[name="provider-brain"]').focus();
  const end = await s.evaluate("(() => { const m = document.getElementById('settings-main'); m.scrollTop = m.scrollHeight; return m.scrollTop; })()");
  expect(end).toBeGreaterThan(200);
  await darkElsewhere(e, s);
  await followed(s);
  expect(await s.evaluate("[document.getElementById('settings-main').scrollTop, document.activeElement.name]")).toEqual([end, "provider-brain"]);
}, T);

test("the form for the key of a voice service stays as typed, also without the focus", async () => {
  const e = (engine = await startRealTurns());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const cut = await cutOff(e);
  const s = await openTab(e, "Voice and language");
  await s.locator(".v-setup label", { hasText: "Cloud" }).click();
  await s.locator('[name="service larkspur"]').click();
  const key = s.locator('[name="service-key"]');
  await key.fill("half");
  await key.evaluate((n) => { (n as unknown as { __mine: boolean }).__mine = true; (n as unknown as { blur(): void }).blur(); });
  await goAndComeBack(s, cut);
  await darkElsewhere(e, s);
  expect([await key.inputValue(), await key.evaluate((n) => (n as unknown as { __mine?: boolean }).__mine), await hasFollowed(s)]).toEqual(["half", true, false]);
  await s.locator(".v-connect").getByRole("button", { name: "Cancel" }).click();
  await followed(s);
}, T);

test("the question before a reset stays open; the page follows once it is answered", async () => {
  const e = (engine = await startRealTurns());
  const s = await openTab(e, "General");
  await s.locator('[data-action="reset-start"]').click();
  await darkElsewhere(e, s);
  expect([await s.getByText("Reset Engine?").isVisible(), await hasFollowed(s)]).toEqual([true, false]);
  await s.locator('[data-action="reset-cancel"]').click();
  await followed(s);
}, T);

test("a rules text not saved yet keeps the page as it is; once saved the page follows", async () => {
  const e = (engine = await Engine.start({ settings: { version: 1 } }));
  const s = await openTab(e, "Memory");
  await openInner(s, "rules");
  const text = s.getByRole("textbox", { name: "Rules" });
  await text.fill("Never guess.");
  await text.blur();
  await darkElsewhere(e, s);
  expect([await text.inputValue(), await hasFollowed(s)]).toEqual(["Never guess.", false]);
  await s.getByRole("button", { name: "Save", exact: true }).click();
  await s.getByText("Saved.", { exact: true }).waitFor();
  await text.blur();
  await followed(s);
}, T);

const stored = async (e: Engine): Promise<SettingsView["settings"]> => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings;
const typedPlace = (s: Page): Promise<unknown> => s.evaluate("[document.activeElement.name, document.activeElement.value]");

async function halfTypeServerName(s: Page): Promise<void> {
  await s.locator("#settings-sidebar").getByRole("button", { name: "General", exact: true }).click();
  await openInner(s, "advanced");
  await s.getByRole("button", { name: "Edit: studio" }).click();
  await s.locator('[name="endpoint-name-studio"]').fill("my-ha");
}

for (const [end, finish, names] of [
  ["left as it was", async (s: Page) => { await s.keyboard.press("ControlOrMeta+a"); await s.keyboard.type("studio"); await s.keyboard.press("Tab"); }, ["studio"]],
  ["typed to the end", async (s: Page) => { await s.keyboard.type("rbour"); await s.keyboard.press("Enter"); }, ["my-harbour"]],
] as const) test(`a theme picked while Engine is away waits for a half-typed server name, and is saved once the name is ${end}`, async () => {
  const e = (engine = await startRealTurns());
  const cut = await cutOff(e);
  const s = await openTab(e, "Look");
  const foot = s.locator(".st-side-status");
  cut.isOn = true;
  await foot.getByText("Engine unreachable").waitFor();
  await s.locator('label:has(input[name="theme"][value="dark"])').click();
  await s.getByText("Not saved: the engine is not reachable.").waitFor();
  await halfTypeServerName(s);
  cut.isOn = false;
  await foot.getByText("Engine connected").waitFor();
  for (let i = 0; i < 2; i += 1) await (await s.waitForResponse(asks("/settings/turns"))).finished();
  await settled(s);
  expect([await typedPlace(s), Object.keys((await stored(e)).endpoints)]).toEqual([["endpoint-name-studio", "my-ha"], ["studio"]]);
  await finish(s);
  await waitFor("the theme saved", async () => (await stored(e)).appearance?.theme === "dark" || undefined);
  await waitFor("the name", async () => Object.keys((await stored(e)).endpoints).join() === names.join() || undefined);
}, T);

test("coming back to the window does not take or save a half-typed server name; the page follows once it is typed", async () => {
  const e = (engine = await startRealTurns());
  const s = await openTab(e, "Look");
  await halfTypeServerName(s);
  await s.evaluate("window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'))");
  await darkElsewhere(e, s);
  expect([await typedPlace(s), Object.keys((await stored(e)).endpoints), await hasFollowed(s)]).toEqual([["endpoint-name-studio", "my-ha"], ["studio"], false]);
  await s.keyboard.press("ControlOrMeta+a");
  await s.keyboard.type("studio");
  await s.keyboard.press("Tab");
  await followed(s);
}, T);

test("a save that Engine keeps failing is tried again once, not on every check", async () => {
  const e = (engine = await startRealTurns());
  const s = await openTab(e, "Look");
  let puts = 0;
  await e.context.route((u) => isDaemon(u) && u.pathname === "/settings", (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    puts += 1;
    return route.fulfill({ status: 500, body: "" });
  });
  await s.locator('label:has(input[name="theme"][value="dark"])').click();
  await waitFor("the second try", () => Promise.resolve(puts === 2 || undefined));
  for (let i = 0; i < 3; i += 1) await (await s.waitForResponse(asks("/settings/turns"))).finished();
  await settled(s);
  expect(puts).toBe(2);
}, T);

test("the question before a connector is deleted stays open; the page follows once it is taken back", async () => {
  const e = (engine = await startRealTurns());
  const s = await openTab(e, "Connectors");
  await s.getByRole("button", { name: "Open Notes" }).click();
  await s.locator('[data-id="notes"] .cx-delete').click();
  await darkElsewhere(e, s);
  expect([await s.getByRole("button", { name: "Confirm delete" }).isVisible(), await hasFollowed(s)]).toEqual([true, false]);
  await s.locator(".cx-title").first().click();
  await s.locator('[data-id="notes"]').getByRole("button", { name: "Delete", exact: true }).waitFor();
  await followed(s);
}, T);
