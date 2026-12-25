import { afterAll, afterEach, expect, test } from "bun:test";
import { DEFAULT_STT, recommendedVoice, type SettingsView } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { SETTINGS } from "../../../../apps/overlay/src/settings/index-of-settings.js";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { startFull } from "./full-settings.js";
import { CLOUD_SERVICES, fakeVoice, installed } from "./voice-fixture.js";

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
const STRAY = `[...document.querySelectorAll("#settings-main .st-page[data-tab=voice] :is(input, select, button), #settings-main .st-page[data-tab=voice-models] :is(input, select, button)")].map((n) => n.closest("[data-setting]")?.dataset.setting ?? n.outerHTML.slice(0, 120))`;
const CUT = `[...document.querySelectorAll(".v-tile")].filter((t) => [...t.querySelectorAll(".v-tile-state button")].some((b) => b.getBoundingClientRect().right > t.getBoundingClientRect().right - 8)).length`;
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
  await control(s, "add-language").click();
  await s.keyboard.type("Pols");
  await s.keyboard.press("Enter");
  await waitFor("Polish saved", async () => (await saved(e)).tts.languages.pl === recommendedVoice("pl") || undefined);
  await s.locator('[data-language="pl"]').waitFor();
  await s.locator('[data-action="undo"]').click();
  await waitFor("Polish gone", async () => (await saved(e)).tts.languages.pl === undefined || undefined);
  expect((await saved(e)).mode).toBe("manual");
}, T);

test("the orb is drawn on the page, and All voice models leads back to its button", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { states: { [DEFAULT_STT]: installed(1615) } });
  const s = await openVoice(e);
  await s.locator(".v-orb .presence-orb").waitFor();
  await s.getByText("Voice models take 1.6 GB on this Mac.").first().waitFor();
  await control(s, "all-voice-models").click();
  await s.getByRole("heading", { name: "All voice models", level: 1 }).waitFor();
  const row = s.locator(`[data-model="${DEFAULT_STT}"]`);
  await row.getByRole("button", { name: /^Delete/ }).click();
  await row.getByText("Free up 1.6 GB?").waitFor();
  await s.locator("#settings-back").click();
  await waitFor("the button focused", async () => (await control(s, "all-voice-models").evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
}, T);

test("Cloud with services: a voice is chosen from the list, the page says where the text goes, and every control is known", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openVoice(e);
  await s.locator('.v-setup label', { hasText: "Cloud" }).click();
  await control(s, "service northwind").click();
  await waitFor("the service saved", async () => (await saved(e)).cloud?.services.includes("northwind") || undefined);
  await control(s, "menu cloud-speak").click();
  await s.getByText("The text of answers goes to Northwind Voice.").waitFor();
  const known: string[] = SETTINGS.map((x) => x.id);
  expect(((await s.evaluate(STRAY)) as string[]).filter((id) => !known.includes(id))).toEqual([]);
  await control(s, "pick northwind v2").click();
  await waitFor("the voice saved", async () => (await saved(e)).cloud?.speak?.name === "Bruno" || undefined);
  expect((await saved(e)).cloud).toEqual({ services: ["northwind"], speak: { service: "northwind", voice: "v2", name: "Bruno" } });
  await control(s, "service own").click();
  await control(s, "service-address").waitFor();
  expect(((await s.evaluate(STRAY)) as string[]).filter((id) => !known.includes(id))).toEqual([]);
}, T);

test("the smallest window holds every mode without a sideways scroll", async () => {
  const e = (engine = await startFull());
  await fakeVoice(e, { services: CLOUD_SERVICES });
  const s = await openVoice(e);
  await s.setViewportSize({ width: 720, height: 520 });
  for (const mode of ["Manual", "Cloud", "Easy"]) {
    await s.locator('.v-setup label', { hasText: mode }).click();
    await waitFor(`${mode} saved`, async () => (await saved(e)).mode === mode.toLowerCase() || undefined);
    expect({ mode, wider: await s.evaluate(WIDER), cut: await s.evaluate(CUT) }).toEqual({ mode, wider: 0, cut: 0 });
    expect(await s.locator('#settings-main .st-page[data-tab="voice"] [data-setting]').evaluateAll((all) => all.at(-1)?.getAttribute("data-setting"))).toBe("voice-models");
  }
}, T);
