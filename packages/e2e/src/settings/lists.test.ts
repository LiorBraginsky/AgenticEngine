import { afterAll, afterEach, expect, test } from "bun:test";
import { recommendedVoice, type SettingsView } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { PAGE_IDS, tabOf, type PageId } from "../../../../apps/overlay/src/settings/page-list.js";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";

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

async function openSettings(e: Engine): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  return s;
}

async function show(s: Page, id: PageId): Promise<void> {
  await s.locator(`#settings-sidebar .ds-side-item[data-id="${tabOf(id)}"]`).click();
  if (id !== tabOf(id)) await openInner(s, id);
}

const replyLanguage = async (e: Engine): Promise<string> => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.voice.replyLanguage;
const reaches = (e: Engine, language: string): Promise<true> => waitFor(`${language} saved`, async () => (await replyLanguage(e)) === language || undefined);
const focused = (s: Page, selector: string): Promise<boolean> => s.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(selector)})`);

test("the reply language is picked by keyboard and by mouse, reaches the engine, and the keyboard stays on it", async () => {
  const e = (engine = await startFull());
  const s = await openSettings(e);
  await show(s, "languages");
  const control = 'button[name="replyLanguage"]';
  const reply = s.locator(control);
  const list = s.getByRole("listbox", { name: "Reply language" });

  await reply.focus();
  await s.keyboard.press("Enter");
  await list.waitFor();
  await s.keyboard.type("Укр");
  await s.keyboard.press("Enter");
  await reaches(e, "uk");
  await s.getByText("Saved", { exact: true }).waitFor();
  expect(await reply.getAttribute("aria-label")).toBe("Reply language: Ukrainian");
  expect([await focused(s, control), await list.isVisible()]).toEqual([true, false]);

  await reply.click();
  await list.getByRole("option", { name: "Polish" }).click();
  await reaches(e, "pl");
  await waitFor("the list to show Polish", async () => (await reply.getAttribute("aria-label")) === "Reply language: Polish" || undefined);
  expect([await focused(s, control), await list.isVisible()]).toEqual([true, false]);

  await s.locator('[data-setting="reply-language"] .field-label').click();
  expect([await list.isVisible(), await replyLanguage(e)]).toEqual([false, "pl"]);
}, T);

test("no Settings page opens a list of the system, and the old ones are all here", async () => {
  const e = (engine = await startFull());
  const s = await openSettings(e);
  await s.locator('[name="memory-model"]').waitFor({ state: "attached" });
  await s.locator(".cx-tools").first().waitFor({ state: "attached" });
  const found: Partial<Record<PageId, string[]>> = {};
  for (const id of PAGE_IDS) {
    await show(s, id);
    if (id === "get-models" || id === "add-for-tasks") await s.locator('[name="model-sort"]:visible').waitFor();
    expect({ id, native: await s.locator("#settings-main select:visible").count() }).toEqual({ id, native: 0 });
    const names = await s.locator("#settings-main .dd-trigger:visible").evaluateAll((all) => all.map((n) => n.getAttribute("name") ?? ""));
    if (names.length > 0) found[id] = names;
  }
  expect(found).toEqual({ voice: ["microphone-silence"], languages: ["add-language", "replyLanguage"], speaks: [`menu voice-language speaks ${recommendedVoice("en")}`], memory: ["memory-model"], "get-models": ["model-sort"], "add-for-tasks": ["model-sort"], spending: ["limit-total"], limits: ["limit-task", "limit-conversation", "limit-memory"], advanced: ["provider-brain", "endpoint-brain", "provider-memory", "provider-fast"] });
  expect(await s.locator("#settings-main select").count()).toBe(0);
}, T);
