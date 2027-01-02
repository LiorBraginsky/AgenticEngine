import { voicePlan } from "./catalog.js";
import { test, expect } from "bun:test";
import { defaultSettings, EngineSettingsSchema, listAllowedModel, parseSettings, parseSettingsFile } from "./schema.js";

test("defaults follow ADR-0022 and ADR-0020: speak first off, English the only default language, reply language auto", () => {
  const s = defaultSettings();
  expect(s.proactivity).toEqual({ prepare: "armed", speakFirst: "never", quietHours: { start: "21:00", end: "08:00" }, privatePlace: false, mutedUntil: null, silenced: [] });
  expect(s.voice.stt).toBe("whisper-large-v3-turbo");
  expect(s.voice.tts).toEqual({ default: "macos-say", languages: { en: "pokka" } });
  expect(s.voice.replyLanguage).toBe("auto");
  expect(s.voice.enabled).toBe(false);
  expect(s.models).toEqual({ brain: null, fast: null, memory: null });
  expect(s.agent).toBe("default");
});

test("there is no input-language setting: an unknown key is dropped, never stored", () => {
  const r = parseSettings({ voice: { inputLanguage: "uk" } });
  expect(r.ok).toBe(true);
  if (r.ok) expect("inputLanguage" in r.value.voice).toBe(false);
});

test("a partial (older) file gets defaults for every missing section", () => {
  const r = parseSettings({ voice: { replyLanguage: "uk" } });
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.value.voice.replyLanguage).toBe("uk");
    expect(r.value.voice.stt).toBe("whisper-large-v3-turbo");
    expect(r.value.voice.tts.languages).toEqual({ en: "pokka" });
    expect(r.value.presence.mode).toBe("orb");
  }
});

test("the speaking speed is slow, normal or fast; an older file without it speaks at normal", () => {
  expect(parseSettings({ voice: { replyLanguage: "uk" } })).toMatchObject({ ok: true, value: { voice: { speed: "normal" } } });
  for (const speed of ["slow", "normal", "fast"]) expect(parseSettings({ voice: { speed } })).toMatchObject({ ok: true, value: { voice: { speed } } });
  for (const speed of ["faster", 1.2, null]) expect(parseSettings({ voice: { speed } }).ok).toBe(false);
});

test("the microphone goes off after 1, 2, 5 or 10 quiet minutes or never; an older file does not say, and a bad value in the file costs only itself", () => {
  const old = parseSettings({ voice: { replyLanguage: "uk" } });
  expect(old.ok && old.value.voice.silenceMinutes).toBeUndefined();
  for (const silenceMinutes of [1, 2, 5, 10, "never"]) expect(parseSettings({ voice: { silenceMinutes } })).toMatchObject({ ok: true, value: { voice: { silenceMinutes } } });
  expect(parseSettings({ voice: { silenceMinutes: 3 } }).ok).toBe(false);
  const bad = parseSettingsFile({ voice: { silenceMinutes: 3, replyLanguage: "uk" } });
  expect(bad.ok && [bad.value.voice.silenceMinutes, bad.value.voice.replyLanguage]).toStrictEqual([undefined, "uk"]);
});

test("limits are optional money amounts; a save with a bad one is refused, and a bad one in the file costs only itself", () => {
  expect(defaultSettings().limits).toBeUndefined();
  expect(parseSettings({ limits: { usd: { total: 20, task: 2.5 } } })).toMatchObject({ ok: true, value: { limits: { usd: { total: 20, task: 2.5 } } } });
  for (const usd of [0, -1, "5", 1e9]) expect(parseSettings({ limits: { usd: { total: usd } } }).ok).toBe(false);
  const read = (limits: unknown): unknown => {
    const r = parseSettingsFile({ limits, usage: "voice" });
    return r.ok && r.value.usage === "voice" ? JSON.parse(JSON.stringify(r.value.limits ?? null)) : "the file was refused";
  };
  expect(read({ usd: { total: 20, task: -1 }, told: "x" })).toStrictEqual({ usd: { total: 20 } });
  expect(read({ usd: { memory: 5 }, told: { month: "2026-12", usd: { memory: 5 } } })).toStrictEqual({ usd: { memory: 5 }, told: { month: "2026-12", usd: { memory: 5 } } });
  expect(read({ usd: {}, reached: "explode" })).toStrictEqual({ usd: {} });
  expect(read({ usd: {}, reached: "pause", goOn: 1 })).toStrictEqual({ usd: {}, reached: "pause" });
  expect([read(7), read({ usd: 7 })]).toStrictEqual([null, { usd: {} }]);
});

test("model refs are checked with the model layer's parser", () => {
  expect(parseSettings({ models: { brain: "anthropic:claude-haiku-5-5" } }).ok).toBe(true);
  const bad = parseSettings({ models: { brain: "nonsense" } });
  expect(bad.ok).toBe(false);
  const unsupported = parseSettings({ models: { brain: "acme:model-1" } });
  expect(unsupported.ok).toBe(false);
});

test("an openai-compat role must name an endpoint defined in settings", () => {
  expect(parseSettings({ models: { brain: "openai-compat:qwen3:8b@ollama" } }).ok).toBe(true);
  const r = parseSettings({ models: { brain: "openai-compat:qwen3:8b@lmstudio" } });
  expect(r).toEqual({ ok: false, issues: ['models.brain: endpoint "lmstudio" is not defined'] });
});

test("endpoint base URLs: https or loopback http only; localhost and plain http are rejected", () => {
  const ok = parseSettings({ endpoints: { deepseek: { baseUrl: "https://api.deepseek.com/v1", profile: "generic" } } });
  expect(ok.ok).toBe(true);
  for (const baseUrl of ["http://localhost:11434/v1", "http://192.168.1.5:11434/v1", "https://u:p@x.com/v1"]) {
    expect(parseSettings({ endpoints: { x: { baseUrl, profile: "generic" } } }).ok).toBe(false);
  }
  expect(parseSettings({ endpoints: { "Bad Name": { baseUrl: "https://x.com", profile: "generic" } } }).ok).toBe(false);
});

test("voice ids must exist in the catalogue, at the right stage and language", () => {
  expect(parseSettings({ voice: { stt: "whisper-large-v3-turbo" } }).ok).toBe(true);
  const chosen = parseSettings({ voice: { stt: "parakeet-tdt-0.6b-v3" } });
  expect(chosen.ok && chosen.value.voice.stt).toBe("parakeet-tdt-0.6b-v3");
  expect(parseSettings({ voice: { stt: "kokoro-en" } }).ok).toBe(false);
  expect(parseSettings({ voice: { tts: { uk: "kokoro-en" } } }).ok).toBe(false);
  expect(parseSettings({ voice: { tts: { ru: "macos-say" } } }).ok).toBe(true);
  expect(parseSettings({ voice: { tts: { languages: { uk: "kokoro-en" } } } }).ok).toBe(false);
  expect(parseSettings({ voice: { tts: { languages: { ru: "qwen3-tts-ru" } } } }).ok).toBe(true);
});

test("permissions and quiet hours are validated", () => {
  expect(parseSettings({ proactivity: { speakFirst: "always" } }).ok).toBe(false);
  expect(parseSettings({ proactivity: { quietHours: { start: "25:00", end: "08:00" } } }).ok).toBe(false);
  expect(parseSettings({ proactivity: { speakFirst: "armed" } }).ok).toBe(true);
});

test("parseSettings never throws on junk", () => {
  for (const junk of [null, 42, "x", [], { version: 2 }]) {
    expect(parseSettings(junk).ok).toBe(false);
  }
});

test("hotkeys default to ⌘⇧Space (palette) and ⌃⌘O (voice); an older file gets them", () => {
  expect(defaultSettings().hotkeys).toEqual({ palette: "CommandOrControl+Shift+Space", voice: "CommandOrControl+Control+O" });
  const r = parseSettings({ voice: { replyLanguage: "uk" } });
  expect(r.ok && r.value.hotkeys.voice).toBe("CommandOrControl+Control+O");
});

test("hotkeys: canonical accelerators with a real modifier only", () => {
  for (const ok of ["CommandOrControl+K", "Control+Alt+Shift+F5", "Alt+Space", "CommandOrControl+Shift+Period", "Alt+Up"]) {
    expect(parseSettings({ hotkeys: { voice: ok } }).ok).toBe(true);
  }
  for (const ok of ["PageUp", "PageDown", "F1", "F20", "Shift+F5"]) {
    expect(parseSettings({ hotkeys: { voice: ok } }).ok).toBe(true);
    expect(parseSettings({ hotkeys: { palette: ok } }).ok).toBe(false);
  }
  for (const bad of ["Space", "Shift+A", "A", "Home", "Enter", "Shift+Space", "F21", "Shift+Alt+Space", "Alt+Ä", "Alt+", "Alt+Space+K", "alt+space", "Alt+Space; rm"]) {
    expect(parseSettings({ hotkeys: { voice: bad } }).ok).toBe(false);
  }
});

test("hotkeys: the palette and voice keys must differ", () => {
  const r = parseSettings({ hotkeys: { palette: "Alt+Shift+Space", voice: "Alt+Shift+Space" } });
  expect(r).toEqual({ ok: false, issues: ["hotkeys.voice: the voice hotkey must differ from the palette hotkey"] });
});

test("hotkeys: ⌃⌥M stays the mute hotkey", () => {
  const r = parseSettings({ hotkeys: { voice: "Control+Alt+M" } });
  expect(r).toEqual({ ok: false, issues: ["hotkeys.voice: ⌃⌥M is the mute-microphone hotkey"] });
});

const GRAPHITE_FILL = { dots: [{ h: 255, s: 0 }], intensity: 0.8, grain: 0.2 };
const GRAPHITE = {
  same: true,
  fills: { windows: GRAPHITE_FILL, palette: GRAPHITE_FILL, pill: GRAPHITE_FILL, cards: GRAPHITE_FILL },
  panel: { kind: null, depth: 0.5, dot: { h: 255, s: 0 } },
};
const CHOSEN = {
  same: false,
  fills: {
    windows: { dots: [{ h: 0, s: 1 }, { h: 360, s: 0.4 }, { h: 200, s: 0 }], intensity: 1, grain: 0 },
    palette: { dots: [{ h: 30, s: 0.5 }], intensity: 0.4, grain: 0.9 },
    pill: { dots: [{ h: 90, s: 0.6 }], intensity: 0.5, grain: 0.1 },
    cards: { dots: [{ h: 300, s: 0.7 }], intensity: 0, grain: 1 },
  },
  panel: { kind: "glass", depth: 0.3, dot: { h: 120, s: 0.8 } },
};

test("appearance: an older file without it gets System theme and the pill top-right with captions", () => {
  const r = parseSettings({ voice: { replyLanguage: "uk" } });
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.value.appearance).toEqual({ theme: "system", pill: { position: "top-right", custom: null, style: "captions" }, color: GRAPHITE });
});

test("appearance: theme, the six pill points, a dragged position and the compact style are kept", () => {
  for (const position of ["top-right", "top-center", "top-left", "bottom-right", "bottom-center", "bottom-left"]) {
    expect(parseSettings({ appearance: { pill: { position } } }).ok).toBe(true);
  }
  const r = parseSettings({ appearance: { theme: "dark", pill: { position: "custom", custom: { x: 0.25, y: 0.5 }, style: "compact" } } });
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.value.appearance).toEqual({ theme: "dark", pill: { position: "custom", custom: { x: 0.25, y: 0.5 }, style: "compact" }, color: GRAPHITE });
});

test("appearance: unknown values, a custom position without x/y, and fractions out of 0..1 are rejected", () => {
  expect(parseSettings({ appearance: { theme: "purple" } }).ok).toBe(false);
  expect(parseSettings({ appearance: { pill: { position: "middle" } } }).ok).toBe(false);
  expect(parseSettings({ appearance: { pill: { style: "huge" } } }).ok).toBe(false);
  expect(parseSettings({ appearance: { pill: { position: "custom" } } }).ok).toBe(false);
  expect(parseSettings({ appearance: { pill: { position: "custom", custom: { x: 1.5, y: 0 } } } }).ok).toBe(false);
});

const colorOf = (color: unknown): unknown => {
  const r = parseSettings({ appearance: { color } });
  return r.ok ? r.value.appearance.color : r.issues;
};

test("window colour: every value a person can choose is kept, and what is absent reads as Graphite", () => {
  expect(colorOf(CHOSEN)).toEqual(CHOSEN);
  for (const kind of ["off", "glass", "solid", null]) {
    expect(colorOf({ panel: { kind } })).toEqual({ ...GRAPHITE, panel: { ...GRAPHITE.panel, kind } });
  }
  expect(colorOf({ fills: { pill: { grain: 0.7 } } })).toEqual({
    ...GRAPHITE,
    fills: { ...GRAPHITE.fills, pill: { ...GRAPHITE_FILL, grain: 0.7 } },
  });
});

test("window colour: a value outside its range, no dots, four dots and an unknown panel are refused", () => {
  const dot = { h: 10, s: 0.5 };
  for (const kind of ["windows", "palette", "pill", "cards"]) {
    for (const fill of [
      { dots: [{ h: -1, s: 0.5 }] },
      { dots: [{ h: 361, s: 0.5 }] },
      { dots: [{ h: NaN, s: 0.5 }] },
      { dots: [{ h: 10, s: 1.1 }] },
      { dots: [{ h: 10, s: -0.1 }] },
      { dots: [{ h: 10 }] },
      { dots: [] },
      { dots: [dot, dot, dot, dot] },
      { intensity: 1.1 },
      { intensity: NaN },
      { grain: -0.1 },
      { grain: "0.2" },
    ]) {
      expect({ kind, fill, ok: parseSettings({ appearance: { color: { fills: { [kind]: fill } } } }).ok }).toEqual({ kind, fill, ok: false });
    }
  }
  for (const panel of [{ kind: "frosted" }, { depth: 2 }, { depth: NaN }, { dot: { h: 400, s: 0 } }]) {
    expect({ panel, ok: parseSettings({ appearance: { color: { panel } } }).ok }).toEqual({ panel, ok: false });
  }
});

test("usage (onboarding ONB-04) defaults to both hotkeys; an older file gets it", () => {
  expect(defaultSettings().usage).toBe("both");
  const r = parseSettings({ hotkeys: { palette: "Alt+K" } });
  expect(r.ok && r.value.usage).toBe("both");
  for (const ok of ["keyboard", "voice", "both"]) expect(parseSettings({ usage: ok }).ok).toBe(true);
  for (const bad of ["Voice", "none", "", 1, null]) expect(parseSettings({ usage: bad }).ok).toBe(false);
});

test("voice.tts: an old file keeps its per-language voices", () => {
  const r = parseSettings({ voice: { tts: { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" } } });
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.value.voice.tts).toEqual({ default: "macos-say", languages: { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" } });
});

test("voice.tts: an old file keeps a voice the user changed, as that language's override", () => {
  const r = parseSettings({ voice: { tts: { uk: "holos-uk", en: "macos-say", ru: "qwen3-tts-ru" } } });
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.value.voice.tts).toEqual({ default: "macos-say", languages: { uk: "holos-uk", en: "macos-say", ru: "qwen3-tts-ru" } });
});

test("voice.tts: the default must speak every language; overrides round-trip; a half-old object is refused", () => {
  expect(parseSettings({ voice: { tts: { default: "holos-uk" } } }).ok).toBe(false);
  expect(parseSettings({ voice: { tts: { default: "macos-say", languages: { uk: "holos-uk" } } } })).toEqual({
    ok: true,
    value: expect.objectContaining({ voice: expect.objectContaining({ tts: { default: "macos-say", languages: { uk: "holos-uk" } } }) }),
  });
  expect(parseSettings({ voice: { tts: { default: "zonos3-mini", languages: {}, uk: "holos-uk" } } }).ok).toBe(false);
  expect(parseSettings({ voice: { tts: { default: "zonos3-mini", languages: { de: "kokoro-en" } } } }).ok).toBe(false);
});

test("claudeCode.folder: absent in an older file → null; absolute path ok; relative or .. refused", () => {
  const old = parseSettings({ version: 1, usage: "both" });
  expect(old.ok && old.value.claudeCode.folder).toBeNull();
  const ok = parseSettings({ claudeCode: { folder: "/Users/u/Projects/app" } });
  expect(ok.ok && ok.value.claudeCode.folder).toBe("/Users/u/Projects/app");
  expect(parseSettings({ claudeCode: { folder: "Projects/app" } }).ok).toBe(false);
  expect(parseSettings({ claudeCode: { folder: "/Users/u/../../etc" } }).ok).toBe(false);
});

test("the mode of tasks is Auto by default, and an unknown one reads as Manual without losing the other settings", () => {
  expect(defaultSettings().tasks).toStrictEqual({ mode: "auto" });
  for (const tasks of [{ mode: "all" }, { mode: 7 }, "x", null, []]) {
    const r = parseSettings({ tasks, usage: "voice" });
    expect(r.ok && [r.value.usage, r.value.tasks]).toStrictEqual(["voice", { mode: "manual" }]);
  }
  const manual = parseSettings({ tasks: { mode: "manual" } });
  expect(manual.ok && manual.value.tasks.mode).toBe("manual");
});

test("a file that still has the old keep-awake switch loads, and the switch is dropped", () => {
  const r = parseSettings({ tasks: { mode: "bypass", keepAwake: true }, usage: "voice" });
  expect(r.ok && [r.value.usage, r.value.tasks]).toStrictEqual(["voice", { mode: "bypass" }]);
});

test("my models: kept as saved, absent in an older file, and refused when a ref is broken or listed twice", () => {
  const list = [{ ref: "openai-compat:maker/one@openrouter", name: "One", tools: true }, { ref: "anthropic:claude-haiku-5-5", name: "Haiku" }];
  const kept = parseSettings({ myModels: list });
  expect(kept.ok && kept.value.myModels).toEqual(list);
  expect("myModels" in defaultSettings()).toBe(false);
  expect(parseSettings({ myModels: [{ ref: "nonsense", name: "x" }] }).ok).toBe(false);
  expect(parseSettings({ myModels: [list[1], list[1]] }).ok).toBe(false);
  expect(parseSettings({ myModels: Array.from({ length: 51 }, (_, i) => ({ ref: `anthropic:m-${i}`, name: "m" })) }).ok).toBe(false);
});

test("my models: an entry whose server is gone does not make the file unreadable", () => {
  expect(parseSettings({ endpoints: {}, myModels: [{ ref: "openai-compat:x@gone", name: "x" }] }).ok).toBe(true);
});

test("voice.tts: any offered language round-trips with a voice that speaks it; an old one-voice default still loads and the languages not added get the Mac's voice", () => {
  const ok = parseSettings({ voice: { tts: { default: "zonos3-mini", languages: { de: "qwen3-tts-ru", pl: "macos-say" } } } });
  if (!ok.ok) throw new Error("refused");
  expect(ok.value.voice.tts).toEqual({ default: "zonos3-mini", languages: { de: "qwen3-tts-ru", pl: "macos-say" } });
  expect(voicePlan(ok.value.voice).tts).toMatchObject({ de: "qwen3-tts-ru", pl: "macos-say", en: "zonos3-mini", uk: "macos-say", fr: "macos-say" });
  expect(parseSettings({ voice: { tts: { languages: { pl: "qwen3-tts-ru" } } } }).ok).toBe(false);
  expect(parseSettings({ voice: { tts: { languages: { xx: "macos-say" } } } }).ok).toBe(false);
});

test("a file from before my models: the model already allowed tools on its server is listed with them, others are not", () => {
  const file = (tools: boolean, baseUrl = "https://router.example/v1") =>
    listAllowedModel(EngineSettingsSchema.parse({ models: { brain: "openai-compat:maker/a@router" }, endpoints: { router: { baseUrl, profile: "generic", tools } } })).myModels;
  expect(file(true)).toEqual([{ ref: "openai-compat:maker/a@router", name: "a", tools: true }]);
  expect(file(false)).toBeUndefined();
  expect(file(true, "http://127.0.0.1:9/v1")).toBeUndefined();
  expect(listAllowedModel(defaultSettings()).myModels).toBeUndefined();
});

test("seeing the screen: absent until the person chooses, kept as saved, and a broken value reads as off", () => {
  const seen = (seeScreen: unknown) => { const r = parseSettings({ seeScreen, usage: "voice" }); return r.ok && [r.value.usage, r.value.seeScreen]; };
  expect("seeScreen" in defaultSettings()).toBe(false);
  expect([seen(true), seen(false), seen("on"), seen(null)]).toStrictEqual([["voice", true], ["voice", false], ["voice", false], ["voice", false]]);
});

test("my models: both marks are kept as saved, and a file without them stays without", () => {
  const list = [{ ref: "anthropic:claude-haiku-5-5", name: "Haiku", tasks: false }, { ref: "anthropic:claude-opus-5-5", name: "Opus", paused: true }, { ref: "anthropic:claude-sonnet-5-5", name: "Sonnet" }];
  const kept = parseSettings({ myModels: list });
  expect(kept.ok && kept.value.myModels).toStrictEqual(list);
  expect(parseSettings({ myModels: [{ ref: "anthropic:claude-haiku-5-5", name: "Haiku", paused: "yes" }] }).ok).toBe(false);
});

test("how hard tasks think is not set by default, and an unknown level is dropped without losing the mode", () => {
  expect("thinking" in defaultSettings().tasks).toBe(false);
  const kept = parseSettings({ tasks: { mode: "bypass", thinking: "balanced" } });
  expect(kept.ok && kept.value.tasks).toEqual({ mode: "bypass", thinking: "balanced" });
  const odd = parseSettings({ tasks: { mode: "bypass", thinking: "max" } });
  expect(odd.ok && odd.value.tasks).toEqual({ mode: "bypass" });
});
