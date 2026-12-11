import { test, expect } from "bun:test";
import { formatSize, LANGUAGE_PACKS, languageFromLocale, packSizeMb, parseVoiceLanguage, withLanguage } from "./language.js";
import { DEFAULT_HOTKEYS, VOICE_LANGUAGES, type EngineSettings } from "../settings/types.js";

const base = {
  version: 1,
  agent: "default",
  models: { brain: null, fast: null, memory: null },
  endpoints: {},
  voice: { enabled: false, stt: "whisper-large-v3-turbo", tts: { default: "zonos3-mini", languages: { en: "macos-say" } }, replyLanguage: "auto" },
  presence: { mode: "orb", character: "ember" },
  hotkeys: { ...DEFAULT_HOTKEYS },
  proactivity: { remember: "armed", prepare: "armed", speakFirst: "never", quietHours: { start: "21:00", end: "08:00" } },
} satisfies EngineSettings;

test("withLanguage sets the pack's STT and that language's voice, and nothing else", () => {
  const s = withLanguage(base, "uk");
  expect(s.voice).toEqual({
    enabled: false,
    stt: "parakeet-tdt-0.6b-v3-uk",
    // Other languages keep their voices; the default stays.
    tts: { default: "zonos3-mini", languages: { en: "macos-say", uk: "holos-uk" } },
    // Never locks the reply language (input and replies follow the speaker).
    replyLanguage: "auto",
  });
  expect({ ...s, voice: base.voice }).toEqual(base);
  expect(base.voice.tts.languages).toEqual({ en: "macos-say" }); // not mutated
});

test("every language has a pack of one STT and one voice", () => {
  for (const l of VOICE_LANGUAGES) {
    expect(LANGUAGE_PACKS[l].stt.length).toBeGreaterThan(0);
    expect(LANGUAGE_PACKS[l].tts.length).toBeGreaterThan(0);
  }
  expect(withLanguage(base, "ru").voice).toMatchObject({ stt: "whisper-large-v3-turbo", tts: { languages: { ru: "qwen3-tts-ru" } } });
  expect(withLanguage(base, "en").voice).toMatchObject({ stt: "parakeet-tdt-0.6b-v3", tts: { languages: { en: "kokoro-en" } } });
});

test("languageFromLocale takes the first locale Engine speaks", () => {
  expect(languageFromLocale(["uk-UA", "en-US"])).toBe("uk");
  expect(languageFromLocale(["de-DE", "en_GB"])).toBe("en");
  expect(languageFromLocale(["RU"])).toBe("ru");
  expect(languageFromLocale(["de-DE", "fr"])).toBeUndefined();
  expect(languageFromLocale([])).toBeUndefined();
});

test("parseVoiceLanguage accepts only voice languages", () => {
  expect(parseVoiceLanguage("uk")).toBe("uk");
  for (const bad of ["auto", "UK", "de", 1, null, undefined, {}]) expect(parseVoiceLanguage(bad)).toBeUndefined();
});

test("packSizeMb sums the pack from the catalogue; an unknown model gives no size", () => {
  const m = (id: string, sizeMb: number) => ({ id, stage: "tts" as const, label: id, languages: [], sizeMb, license: "x", isDefault: false });
  expect(packSizeMb("uk", [m("parakeet-tdt-0.6b-v3-uk", 2510), m("holos-uk", 540), m("kokoro-en", 345)])).toBe(3050);
  expect(packSizeMb("uk", [m("holos-uk", 540)])).toBeUndefined();
  expect(formatSize(3050)).toBe("about 3.1 GB");
  expect(formatSize(540)).toBe("about 540 MB");
});
