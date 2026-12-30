import { test, expect } from "bun:test";
import { boundHotkeys, choiceFromPayload, withVoiceOn, fixPalette, persistUsage, withChoice, withRecorded, writeEngineUsage, type UsageChoice } from "./usage.js";
import { defaultColor, type WindowFill } from "@agentic/contracts";
import { CHOSEN_COLOR } from "../appearance/color.test-util.js";
import type { AppearancePref } from "../appearance/prefs.js";
import type { SettingsApiDeps } from "../settings/api.js";
import { DEFAULT_HOTKEYS, type EngineSettings } from "../settings/types.js";

const base = {
  version: 1,
  agent: "default",
  models: { brain: null, fast: null, memory: null },
  endpoints: {},
  voice: { enabled: false, stt: "s", tts: { default: "a", languages: {} }, replyLanguage: "auto" },
  presence: { mode: "orb", character: "ember" },
  hotkeys: { ...DEFAULT_HOTKEYS },
  proactivity: { prepare: "armed", speakFirst: "never", quietHours: { start: "21:00", end: "08:00" }, privatePlace: false, mutedUntil: null, silenced: [] },
} satisfies EngineSettings;

test("both hotkeys are bound whenever voice is on, (hotkeys.rs plan)", () => {
  expect(boundHotkeys(true)).toEqual(["palette", "voice"]);
  expect(boundHotkeys(false)).toEqual(["palette"]);
});

test("choiceFromPayload keeps only voice on and string hotkeys; nothing valid is undefined", () => {
  expect(choiceFromPayload({ voiceOn: true })).toEqual({ voiceOn: true });
  expect(choiceFromPayload({ hotkeys: { voice: "Alt+J", palette: 3, other: "X" } })).toEqual({ hotkeys: { voice: "Alt+J" } });
  for (const bad of [null, "voice", {}, { voiceOn: false }, { voiceOn: "yes" }, { usage: "voice", voiceOff: true }, { hotkeys: { voice: "" } }, { hotkeys: { voice: "A".repeat(65) } }]) {
    expect(choiceFromPayload(bad)).toBeUndefined();
  }
});

test("choiceFromPayload keeps a voice choice; withChoice applies its languages and turns voice on only when told", () => {
  const voice = { add: ["uk" as const], remove: [] };
  expect(choiceFromPayload({ voice })).toEqual({ voice });
  expect(choiceFromPayload({ voice: { add: "uk" } })).toBeUndefined();
  expect(choiceFromPayload({ voiceOn: true, voice: "uk" })).toEqual({ voiceOn: true });
  const s = withChoice(base, { voice });
  expect(s.voice).toEqual({ enabled: false, stt: "s", tts: { default: "a", languages: { uk: "pokka" } }, replyLanguage: "auto" });
  expect(withChoice(s, { voice: { add: [], remove: ["uk"] } })).toEqual(base);
  expect(withChoice(base, { voice: { add: [], remove: [] } })).toEqual(base);
  expect(withChoice(base, { voiceOn: true, voice })).toMatchObject({ voice: { enabled: true, tts: { languages: { uk: "pokka" } } } });
});

test("a memory answer changes only the switches it names", () => {
  expect(choiceFromPayload({ memory: { facts: "on", summaries: 1 } })).toStrictEqual({ memory: { facts: "on" } });
  const stored: EngineSettings = { ...base, memory: { facts: null, summaries: "on", since: 7 } };
  expect(withChoice(stored, { memory: { facts: "on" } })).toStrictEqual({ ...stored, memory: { facts: "on", summaries: "on", since: 7 } });
  expect(withChoice(stored, { voiceOn: true }).memory).toStrictEqual(stored.memory);
});

test("withChoice: nothing in the first run turns voice off, moves a shortcut or touches the stored main way", () => {
  const custom = { palette: "Alt+K", voice: "F5" };
  for (const hotkeys of [DEFAULT_HOTKEYS, custom]) {
    for (const usage of ["both", "keyboard", "voice"] as const) {
      const s = { ...base, usage, hotkeys };
      expect(withChoice(s, { voiceOn: true })).toEqual({ ...s, voice: { ...s.voice, enabled: true } });
      const on = { ...s, voice: { ...s.voice, enabled: true } };
      expect(withChoice(on, { memory: { facts: "on" } }).voice.enabled).toBe(true);
    }
  }
  expect(base.voice.enabled).toBe(false);
});

test("withChoice: a recorded shortcut changes only itself", () => {
  const hk = withChoice(base, { hotkeys: { voice: "Alt+J" } });
  expect(hk.hotkeys).toEqual({ ...DEFAULT_HOTKEYS, voice: "Alt+J" });
  expect(hk.voice.enabled).toBe(false);
  expect(hk).not.toHaveProperty("usage");
  expect(withChoice(base, { voiceOn: true, hotkeys: { voice: "Alt+J" } }).hotkeys).toEqual({ ...DEFAULT_HOTKEYS, voice: "Alt+J" });
});

test("a recorded shortcut never leaves both on one key, and a bare key never opens the window", () => {
  expect(withRecorded({ palette: "Alt+K", voice: "F5" }, { voice: "Alt+K" })).toEqual({ palette: "Alt+Shift+Space", voice: "Alt+K" });
  expect(withRecorded({ palette: "F5", voice: "F6" }, {})).toEqual({ palette: "F5", voice: "F6" });
  expect(fixPalette({ palette: "F5", voice: "Alt+Shift+Space" })).toEqual({ palette: "CommandOrControl+Shift+Space", voice: "Alt+Shift+Space" });
  expect(fixPalette({ palette: "Alt+K", voice: "Alt+K" }).palette).toBe("Alt+Shift+Space");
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
    { voiceOn: true },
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
    { memory: { facts: "off" } },
  );
  expect(ok).toBe(false);
  expect(calls).toBe(20);
  expect(applied).toBe(0);
});

test("persistUsage stops at once when the Engine refuses (bad token, invalid settings)", async () => {
  let calls = 0;
  const ok = await persistUsage(
    { write: () => { calls += 1; return Promise.resolve("refused"); }, apply: () => {}, wait: () => Promise.resolve() },
    { voiceOn: true },
  );
  expect(ok).toBe(false);
  expect(calls).toBe(1);
});

test("persistUsage asks for the choice's voice models once stored, even when the save changed nothing", async () => {
  const asked: unknown[] = [];
  const deps = (outcome: "ok" | "refused") => ({
    write: () => Promise.resolve(outcome),
    apply: () => {},
    wait: () => Promise.resolve(),
    download: (v: unknown) => { asked.push(v); },
  });
  const voice = { add: ["uk" as const], remove: [] };
  expect(await persistUsage(deps("ok"), { voice })).toBe(true);
  expect(asked).toEqual([voice]);
  await persistUsage(deps("ok"), { voiceOn: true });
  await persistUsage(deps("refused"), { voice });
  expect(asked.length).toBe(1);
});

const CORAL: WindowFill = { dots: [{ h: 35, s: 0.85 }], intensity: 0.4, grain: 0.7 };

test("choiceFromPayload takes a whole colour and refuses what is none", () => {
  expect(choiceFromPayload({ fill: CORAL })).toEqual({ fill: CORAL });
  for (const fill of [undefined, null, "Coral", {}, { dots: [] }, { ...CORAL, dots: [{ h: 35, s: 2 }] }]) expect(choiceFromPayload({ fill })).toBeUndefined();
});

test("a picked colour is stored for the windows alone: colours per kind, the inner panel, the theme and the pill stay", async () => {
  const appearance: AppearancePref = { theme: "dark", pill: { position: "custom", custom: { x: 0.2, y: 0.4 }, style: "compact" }, color: CHOSEN_COLOR };
  const engine = slowEngine({ ...base, appearance });
  engine.release();
  expect(await writeEngineUsage(engine.api, { fill: CORAL })).toBe("ok");
  const coloured = { ...appearance, color: { ...CHOSEN_COLOR, fills: { ...CHOSEN_COLOR.fills, windows: CORAL } } };
  expect(engine.stored()).toEqual({ ...base, appearance: coloured });
  expect(await writeEngineUsage(engine.api, { fill: CORAL })).toBe("ok");
  expect(await writeEngineUsage(engine.api, { memory: { facts: "off" } })).toBe("ok");
  expect(engine.stored().appearance).toEqual(coloured);
  expect(engine.methods.filter((method) => method === "PUT")).toHaveLength(2);
});

test("on a first start a picked colour is worn everywhere and leaves the inner panel unchosen; answers without one store none", async () => {
  const engine = slowEngine(base);
  engine.release();
  await writeEngineUsage(engine.api, { memory: { facts: "off" } });
  expect(engine.stored().appearance).toBeUndefined();
  await writeEngineUsage(engine.api, { fill: CORAL });
  expect(engine.stored().appearance?.color).toEqual({ ...defaultColor(), fills: { ...defaultColor().fills, windows: CORAL } });
});

test("withVoiceOn changes only voice.enabled, and nothing when it is already on", () => {
  const on = withVoiceOn(base);
  expect(on).toEqual({ ...base, voice: { ...base.voice, enabled: true } });
  expect(withVoiceOn(on)).toBe(on);
});

function slowEngine(start: EngineSettings) {
  let stored = start;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const methods: string[] = [];
  const view = () => new Response(JSON.stringify({ settings: stored, status: {}, catalog: {} }), { status: 200 });
  const api: SettingsApiDeps = {
    baseUrl: "http://engine",
    token: "t",
    fetchFn: async (_u, init) => {
      const method = init?.method ?? "GET";
      methods.push(method);
      if (method !== "PUT") return view();
      await gate;
      stored = JSON.parse(String(init?.body)) as EngineSettings;
      return view();
    },
  };
  return { api, methods, release, stored: () => stored };
}

test("what the stored settings say about the main way stays as it was, and a second save of the same picks writes nothing", async () => {
  const engine = slowEngine({ ...base, usage: "keyboard" });
  engine.release();
  const picks: UsageChoice = { voiceOn: true, voice: { add: [], remove: [] }, hotkeys: { voice: "Alt+J" } };
  expect(await writeEngineUsage(engine.api, picks)).toBe("ok");
  expect(engine.stored()).toEqual({ ...base, usage: "keyboard", voice: { ...base.voice, enabled: true }, hotkeys: { ...DEFAULT_HOTKEYS, voice: "Alt+J" } });
  expect(await writeEngineUsage(engine.api, picks)).toBe("ok");
  expect(engine.methods).toEqual(["GET", "PUT", "GET"]);
});
