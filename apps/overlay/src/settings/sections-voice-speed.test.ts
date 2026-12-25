import { afterEach, expect, test } from "bun:test";
import type { SpeechSpeed } from "@agentic/contracts";
import { createSettingsController } from "./controller.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import { voiceLive } from "./voice/voice-page.test-util.js";

let root: HTMLElement | null = null;
afterEach(() => { root?.remove(); root = null; });

async function open(speed?: SpeechSpeed) {
  const view = sampleView();
  if (speed !== undefined) view.settings.voice.speed = speed;
  const engine = revisioned(view);
  const host = document.createElement("div");
  root = host;
  document.body.appendChild(host);
  const api = { fetchFn: engine.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
  const c = createSettingsController({ api, root: host, voice: voiceLive(api) });
  await c.load();
  const speeds = () => [...host.querySelectorAll<HTMLInputElement>("[aria-label='Speaking speed'] input")];
  return { c, engine, host, speeds, chosen: () => speeds().filter((i) => i.checked).map((i) => i.parentElement?.textContent) };
}

test("Speaking speed is Slow, Normal or Fast, and Normal when the settings do not name one", async () => {
  const s = await open();
  expect(s.speeds().map((i) => i.parentElement?.textContent)).toEqual(["Slow", "Normal", "Fast"]);
  expect(s.chosen()).toEqual(["Normal"]);
  expect(s.c.unsaved()).toBe(false);
});

test("a chosen speed is saved on its own and the keyboard stays on it", async () => {
  const s = await open("slow");
  expect(s.chosen()).toEqual(["Slow"]);
  s.speeds()[2]!.focus();
  s.speeds()[2]!.click();
  await s.c.flush();
  expect(s.engine.get().voice.speed).toBe("fast");
  expect(s.chosen()).toEqual(["Fast"]);
  expect(document.activeElement).toBe(s.speeds()[2]!);
});

test("a click on the words Speaking speed changes nothing", async () => {
  const s = await open();
  [...s.host.querySelectorAll<HTMLElement>(".field-label")].find((l) => l.textContent === "Speaking speed")!.click();
  expect(s.chosen()).toEqual(["Normal"]);
  expect(s.c.unsaved()).toBe(false);
});
