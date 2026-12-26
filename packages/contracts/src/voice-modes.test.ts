import { expect, test } from "bun:test";
import { DEFAULT_STT, recommendedVoice, VOICE_LANGUAGES, VOICE_MODELS, type VoiceLanguage } from "./voice-catalog.js";
import { addedLanguages, speakerOf, voiceMode, type VoiceModeSettings } from "./voice-modes.js";

const voice = (languages: Partial<Record<VoiceLanguage, string>>, more: VoiceModeSettings & { stt?: string } = {}) => ({
  stt: DEFAULT_STT,
  tts: { default: "macos-say", languages },
  ...more,
});

test("every language has a recommended voice that speaks it", () => {
  for (const l of VOICE_LANGUAGES) {
    expect(VOICE_MODELS.find((m) => m.id === recommendedVoice(l))).toMatchObject({ stage: "tts" });
    expect(VOICE_MODELS.find((m) => m.id === recommendedVoice(l))?.languages).toContain(l);
  }
  const pokka = VOICE_MODELS.find((m) => m.id === "pokka")?.languages ?? [];
  expect(pokka).toHaveLength(21);
  for (const l of VOICE_LANGUAGES) expect(recommendedVoice(l)).toBe(pokka.includes(l) ? "pokka" : "macos-say");
});

test("without a saved mode, recommended choices read as Easy and any other as Manual", () => {
  expect(voiceMode(voice({ en: "kokoro-en" }))).toBe("easy");
  expect(voiceMode(voice({ en: "kokoro-en", uk: "holos-uk", pl: "macos-say" }))).toBe("easy");
  expect(voiceMode(voice({ en: "kokoro-en", uk: "macos-say" }))).toBe("manual");
  expect(voiceMode(voice({}))).toBe("manual");
  expect(voiceMode(voice({ en: "kokoro-en" }, { stt: "parakeet-tdt-0.6b-v3" }))).toBe("manual");
});

test("a file from before Pokka still reads as Easy, a mix of old and new voices as Manual", () => {
  expect(voiceMode(voice({ en: "pokka", uk: "pokka", ja: "macos-say" }))).toBe("easy");
  expect(voiceMode(voice({ en: "kokoro-en", de: "qwen3-tts-ru", ja: "qwen3-tts-ru", pl: "macos-say" }))).toBe("easy");
  expect(voiceMode(voice({ en: "kokoro-en", uk: "pokka" }))).toBe("manual");
  expect(voiceMode(voice({ en: "kokoro-en", ja: "macos-say" }))).toBe("manual");
  expect(voiceMode(voice({ en: "pokka", uk: "zonos3-mini" }))).toBe("manual");
  expect(voiceMode(voice({ en: "pokka", ru: "macos-say" }))).toBe("manual");
});

test("a saved mode wins over the choices", () => {
  expect(voiceMode(voice({ en: "kokoro-en" }, { mode: "cloud" }))).toBe("cloud");
  expect(voiceMode(voice({ uk: "macos-say" }, { mode: "easy" }))).toBe("easy");
});

test("English is always among the added languages", () => {
  expect(addedLanguages(voice({ pl: "macos-say", uk: "holos-uk" }))).toEqual(["uk", "en", "pl"]);
});

test("a chosen built-in voice is used, and a model without voices has none", () => {
  expect(speakerOf(voice({}, { speakers: { many: "anna" } }), "many")).toBe("anna");
  expect(speakerOf(voice({}), "macos-say")).toBeUndefined();
});

test("until someone chooses, a model speaks with a voice made for a language the person speaks", () => {
  expect(speakerOf(voice({}), "pokka")).toBe("en-us-f");
  expect(speakerOf(voice({ uk: "pokka", pl: "pokka" }), "pokka")).toBe("uk");
  expect(speakerOf(voice({ pl: "pokka" }), "pokka")).toBe("pl");
  expect(speakerOf(voice({ ja: "macos-say" }), "pokka")).toBe("en-us-f");
  expect(speakerOf(voice({ ru: "qwen3-tts-ru" }), "qwen3-tts-ru")).toBe("serena");
  expect(speakerOf(voice({ de: "qwen3-tts-ru", ja: "qwen3-tts-ru" }), "qwen3-tts-ru")).toBe("ono_anna");
  expect(speakerOf(voice({ pl: "pokka" }, { speakers: { pokka: "en-gb-m" } }), "pokka")).toBe("en-gb-m");
});
