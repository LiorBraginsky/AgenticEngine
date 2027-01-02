import { afterAll, afterEach, expect, test } from "bun:test";
import { DEFAULT_STT, recommendedVoice, VOICE_MODELS, type SettingsView } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { SETTINGS } from "../../../../apps/overlay/src/settings/index-of-settings.js";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";
import { backToVoice, CLOUD_SERVICES, fakeVoice, installed, openVoiceService } from "./voice-fixture.js";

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

async function openVoice(e: Engine): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  await s.locator('#settings-sidebar .ds-side-item[data-id="voice"]').click();
  return s;
}

const saved = async (e: Engine): Promise<SettingsView["settings"]["voice"]> => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.voice;
const control = (s: Page, name: string) => s.locator(`[name="${name}"]`);
const speaker = (s: Page) => s.locator('[data-language="en"] [name^="menu speaker"]');
const STRAY = `[...document.querySelectorAll("#settings-main .st-page[data-tab=voice] :is(input, select, button), #settings-main .st-page[data-tab=languages] :is(input, select, button), #settings-main .st-page[data-tab=get-voice] :is(input, select, button)")].map((n) => n.closest("[data-setting]")?.dataset.setting ?? n.outerHTML.slice(0, 120))`;
const CUT = `[...document.querySelectorAll(".v-tile")].filter((t) => t.getClientRects().length > 0 && [...t.querySelectorAll(".dd-card-state button")].some((b) => b.getBoundingClientRect().right > t.getBoundingClientRect().right - 8)).length`;
const WIDER = `(() => { const m = document.getElementById("settings-main"); return m.scrollWidth - m.clientWidth; })()`;

test("Easy to Manual: a language added by its own name is saved by the engine and can be undone", async () => {
  const e = (engine = await startFull());
  const uk = recommendedVoice("uk");
  await fakeVoice(e, { states: { [DEFAULT_STT]: installed(1615), [recommendedVoice("en")]: installed(345), [uk]: installed(540) } });
  const s = await openVoice(e);
  await s.getByText("Cloud", { exact: true }).waitFor({ state: "detached" });
  await s.locator('.v-setup label', { hasText: "Easy" }).click();
  await s.locator('.v-setup label', { hasText: "Manual" }).click();
  await waitFor("Manual saved", async () => (await saved(e)).mode === "manual" || undefined);
  await openInner(s, "languages");
  await control(s, "add-language").click();
  await s.keyboard.type("Pols");
  await s.keyboard.press("Enter");
  await waitFor("Polish saved", async () => (await saved(e)).tts.languages.pl === recommendedVoice("pl") || undefined);
  await s.locator('[data-language="pl"]').waitFor();
  await s.locator('[data-action="undo"]').click();
  await waitFor("Polish gone", async () => (await saved(e)).tts.languages.pl === undefined || undefined);
  expect((await saved(e)).mode).toBe("manual");
}, T);

test("the orb is drawn on the page, and Get more voice models leads back to its button", async () => {
  const e = (engine = await startFull());
  const other = VOICE_MODELS.find((m) => m.stage === "stt" && m.sizeMb > 0 && !m.isDefault)!;
  await fakeVoice(e, { states: { [other.id]: installed(1615) } });
  const s = await openVoice(e);
  await s.locator(".v-orb .presence-orb").waitFor();
  await control(s, "all-voice-models").click();
  await s.getByRole("heading", { name: "Get more voice models", level: 1 }).waitFor();
  const row = s.locator(`[data-model="${other.id}"]`);
  await row.getByRole("button", { name: /^Delete/ }).click();
  await s.getByRole("alertdialog").getByText("This frees 1.6 GB.").waitFor();
  await s.keyboard.press("Escape");
  await s.locator("#settings-back").click();
  await waitFor("the button focused", async () => (await control(s, "all-voice-models").evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
}, T);

test("Cloud with services: a voice is chosen from the list, the page says where the text goes, and every control is known", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openVoice(e);
  await s.locator('.v-setup label', { hasText: "Cloud" }).click();
  await openVoiceService(s, "northwind");
  await control(s, "service northwind").filter({ hasText: /^Connect$/ }).click();
  await waitFor("the service saved", async () => (await saved(e)).cloud?.services.includes("northwind") || undefined);
  await backToVoice(s);
  await openInner(s, "speaks");
  await s.locator('[data-note="sends northwind"]').getByText("Sends Engine's answers").waitFor();
  const known: string[] = SETTINGS.map((x) => x.id);
  expect(((await s.evaluate(STRAY)) as string[]).filter((id) => !known.includes(id))).toEqual([]);
  await control(s, "use service northwind v2").click();
  await waitFor("the voice saved", async () => (await saved(e)).cloud?.speak?.name === "Bruno" || undefined);
  expect((await saved(e)).cloud).toEqual({ services: ["northwind"], speak: { service: "northwind", voice: "v2", name: "Bruno" } });
  await s.locator("#settings-back").click();
  await s.locator(".v-setup").getByText("Northwind Voice speaks").waitFor();
  await openVoiceService(s, "own");
  await control(s, "service-address").waitFor();
  expect(((await s.evaluate(STRAY)) as string[]).filter((id) => !known.includes(id))).toEqual([]);
}, T);

test("a voice service is found by its name, connected in Models, listens from its own page, and Voice shows the same", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  const found = s.getByRole("option").filter({ hasText: "Northwind Voice" });
  await waitFor("the service found", async () => {
    await s.getByPlaceholder("Find a setting").fill("");
    await s.getByPlaceholder("Find a setting").fill("northwind");
    return (await found.count()) > 0 || undefined;
  });
  expect(await found.innerText()).toContain("Models, Connect a service");
  await found.click();
  await s.locator("#settings-title").getByText("Northwind Voice").waitFor();
  await control(s, "service northwind").click();
  await control(s, "one-key listens").click();
  await waitFor("it listens", async () => (await saved(e)).cloud?.hear?.service === "northwind" || undefined);
  await s.locator("#settings-back").click();
  await s.locator('[name="open speech:northwind"]').getByText("Listens", { exact: true }).waitFor();
  expect(await s.evaluate("document.activeElement.name")).toBe("open speech:northwind");
  await s.locator('#settings-sidebar .ds-side-item[data-id="voice"]').click();
  await s.locator('.st-page[data-tab="voice"] [data-service="northwind"]').click();
  await control(s, "service northwind").filter({ hasText: "Stop using" }).click();
  await waitFor("it is not used", async () => Bun.deepEquals((await saved(e)).cloud, { services: [] }) || undefined);
  await s.locator("#settings-back").click();
  await s.getByText("No service is connected yet.").waitFor();
}, T);

test("beside a scroll bar a voice model in use keeps Get more voice models inside its window", async () => {
  const e = (engine = await startFull());
  const used = VOICE_MODELS.find((m) => m.stage === "stt" && m.isDefault)!;
  await fakeVoice(e, { states: { [used.id]: installed(1615) } });
  const s = await openVoice(e);
  await s.setViewportSize({ width: 640, height: 480 });
  await control(s, "all-voice-models").click();
  await s.locator(`[data-model="${used.id}"] .v-in-use`).waitFor();
  await s.locator("#settings-main[data-bar]").waitFor();
  expect(await s.evaluate(WIDER)).toBe(0);
}, T);

test("the smallest window holds every mode without a sideways scroll", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openVoice(e);
  await s.setViewportSize({ width: 720, height: 520 });
  for (const mode of ["Manual", "Cloud", "Easy"]) {
    await s.locator('.v-setup label', { hasText: mode }).click();
    await waitFor(`${mode} saved`, async () => (await saved(e)).mode === mode.toLowerCase() || undefined);
    expect({ mode, wider: await s.evaluate(WIDER) }).toEqual({ mode, wider: 0 });
    expect(await s.locator('#settings-main .st-page[data-tab="voice"] .v-page [data-setting]').evaluateAll((all) => all.at(-1)?.getAttribute("data-setting"))).toBe("voice-models");
    for (const page of ["languages", "listens", "speaks", "speaks-first"]) {
      await openInner(s, page);
      expect({ mode, page, wider: await s.evaluate(WIDER), cut: await s.evaluate(CUT) }).toEqual({ mode, page, wider: 0, cut: 0 });
      await s.locator("#settings-back").click();
    }
  }
}, T);

const IN_WINDOW = `(() => {
  const panel = document.querySelector(".dd-panel[data-open]");
  const p = panel.getBoundingClientRect();
  const at = panel.querySelector("[data-active]")?.getBoundingClientRect();
  return {
    inside: p.left >= 8 && p.top >= 8 && p.right <= innerWidth - 8 && p.bottom <= innerHeight - 8,
    wider: [panel, ...panel.querySelectorAll(".dd-list, .dd-label, .dd-note")].filter((n) => n.scrollWidth > n.clientWidth).length,
    active: at === undefined || (at.top >= p.top && at.bottom <= p.bottom),
    rows: panel.querySelector(".dd-list").clientHeight >= 50,
  };
})()`;

test("in the smallest window every list of the page stays inside it and cuts no text", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openVoice(e);
  await s.setViewportSize({ width: 640, height: 480 });
  const look = async (name: string, on = control(s, name)): Promise<void> => {
    await on.click();
    await s.locator(".dd-panel[data-open] [data-pick]").first().waitFor();
    const seen: unknown = await s.evaluate(IN_WINDOW);
    expect([name, seen]).toEqual([name, { inside: true, wider: 0, active: true, rows: true }]);
    await s.keyboard.press("Escape");
    await s.locator(".dd-panel[data-open]").waitFor({ state: "detached" });
  };
  await s.locator(".v-setup label", { hasText: "Manual" }).click();
  await openInner(s, "languages");
  for (const name of ["menu listen en", "menu speak en", "add-language"]) await look(name);
  await look("the voices of English", speaker(s));
  await s.locator("#settings-back").click();
}, T);

test("news while a list is open moves nothing in it: the place, the words and the caret stay, and Listen answers the keyboard", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openVoice(e);
  await s.locator(".v-setup label", { hasText: "Manual" }).click();
  await openInner(s, "languages");
  await speaker(s).click();
  await s.keyboard.press("End");
  await s.keyboard.press("ArrowRight");
  const place = (): Promise<unknown> => s.evaluate(`(() => { const l = document.querySelector(".dd-panel[data-open] .dd-list"); return [l.scrollTop > 0, l.scrollTop, l.querySelector("[data-active]")?.dataset.pick]; })()`);
  const before = await place();
  await s.keyboard.press("Enter");
  await s.locator(".dd-side[data-on] button", { hasText: "No sample yet" }).waitFor();
  expect(await place()).toEqual(before);
  expect((await saved(e)).speakers).toBeUndefined();
  await s.keyboard.press("Escape");
  await s.locator("#settings-back").click();

  await s.locator(".v-setup label", { hasText: "Cloud" }).click();
  await openVoiceService(s, "northwind");
  await control(s, "service northwind").filter({ hasText: /^Connect$/ }).click();
  await waitFor("the service saved", async () => (await saved(e)).cloud?.services.includes("northwind") || undefined);
  await backToVoice(s);
  await openInner(s, "speaks");
  await control(s, "use service northwind v3").waitFor();
  await control(s, "find-voice").click();
  await s.keyboard.type("abcd");
  await s.keyboard.press("ArrowLeft");
  await s.keyboard.press("ArrowLeft");
  await e.context.route((u) => u.pathname === "/settings/voice-services", (route) => (route.request().method() === "GET" ? route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { services: [{ ...CLOUD_SERVICES[0], label: "Renamed" }] } }) : route.fallback()));
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await s.getByRole("heading", { name: "Renamed" }).waitFor();
  await s.keyboard.type("X");
  expect(await s.evaluate("[document.activeElement.name, document.activeElement.value]")).toEqual(["find-voice", "abXcd"]);
}, T);

test("Listens, Speaks and Languages open from the whole row on Voice, from search too, and Back puts the keyboard on the row it came from", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openVoice(e);
  const title = s.locator("#settings-title");
  for (const [row, name] of [["languages", "Languages"], ["listens", "Listens"], ["speaks", "Speaks"]] as const) {
    await control(s, `open ${row}`).press("Enter");
    await title.getByText(name, { exact: true }).waitFor();
    await s.locator("#settings-back").getByText("Voice and language").waitFor();
    await s.locator("#settings-back").press("Enter");
    await waitFor(`the row of ${name} focused`, async () => (await s.evaluate("document.activeElement.name")) === `open ${row}` || undefined);
  }
  for (const [typed, option, lands] of [["reply language", "Reply language", "Languages"], ["quiet hours", "Quiet hours", "When Engine speaks first"], ["how the voice sounds", "How the voice sounds", "Speaks"]] as const) {
    await s.getByPlaceholder("Find a setting").fill(typed);
    await s.getByRole("option").filter({ hasText: option }).first().click();
    await title.getByText(lands, { exact: true }).waitFor();
  }
}, T);

test("in the smallest window the rows of who listens and who speaks stay on one line, however many voices speak", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const labels = VOICE_MODELS.filter((m) => m.stage === "tts").map((m) => m.label).sort((a, b) => b.length - a.length);
  const local = (n: number) => labels.slice(0, n).map((name, i) => ({ langs: [`l${i}`], model: { name } }));
  const short = ["ZONOS3-Mini", "Qwen3-TTS"].map((name, i) => ({ langs: [`l${i}`], model: { name } }));
  const away = { langs: ["en"], model: { name: "Ada", via: "Northwind Voice" } };
  let speaks: unknown[] = [];
  await e.context.route((u) => u.pathname === "/settings/voice-models", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const view = (await engineApi<object>(e, "GET", "/settings/voice-models")).body;
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { ...view, speech: { hears: { name: "Parakeet TDT 0.6B v3" }, hearsAgain: [{ lang: "uk", model: { name: "Engine Parakeet" } }], speaks } } });
  });
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 640, height: 480 });
  for (const [now, said] of [[local(1), "on this Mac"], [local(3), "3 voices"], [short, "ZONOS3-Mini, Qwen3-TTS, on this Mac"], [[away, ...local(2)], "3 voices, some with Northwind Voice"]] as const) {
    speaks = [...now];
    await s.reload();
    await s.getByText("Engine connected").waitFor();
    await s.locator('#settings-sidebar .ds-side-item[data-id="voice"]').click();
    const lines = s.locator(':is([name="open listens"], [name="open speaks"]):visible .ds-press-sub');
    await waitFor("who speaks", async () => !(await lines.allTextContents()).some((t) => t.includes("Checking")) || undefined);
    const seen = await lines.evaluateAll((all) => all.map((n) => ({ text: n.textContent ?? "", lines: Math.round(n.getBoundingClientRect().height / Number.parseFloat(n.ownerDocument.defaultView!.getComputedStyle(n).lineHeight)) })));
    expect(seen.map((x) => [x.text, x.lines])).toEqual(seen.map((x) => [x.text, 1]));
    expect(seen[1]?.text).toContain(said);
  }
}, T);
