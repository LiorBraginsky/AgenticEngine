import { afterAll, afterEach, expect, test } from "bun:test";
import type { EngineModelsView, SettingsView, SpeechState, VoiceModelsView } from "@agentic/contracts";
import type { Page, Route } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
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
  await s.locator('[data-service="On this Mac"]').waitFor();
  return s;
}

test("the band on top follows one click on another model, and Manage on the row of this Mac opens its models", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  const band = s.locator("#answers-now-root [role=status] p");
  expect(await band.allInnerTexts()).toEqual(["House model", "Answers you now. studio, with your API key."]);
  await s.locator(".an-voice p").first().waitFor();
  const voice = await s.locator(".an-voice p").allInnerTexts();
  expect([voice[0], voice[2]]).toEqual(["Listens on this Mac", "Speaks on this Mac"]);
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  expect(catalog.voiceModels.find((m) => m.isDefault && m.stage === "stt")?.label).toBe(voice[1]!);
  const other = s.getByRole("radio").nth(1);
  const name = await other.locator(".ml-name").innerText();
  await other.click();
  await waitFor("the band to follow", async () => (await band.allInnerTexts()).join(" ").startsWith(`${name} Answers you now.`) || undefined);

  const block = s.locator("#installed-models-root");
  expect(await block.isVisible()).toBe(false);
  const mac = s.locator('[data-service="On this Mac"]');
  await waitFor("the size on the row", async () => /^Downloaded models take \d+\.\d GB$/.test(await mac.locator(".hint").innerText()) || undefined);
  await mac.getByRole("button", { name: "Manage" }).click();
  await waitFor("the list focused", async () => (await block.evaluate((n) => n.contains(n.ownerDocument.activeElement))) || undefined);
  expect(await block.locator(".em-row[data-model]").count()).toBe(1);
  await block.getByRole("button", { name: "Download another" }).click();
  expect(await block.locator(".em-row[data-model]").count()).toBeGreaterThan(1);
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
  expect(await band.locator("[role=status] p").allInnerTexts()).toEqual(["House model", "No key. Connect its service again first."]);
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

async function answeringWith(e: Engine, change: (view: SettingsView) => SettingsView): Promise<void> {
  await e.context.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings` });
    return route.fulfill({ response: res, json: change(await res.json() as SettingsView) });
  });
}

async function speaking(e: Engine, speech: () => SpeechState): Promise<void> {
  const { body } = await engineApi<VoiceModelsView>(e, "GET", "/settings/voice-models");
  await e.context.route((u) => u.pathname === "/settings/voice-models", (route) => (route.request().method() === "GET" ? route.fulfill({ json: { ...body, speech: speech() } }) : route.fallback()));
}

test("with nothing downloaded and a cloud model, the page offers no local model until Set up is pressed", async () => {
  const e = (engine = await Engine.start());
  const s = await modelsPage(e);
  expect(await s.locator("#installed-models-root").isVisible()).toBe(false);
  expect(await s.locator(".em-row[data-model]:visible").count()).toBe(0);
  expect((await engineApi<VoiceModelsView>(e, "GET", "/settings/voice-models")).body.speech).toBe("off");
  expect(await s.locator(".an-voice p").count()).toBe(0);
  await s.getByRole("button", { name: "Set up: On this Mac" }).click();
  await s.locator('#quick-setup-root [data-action="recheck"]').waitFor();
}, T);

test("a local model that thinks shows its block, and the band names the models that listen and speak beside it", async () => {
  const e = (engine = await startFull());
  await answeringWith(e, (view) => {
    const server = view.catalog.localServers![0]!;
    const ref = `openai-compat:house-mini@${server.name}`;
    return {
      ...view,
      settings: { ...view.settings, models: { ...view.settings.models, brain: ref }, myModels: [{ ref, name: "House mini" }] },
      status: { ...view.status, runningAgent: "llm", overriddenByEnv: [] },
    };
  });
  await speaking(e, () => ({ hears: { name: "House ears" }, hearsAgain: [], speaks: [{ langs: ["en"], model: { name: "House voice" } }] }));
  const s = await modelsPage(e);
  await s.locator("#installed-models-root").waitFor();
  await s.locator(".an-voice p").first().waitFor();
  expect(await s.locator(".an-voice p").allInnerTexts()).toEqual(["Listens on this Mac", "House ears", "Speaks on this Mac", "House voice"]);
  const at = (): Promise<{ x: number; y: number }[]> => s.locator(".an-text, .an-voice > div").evaluateAll((all) => all.map((n) => { const { x, y } = n.getBoundingClientRect(); return { x, y }; }));
  await s.setViewportSize({ width: 960, height: 720 });
  const [said, listens, speaks] = await at();
  expect([listens!.x > said!.x, speaks!.x === listens!.x, speaks!.y > listens!.y]).toEqual([true, true, true]);
  await s.setViewportSize({ width: 640, height: 720 });
  const [above, left, right] = await at();
  expect([left!.y > above!.y, left!.y === right!.y, right!.x > left!.x]).toEqual([true, true, true]);
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
}, T);

test("what happens elsewhere shows while the page is open: a download that started, a voice model that changed", async () => {
  const e = (engine = await startFull());
  let ears = "Old ears";
  await speaking(e, () => ({ hears: { name: ears }, hearsAgain: [], speaks: [{ langs: ["en"], model: { name: "House voice" } }] }));
  const s = await modelsPage(e);
  await s.getByText("Old ears").waitFor();
  const models = (await engineApi<EngineModelsView>(e, "GET", "/settings/engine-models")).body;
  const [first] = models.models;
  await e.context.route((u) => u.pathname === "/settings/engine-models", (route) => route.fulfill({ json: { ...models, canDownload: true, usedBytes: 0, states: { ...models.states, [first!.id]: { state: "downloading", bytes: first!.bytes, done: 1 } } } }));
  ears = "New ears";
  await s.getByText("New ears").waitFor();
  await s.locator('[data-service="On this Mac"]').getByText("Downloading a model").waitFor();
}, T);

test("a page that opens on Models with no model shows Connect a service by itself", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await answeringWith(e, (view) => ({ ...view, settings: { ...view.settings, models: { brain: null, fast: null, memory: null }, myModels: [] } }));
  await s.reload();
  await s.locator("#quick-setup-root [data-choice]").first().waitFor();
}, T);

test("a local model whose app was closed answers again once the person opens it and comes back to the window", async () => {
  const e = (engine = await startFull());
  let open = false;
  await e.context.route((u) => u.pathname === "/settings/local-models", (route) => route.fulfill({ json: open ? { reachable: true, models: ["house-mini"] } : { reachable: false, reason: "unreachable" } }));
  await answeringWith(e, (view) => {
    const ref = `openai-compat:house-mini@${view.catalog.localServers![0]!.name}`;
    return { ...view, settings: { ...view.settings, models: { ...view.settings.models, brain: ref }, myModels: [{ ref, name: "House mini" }] }, status: { ...view.status, runningAgent: "llm", overriddenByEnv: [] } };
  });
  const s = await modelsPage(e);
  const band = s.locator("#answers-now-root [role=status]");
  await band.getByText("is not running").waitFor();
  open = true;
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await band.getByText("Answers you now").waitFor();
}, T);
