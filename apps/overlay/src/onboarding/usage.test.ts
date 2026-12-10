import { test, expect } from "bun:test";
import { hotkeysFor, parseUsage, persistUsage, withUsage } from "./usage.js";
import { DEFAULT_HOTKEYS, type EngineSettings } from "../settings/types.js";

const base = {
  version: 1,
  agent: "default",
  models: { brain: null, fast: null, memory: null },
  endpoints: {},
  voice: { enabled: false, stt: "s", tts: { default: "a", languages: {} }, replyLanguage: "auto" },
  presence: { mode: "orb", character: "ember" },
  hotkeys: { ...DEFAULT_HOTKEYS },
  proactivity: { remember: "armed", prepare: "armed", speakFirst: "never", quietHours: { start: "21:00", end: "08:00" } },
} satisfies EngineSettings;

test("each usage mode names the hotkeys it binds", () => {
  expect(hotkeysFor("keyboard")).toEqual(["palette"]);
  expect(hotkeysFor("voice")).toEqual(["palette", "voice"]); // the shell always binds the palette hotkey
  expect(hotkeysFor("both")).toEqual(["palette", "voice"]);
});

test("parseUsage accepts only known modes", () => {
  expect(parseUsage("voice")).toBe("voice");
  for (const bad of [undefined, null, "Voice", 1, {}]) expect(parseUsage(bad)).toBeUndefined();
});

test("voice and both turn voice on; keyboard leaves it as it was", () => {
  expect(withUsage(base, "voice")).toMatchObject({ usage: "voice", voice: { enabled: true } });
  expect(withUsage(base, "both")).toMatchObject({ usage: "both", voice: { enabled: true } });
  expect(withUsage(base, "keyboard")).toMatchObject({ usage: "keyboard", voice: { enabled: false } });
  const on = { ...base, voice: { ...base.voice, enabled: true } };
  expect(withUsage(on, "keyboard").voice.enabled).toBe(true);
  // Nothing else changes, and the input is not mutated.
  expect(withUsage(base, "voice").hotkeys).toEqual(base.hotkeys);
  expect(base.voice.enabled).toBe(false);
});

test("persistUsage retries while the engine is not up, then applies the hotkeys once", async () => {
  const waits: number[] = [];
  let calls = 0;
  let applied = 0;
  const ok = await persistUsage(
    {
      write: () => Promise.resolve(++calls >= 3 ? "ok" : "unreachable"),
      apply: () => { applied += 1; },
      wait: (ms) => { waits.push(ms); return Promise.resolve(); },
    },
    "voice",
  );
  expect(ok).toBe(true);
  expect(calls).toBe(3);
  expect(waits).toEqual([500, 1000]);
  expect(waits.every((w) => w <= 4000)).toBe(true);
  expect(applied).toBe(1);
});

test("persistUsage gives up after its attempts and does not apply", async () => {
  let calls = 0;
  let applied = 0;
  const ok = await persistUsage(
    { write: () => { calls += 1; return Promise.resolve("unreachable"); }, apply: () => { applied += 1; }, wait: () => Promise.resolve() },
    "keyboard",
  );
  expect(ok).toBe(false);
  expect(calls).toBe(20);
  expect(applied).toBe(0);
});

test("persistUsage stops at once when the Engine refuses (bad token, invalid settings)", async () => {
  let calls = 0;
  const ok = await persistUsage(
    { write: () => { calls += 1; return Promise.resolve("refused"); }, apply: () => {}, wait: () => Promise.resolve() },
    "voice",
  );
  expect(ok).toBe(false);
  expect(calls).toBe(1);
});
