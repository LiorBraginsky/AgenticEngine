import { test, expect } from "bun:test";
import { boundHotkeys, choiceFromPayload, withVoiceOn, fixPalette, mainWayOf, openMainWay, parseUsage, persistUsage, swapHotkeys, withChoice, withMainWay, writeEngineUsage } from "./usage.js";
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
  proactivity: { remember: "armed", prepare: "armed", speakFirst: "never", quietHours: { start: "21:00", end: "08:00" }, privatePlace: false, mutedUntil: null, silenced: [] },
} satisfies EngineSettings;

test("both hotkeys are bound whenever voice is on, whatever the main way (hotkeys.rs plan)", () => {
  expect(boundHotkeys(true)).toEqual(["palette", "voice"]);
  expect(boundHotkeys(false)).toEqual(["palette"]); // PageUp stays free for other apps while voice is off
});

test("mainWayOf: \"voice\" is Talk; the rest is Type; never inferred from the keys", () => {
  expect(mainWayOf("voice")).toBe("voice");
  expect(mainWayOf("keyboard")).toBe("keyboard");
  expect(mainWayOf("both")).toBe("keyboard");
  expect(mainWayOf(undefined)).toBe("keyboard");
});

test("review: from the old \"both\" with voice on, picking Type swaps nothing (⌘⇧Space keeps the window)", () => {
  const both = { ...base, usage: "both" as const, voice: { ...base.voice, enabled: true } };
  const t = withMainWay(both, "keyboard");
  expect(t.hotkeys).toEqual(both.hotkeys);
  expect(t.usage).toBe("keyboard");
  expect(withMainWay(both, "voice").hotkeys?.voice).toBe("CommandOrControl+Shift+Space");
});

test("parseUsage accepts only known modes", () => {
  expect(parseUsage("voice")).toBe("voice");
  for (const bad of [undefined, null, "Voice", 1, {}]) expect(parseUsage(bad)).toBeUndefined();
});

test("choiceFromPayload keeps only a main way and string hotkeys; nothing valid is undefined", () => {
  expect(choiceFromPayload({ usage: "voice" })).toEqual({ usage: "voice" });
  expect(choiceFromPayload({ hotkeys: { voice: "Alt+J", palette: 3, other: "X" } })).toEqual({ hotkeys: { voice: "Alt+J" } });
  // "both" is no longer a pick onboarding can send.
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
  // Languages with no model picked change nothing: the Engine's own models stay.
  expect(withChoice(base, { voice: { languages: ["en", "uk"], voices: {} } })).toEqual(base);
  // With Talk: voice on, keys swapped, and the picked model.
  expect(withChoice(base, { usage: "voice", voice: { languages: ["en"], stt: "parakeet-tdt-0.6b-v3", voices: {} } })).toMatchObject({ usage: "voice", voice: { enabled: true, stt: "parakeet-tdt-0.6b-v3" } });
});

test("withChoice: Talk swaps on the Engine's own keys and turns voice on; recorded keys go on their card", () => {
  expect(withChoice(base, { usage: "voice" })).toMatchObject({ usage: "voice", voice: { enabled: true }, hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } });
  expect(withChoice(base, { usage: "keyboard" })).toMatchObject({ usage: "keyboard", voice: { enabled: false }, hotkeys: DEFAULT_HOTKEYS });
  const on = { ...base, voice: { ...base.voice, enabled: true } };
  expect(withChoice(on, { usage: "keyboard" }).voice.enabled).toBe(true);
  const hk = withChoice(base, { hotkeys: { voice: "Alt+J" } });
  expect(hk.hotkeys).toEqual({ ...DEFAULT_HOTKEYS, voice: "Alt+J" });
  expect(hk.voice.enabled).toBe(false); // a shortcut alone turns nothing on
  expect(hk).not.toHaveProperty("usage");
  // Review: custom keys the widget never saw are swapped, not replaced by defaults.
  const custom = { ...base, usage: "keyboard" as const, hotkeys: { palette: "Alt+K", voice: "F5" } };
  expect(withChoice(custom, { usage: "voice" }).hotkeys).toEqual({ palette: "Alt+Shift+Space", voice: "Alt+K" });
  // Already Talk: picking Talk changes no key.
  const talk = { ...base, usage: "voice" as const, hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } };
  expect(withChoice(talk, { usage: "voice" }).hotkeys).toEqual(talk.hotkeys);
  expect(base.voice.enabled).toBe(false); // not mutated
});

test("swapHotkeys: the main shortcut moves to the other way; a bare key never opens the window", () => {
  expect(swapHotkeys({ palette: "Alt+K", voice: "Control+Alt+J" })).toEqual({ palette: "Control+Alt+J", voice: "Alt+K" });
  expect(swapHotkeys(DEFAULT_HOTKEYS)).toEqual({ palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" });
  // ⌥⇧Space already on voice: the window falls back to the default.
  expect(fixPalette({ palette: "F5", voice: "Alt+Shift+Space" })).toEqual({ palette: "CommandOrControl+Shift+Space", voice: "Alt+Shift+Space" });
  expect(fixPalette({ palette: "Alt+K", voice: "Alt+K" }).palette).toBe("Alt+Shift+Space");
});

test("withMainWay (Settings) swaps only on a real change, never switches voice, and a round trip restores the keys", () => {
  const kb = { ...base, usage: "keyboard" as const };
  expect(kb.voice.enabled).toBe(false);
  const talk = withMainWay(kb, "voice");
  // Voice on/off is its own setting: picking Talk here changes only the main way and its keys.
  expect(talk).toEqual({ ...kb, usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } });
  expect(talk.voice.enabled).toBe(false);
  expect(talk.voice).toBe(kb.voice);
  // Talk with voice already on: it stays on.
  const kbOn = { ...kb, voice: { ...kb.voice, enabled: true } };
  expect(withMainWay(kbOn, "voice").voice.enabled).toBe(true);
  // Type never changes voice, whichever way it was.
  expect(withMainWay(kb, "keyboard").hotkeys).toEqual(kb.hotkeys);
  expect(withMainWay(kb, "keyboard").voice.enabled).toBe(false);
  expect(withMainWay(withMainWay(kbOn, "voice"), "keyboard").voice.enabled).toBe(true);
  // Review: Talk then Type gives back exactly what was there (PageUp included); voice still off.
  expect(withMainWay(talk, "keyboard")).toEqual({ ...kb, hotkeys: DEFAULT_HOTKEYS });
  // Review: a custom window key with PageUp voice: Talk and back gives PageUp back to voice.
  const custom = { ...base, usage: "keyboard" as const, hotkeys: { palette: "Alt+K", voice: "PageUp" } };
  expect(withMainWay(withMainWay(custom, "voice"), "keyboard").hotkeys).toEqual(custom.hotkeys);
  // Review: a key the window can't take (no ⌘/⌃/⌥, e.g. Shift+F5) never moves onto it.
  const shiftF5 = { ...base, usage: "keyboard" as const, hotkeys: { palette: "CommandOrControl+Shift+Space", voice: "Shift+F5" } };
  expect(withMainWay(shiftF5, "voice").hotkeys).toEqual({ palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" });
  // Review: with Talk main, a bare voice key recorded later keeps Talk the main way.
  const talkPgUp = { ...talk, hotkeys: { palette: "Alt+Shift+Space", voice: "PageUp" } };
  expect(withMainWay(talkPgUp, "voice").hotkeys).toEqual(talkPgUp.hotkeys);
});

test("onboarding still turns voice on for Talk, though the Settings pick does not", () => {
  const kb = { ...base, usage: "keyboard" as const };
  expect(withChoice(kb, { usage: "voice" }).voice.enabled).toBe(true);
  expect(withMainWay(kb, "voice").voice.enabled).toBe(false);
  // Both give the same main way and keys; only onboarding sets voice up.
  expect(withChoice(kb, { usage: "voice" })).toEqual({ ...withMainWay(kb, "voice"), voice: { ...kb.voice, enabled: true } });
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
  // "ok" also covers a no-op write: nothing was picked, so nothing is saved and a
  // download-on-save would never fire.
  const voice = { languages: ["en" as const], voices: {} };
  expect(await persistUsage(deps("ok"), { voice })).toBe(true);
  expect(asked).toEqual([voice]);
  await persistUsage(deps("ok"), { usage: "voice" });
  await persistUsage(deps("refused"), { voice });
  expect(asked.length).toBe(1);
});

test("withVoiceOn changes only voice.enabled, and nothing when it is already on", () => {
  const on = withVoiceOn(base);
  expect(on).toEqual({ ...base, voice: { ...base.voice, enabled: true } });
  expect(withVoiceOn(on)).toBe(on);
});

/** An Engine's /settings: GET answers what is stored; a PUT waits for `release` before it stores. */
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
  return { api, methods, release, voiceOn: () => stored.voice.enabled };
}

test("onboarding's Talk: the pick stores voice on, and only then does the pill open", async () => {
  const engine = slowEngine(base); // voice off, as on a fresh install
  const stored = persistUsage(
    { write: (c) => writeEngineUsage(engine.api, c), apply: () => {}, wait: () => Promise.resolve() },
    { usage: "voice" },
  );
  const opened: boolean[] = [];
  const opens = new Promise<void>((r) => {
    openMainWay("voice", stored, { voice: () => { opened.push(engine.voiceOn()); r(); }, keyboard: () => { throw new Error("not Type"); } });
  });
  await Promise.resolve();
  expect(opened).toEqual([]); // the write has not landed: no pill yet
  engine.release();
  await opens;
  expect(opened).toEqual([true]); // the pill's start finds voice on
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
