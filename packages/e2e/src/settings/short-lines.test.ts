import { afterAll, afterEach, expect, test } from "bun:test";
import type { SettingsView, VoiceServicesReply } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";
import { fakeVoice, installed } from "./voice-fixture.js";

const T = 90_000;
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

const LINES = ".ds-press-sub:visible, .field-text > .hint:visible, [data-note^='about ']:visible, .v-row-text > .hint:visible, [data-note^='sends ']:visible, .v-mine:visible, .ds-badge:visible, .v-state:visible";

interface Line { text: string; rows: number; over: number }
const linesOf = (s: Page): Promise<Line[]> => s.locator("#settings-main").locator(LINES).evaluateAll((all) => all.map((n) => {
  const range = n.ownerDocument.createRange();
  range.selectNodeContents(n);
  const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top / 8)));
  return { text: n.textContent ?? "", rows: tops.size, over: n.scrollWidth - n.clientWidth };
}));

test("at 960 px no line under a name wraps on Voice and language, its pages, Listens, Speaks, Get more voice models and the pages of the services", async () => {
  const e = (engine = await startFull());
  const { settings, catalog, status } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const { services } = (await engineApi<VoiceServicesReply>(e, "GET", "/settings/voice-services")).body;
  const ears = catalog.voiceModels.filter((m) => m.stage === "stt").slice(0, 2);
  await fakeVoice(e, { services: services.map((x) => (x.custom === true ? x : { ...x, key: "present" })), states: Object.fromEntries(ears.map((m) => [m.id, installed(m.sizeMb)])) });
  await e.context.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const view = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { ...view, keyEntry: true, status: { ...view.status, overriddenByEnv: [], keys: status.keys.map((k) => ({ ...k, state: "present" })) } } });
  });
  await e.context.route((u) => u.pathname === "/settings/remote-models", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { reachable: true, models: [] } }));
  const own = services.filter((x) => x.keyProvider !== undefined && catalog.providers.some((p) => p.keyProvider === x.keyProvider));
  expect(own.length).toBeGreaterThan(1);
  const tooLong: string[] = [];
  let seen = 0;
  const look = async (where: string): Promise<void> => {
    const lines = await linesOf(s);
    seen += lines.length;
    tooLong.push(...lines.filter((l) => l.rows > 1 || l.over > 0).map((l) => `${where}: ${l.text}`));
  };
  const s = await e.open("settings", "settings.html");
  for (const mode of ["easy", "cloud"] as const) {
    const [first] = services.filter((x) => x.hears && x.speaks && x.starter !== undefined);
    const cloud = { services: [first!.id], hear: { service: first!.id }, speak: { service: first!.id, voice: first!.starter!.id, name: first!.starter!.name } };
    await engineApi(e, "PUT", "/settings", { ...settings, voice: { ...settings.voice, enabled: true, mode, cloud, tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka", pl: "pokka" } } } });
    await s.setViewportSize({ width: 960, height: 720 });
    await s.reload();
    await s.getByText("Engine connected").waitFor();
    await s.locator('#settings-sidebar .ds-side-item[data-id="voice"]').click();
    await s.locator('[name="open listens"]:visible').waitFor();
    await look(`voice ${mode}`);
    for (const page of ["languages", "speaks-first"]) {
      await openInner(s, page);
      await look(`${page} ${mode}`);
      await s.locator("#settings-back").click();
    }
    for (const job of ["listens", "speaks"] as const) {
      await s.locator('#settings-sidebar .ds-side-item[data-id="models"]').click();
      await openInner(s, job);
      await s.locator("[data-terms]:visible").first().waitFor();
      await look(`${job} ${mode}`);
    }
    await s.locator('[name="get-voice"]:visible').click();
    await s.locator(".v-model:visible").first().waitFor();
    await look("get-voice");
    for (const { keyProvider } of own) {
      await s.locator('#settings-sidebar .ds-side-item[data-id="models"]').click();
      await s.locator(`[name="open ${keyProvider}"]:visible`).click();
      await waitFor("the rows of the service", async () => (await s.locator('[data-part="thinks"]:visible').count()) > 0 || undefined);
      await look(`${keyProvider} ${mode}`);
    }
  }
  expect(seen).toBeGreaterThan(40);
  expect(tooLong).toEqual([]);
}, T);
