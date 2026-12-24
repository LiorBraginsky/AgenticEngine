import { test, expect } from "bun:test";
import { boundHotkeys, choiceFromPayload, withVoiceOn, fixPalette, mainWayOf, openMainWay, parseUsage, persistUsage, withChoice, withRecorded, writeEngineUsage } from "./usage.js";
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

test("both hotkeys are bound whenever voice is on, whatever the main way (hotkeys.rs plan)", () => {
  expect(boundHotkeys(true)).toEqual(["palette", "voice"]);
  expect(boundHotkeys(false)).toEqual(["palette"]);
});

test("mainWayOf: \"voice\" is Talk; the rest is Type; never inferred from the keys", () => {
  expect(mainWayOf("voice")).toBe("voice");
  expect(mainWayOf("keyboard")).toBe("keyboard");
  expect(mainWayOf("both")).toBe("keyboard");
  expect(mainWayOf(undefined)).toBe("keyboard");
});

test("parseUsage accepts only known modes", () => {
  expect(parseUsage("voice")).toBe("voice");
  for (const bad of [undefined, null, "Voice", 1, {}]) expect(parseUsage(bad)).toBeUndefined();
});

test("choiceFromPayload keeps only a main way and string hotkeys; nothing valid is undefined", () => {
  expect(choiceFromPayload({ usage: "voice" })).toEqual({ usage: "voice" });
  expect(choiceFromPayload({ hotkeys: { voice: "Alt+J", palette: 3, other: "X" } })).toEqual({ hotkeys: { voice: "Alt+J" } });
  for (const bad of [null, "voice", {}, { usage: "both" }, { hotkeys: { voice: "" } }, { hotkeys: { voice: "A".repeat(65) } }]) {
    expect(choiceFromPayload(bad)).toBeUndefined();
  }
});

test("choiceFromPayload keeps a voice choice; withChoice applies only the models picked in it", () => {
  const voice = { languages: ["uk" as const], stt: "parakeet-tdt-0.6b-v3-uk", voices: { uk: "holos-uk" } };
  expect(choiceFromPayload({ voice })).toEqual({ voice });
  expect(choiceFromPayload({ voice: { stt: "x" } })).toBeUndefined();
  expect(choiceFromPayload({ usage: "voice", voice: "uk" })).toEqual({ usage: "voice" });
  const s = withChoice(base, { voice });
  expect(s.voice).toEqual({ enabled: false, stt: "parakeet-tdt-0.6b-v3-uk", tts: { default: "a", languages: { uk: "holos-uk" } }, replyLanguage: "auto" });
  expect(s.hotkeys).toEqual(base.hotkeys);
  expect(s.usage).toBeUndefined();
  expect(withChoice(base, { voice: { languages: ["en", "uk"], voices: {} } })).toEqual(base);
  expect(withChoice(base, { usage: "voice", voice: { languages: ["en"], stt: "parakeet-tdt-0.6b-v3", voices: {} } })).toMatchObject({ usage: "voice", voice: { enabled: true, stt: "parakeet-tdt-0.6b-v3" } });
});

test("a memory answer changes only the switches it names", () => {
  expect(choiceFromPayload({ memory: { facts: "on", summaries: 1 } })).toStrictEqual({ memory: { facts: "on" } });
  const stored: EngineSettings = { ...base, memory: { facts: null, summaries: "on", since: 7 } };
  expect(withChoice(stored, { memory: { facts: "on" } })).toStrictEqual({ ...stored, memory: { facts: "on", summaries: "on", since: 7 } });
  expect(withChoice(stored, { usage: "keyboard" }).memory).toStrictEqual(stored.memory);
});

test("withChoice: a pick never moves a shortcut; Talk turns voice on, Type leaves voice as it was", () => {
  const custom = { palette: "Alt+K", voice: "F5" };
  const swapped = { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" };
  for (const hotkeys of [DEFAULT_HOTKEYS, custom, swapped]) {
    for (const usage of ["both", "keyboard", "voice"] as const) {
      const s = { ...base, usage, hotkeys };
      expect(withChoice(s, { usage: "voice" })).toEqual({ ...s, usage: "voice", voice: { ...s.voice, enabled: true } });
      expect(withChoice(s, { usage: "keyboard" })).toEqual({ ...s, usage: "keyboard" });
    }
  }
  const on = { ...base, voice: { ...base.voice, enabled: true } };
  expect(withChoice(on, { usage: "keyboard" }).voice.enabled).toBe(true);
  expect(base.voice.enabled).toBe(false);
});

test("voiceOff takes back a Talk that was only tried; anything but true is ignored", () => {
  const on = { ...base, voice: { ...base.voice, enabled: true } };
  const undo = choiceFromPayload({ usage: "keyboard", voiceOff: true })!;
  expect(undo).toEqual({ usage: "keyboard", voiceOff: true });
  expect(withChoice(on, undo).voice.enabled).toBe(false);
  expect(choiceFromPayload({ usage: "keyboard", voiceOff: "yes" })).toEqual({ usage: "keyboard" });
});

test("withChoice: a recorded shortcut changes only its own way, whatever is picked", () => {
  const hk = withChoice(base, { hotkeys: { voice: "Alt+J" } });
  expect(hk.hotkeys).toEqual({ ...DEFAULT_HOTKEYS, voice: "Alt+J" });
  expect(hk.voice.enabled).toBe(false);
  expect(hk).not.toHaveProperty("usage");
  expect(withChoice(base, { usage: "voice", hotkeys: { voice: "Alt+J" } }).hotkeys).toEqual({ ...DEFAULT_HOTKEYS, voice: "Alt+J" });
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
    { usage: "voice" },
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
    { usage: "keyboard" },
  );
  expect(ok).toBe(false);
  expect(calls).toBe(20);
  expect(applied).toBe(0);
});

test("persistUsage stops at once when the Engine refuses (bad token, invalid settings)", async () => {
  let calls = 0;
  const ok = await persistUsage(
    { write: () => { calls += 1; return Promise.resolve("refused"); }, apply: () => {}, wait: () => Promise.resolve() },
    { usage: "voice" },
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
  const voice = { languages: ["en" as const], voices: {} };
  expect(await persistUsage(deps("ok"), { voice })).toBe(true);
  expect(asked).toEqual([voice]);
  await persistUsage(deps("ok"), { usage: "voice" });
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
  expect(await writeEngineUsage(engine.api, { usage: "keyboard" })).toBe("ok");
  expect(engine.stored().appearance).toEqual(coloured);
  expect(engine.methods.filter((method) => method === "PUT")).toHaveLength(2);
});

test("on a first start a picked colour is worn everywhere and leaves the inner panel unchosen; answers without one store none", async () => {
  const engine = slowEngine(base);
  engine.release();
  await writeEngineUsage(engine.api, { usage: "keyboard" });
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
  return { api, methods, release, stored: () => stored, voiceOn: () => stored.voice.enabled };
}

test("onboarding's Talk: the pick stores voice on, and only then does the pill open", async () => {
  const engine = slowEngine(base);
  const stored = persistUsage(
    { write: (c) => writeEngineUsage(engine.api, c), apply: () => {}, wait: () => Promise.resolve() },
    { usage: "voice" },
  );
  const opened: boolean[] = [];
  const opens = new Promise<void>((r) => {
    openMainWay("voice", stored, { voice: () => { opened.push(engine.voiceOn()); r(); }, keyboard: () => { throw new Error("not Type"); } });
  });
  await Promise.resolve();
  expect(opened).toEqual([]);
  engine.release();
  await opens;
  expect(opened).toEqual([true]);
  expect(engine.methods).toEqual(["GET", "PUT"]);
});

test("onboarding's Talk: a write that failed still opens the pill (it then says voice is off); Type opens at once", async () => {
  const opened: string[] = [];
  const open = { voice: () => opened.push("voice"), keyboard: () => opened.push("keyboard") };
  openMainWay("keyboard", new Promise<never>(() => {}), open);
  expect(opened).toEqual(["keyboard"]);
  await new Promise<void>((r) => { openMainWay("voice", Promise.reject(new Error("refused")), { ...open, voice: () => { opened.push("voice"); r(); } }); });
  expect(opened).toEqual(["keyboard", "voice"]);
});
