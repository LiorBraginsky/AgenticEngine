import { test, expect } from "bun:test";
import { choiceDownloads, DEFAULT_LANGUAGE, formatSize, LANGUAGE_PACKS, parseVoiceChoice, parseVoiceLanguage, recommendedVoices, voiceFor, withVoiceChoice } from "./language.js";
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

test("withVoiceChoice sets only the picked models; with no pick the settings are untouched", () => {
  const s = withVoiceChoice(base, { languages: ["uk", "en"], stt: "parakeet-tdt-0.6b-v3", voices: { uk: "holos-uk" } });
  expect(s.voice).toEqual({
    enabled: false,
    stt: "parakeet-tdt-0.6b-v3",
    // English is listed but not picked: it keeps its voice. The default stays.
    tts: { default: "zonos3-mini", languages: { en: "macos-say", uk: "holos-uk" } },
    // Never locks the reply language (input and replies follow the speaker).
    replyLanguage: "auto",
  });
  expect({ ...s, voice: base.voice }).toEqual(base);
  expect(base.voice.tts.languages).toEqual({ en: "macos-say" }); // not mutated
  // A voice alone keeps the stored STT; no pick at all is the same object (nothing to write).
  expect(withVoiceChoice(base, { languages: ["ru"], voices: { ru: "qwen3-tts-ru" } }).voice.stt).toBe("whisper-large-v3-turbo");
  expect(withVoiceChoice(base, { languages: ["en", "uk"], voices: {} })).toBe(base);
});

test("recommendedVoices: the default STT whatever the languages, each language's own voice; English is the only default language", () => {
  for (const l of VOICE_LANGUAGES) expect(LANGUAGE_PACKS[l].tts.length).toBeGreaterThan(0);
  expect(DEFAULT_LANGUAGE).toBe("en");
  expect(recommendedVoices(["en"])).toEqual({ stt: "parakeet-tdt-0.6b-v3", voices: { en: "kokoro-en" } });
  // The listening model does not follow the first language: a tuned one is offered, not switched to.
  expect(recommendedVoices(["ru", "uk"])).toEqual({ stt: "parakeet-tdt-0.6b-v3", voices: { ru: "qwen3-tts-ru", uk: "holos-uk" } });
  expect(recommendedVoices([])).toEqual({ stt: "parakeet-tdt-0.6b-v3", voices: {} });
});

test("parseVoiceLanguage accepts only voice languages", () => {
  expect(parseVoiceLanguage("uk")).toBe("uk");
  for (const bad of ["auto", "UK", "de", 1, null, undefined, {}]) expect(parseVoiceLanguage(bad)).toBeUndefined();
});

test("parseVoiceChoice keeps known languages, a short STT id and the picked voices of listed languages", () => {
  expect(parseVoiceChoice({ languages: ["en", "de", "uk", 7], stt: "a", voices: { en: "b", de: "c", uk: 5, ru: "r" } })).toEqual({ languages: ["uk", "en"], stt: "a", voices: { en: "b" } });
  expect(parseVoiceChoice({ languages: ["en"] })).toEqual({ languages: ["en"], voices: {} });
  // A bad STT id is no pick (the stored one stays), not a reason to drop the languages.
  for (const stt of ["", "x".repeat(65), 1, null]) expect(parseVoiceChoice({ languages: ["en"], stt, voices: null })).toEqual({ languages: ["en"], voices: {} });
  for (const bad of [null, "en", {}, { stt: "a" }, { languages: "en" }]) expect(parseVoiceChoice(bad)).toBeUndefined();
});

test("choiceDownloads: the settings' STT, the voice of each listed language (its own, else the default), the helpers; each once", () => {
  expect(choiceDownloads(base, { languages: ["en", "uk", "ru"], voices: {} })).toEqual(["whisper-large-v3-turbo", "macos-say", "zonos3-mini", "silero-vad", "smart-turn-v3"]);
  expect(voiceFor(base, "en")).toBe("macos-say");
  expect(voiceFor(base, "uk")).toBe("zonos3-mini");
});

test("formatSize: GB from 1000 MB up", () => {
  expect(formatSize(2510)).toBe("2.5 GB");
  expect(formatSize(540)).toBe("540 MB");
});
