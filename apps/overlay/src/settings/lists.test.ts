import { afterEach, expect, test } from "bun:test";
import { listOn, pressKey } from "../ui/dropdown/dropdown.test-util.js";
import type { SettingsApiDeps } from "./api.js";
import { createSettingsController } from "./controller.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import { REPLY_LANGUAGE_NOTE } from "./voice/answers.js";
import { serverPages } from "./server-card.test-util.js";
import { voiceLive } from "./voice/voice-page.test-util.js";

let root: HTMLElement | undefined;
let close = (): void => undefined;
afterEach(() => {
  close();
  root?.remove();
});

async function open(view = sampleView()) {
  const engine = revisioned(view);
  const api: SettingsApiDeps = { fetchFn: engine.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
  root = document.createElement("div");
  document.body.appendChild(root);
  const voice = voiceLive(api);
  close = () => voice.destroy();
  const c = createSettingsController({ api, voice, root, timers: { set: () => 0, clear: () => undefined }, models: serverPages(() => c.draft()) });
  await c.load();
  return { c, root, puts: engine.puts };
}

test("after a choice the keyboard is on the same list again, and its hint and name are on the button a person sees", async () => {
  const s = await open();
  listOn(s.root, "replyLanguage").pick("Ukrainian");
  const { trigger } = listOn(s.root, "replyLanguage");
  expect(document.activeElement === trigger).toBe(true);
  expect([trigger.value, trigger.getAttribute("aria-label")]).toEqual(["uk", "Reply language: Ukrainian"]);
  expect(document.getElementById(trigger.getAttribute("aria-describedby") ?? "")?.textContent).toBe(REPLY_LANGUAGE_NOTE);
  expect(trigger.closest("label")).toBeNull();
  expect(s.root.querySelector(".dd-input[aria-describedby]")).toBeNull();
});

test("a reload without news leaves an open list alone; one with news closes it, chooses nothing and leaves the keyboard on it, also from its search", async () => {
  const view = sampleView();
  view.catalog.replyLanguages = ["auto", "uk", "en", "ru", "cs", "da", "nl", "fr", "de", "it", "pl", "pt", "es"];
  view.catalog.providers.push(...Array.from({ length: 9 }, (_, i) => ({ vendor: `lab-${i}`, label: `Lab ${i}`, connection: "api-key" as const, keyProvider: `lab-${i}`, suggestedModels: [] })));
  const s = await open(view);
  for (const [name, value] of [["replyLanguage", "auto"], ["provider-brain", ""]] as const) {
    const before = listOn(s.root, name);
    before.open();
    pressKey("ArrowDown");
    expect(document.activeElement?.className).toBe("dd-input");
    await s.c.load();
    expect([listOn(s.root, name).trigger === before.trigger, before.isOpen()]).toEqual([true, true]);
    view.status.restartRequired = !view.status.restartRequired;
    await s.c.load();
    const after = listOn(s.root, name);
    expect([after.trigger === before.trigger, document.activeElement === after.trigger]).toEqual([false, true]);
    expect([after.isOpen(), after.trigger.value, s.puts.length]).toEqual([false, value, 0]);
  }
});
