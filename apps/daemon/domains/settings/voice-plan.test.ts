import { expect, test } from "bun:test";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import { voicePlan } from "./catalog.js";
import { defaultSettings } from "./schema.js";

test("a file without a mode plans exactly what it did before the modes", () => {
  const { voice } = defaultSettings();
  voice.stt = "parakeet-tdt-0.6b-v3";
  voice.tts.languages = { en: "zonos3-mini", uk: "holos-uk" };
  const plan = voicePlan(voice);
  expect(plan).toMatchObject({ stt: "parakeet-tdt-0.6b-v3", listen: {}, tts: { en: "zonos3-mini", uk: "holos-uk", ru: "macos-say", pl: "macos-say" } });
  expect(Object.keys(plan.tts).sort()).toEqual([...VOICE_LANGUAGES].sort());
});

test("a language nobody added has the system voice in Manual, whatever an older file kept for the rest", () => {
  const { voice } = defaultSettings();
  Object.assign(voice, { mode: "manual" });
  voice.tts.default = "zonos3-mini";
  expect(voicePlan(voice).tts).toMatchObject({ en: "pokka", ru: "macos-say", uk: "macos-say" });
});

test("Easy uses the recommended models for the added languages and keeps the Manual choices untouched", () => {
  const { voice } = defaultSettings();
  Object.assign(voice, { mode: "easy", stt: "parakeet-tdt-0.6b-v3", listen: { uk: "parakeet-tdt-0.6b-v3-uk" } });
  voice.tts = { default: "macos-say", languages: { en: "zonos3-mini", uk: "macos-say" } };
  const before = structuredClone(voice);
  expect(voicePlan(voice)).toMatchObject({ stt: "whisper-large-v3-turbo", listen: {}, tts: { en: "pokka", uk: "pokka" } });
  expect(voice).toEqual(before);
});

test("Easy says a language nobody added with the same voice, when that voice knows it", () => {
  const { voice } = defaultSettings();
  expect(voicePlan(voice).tts).toMatchObject({ en: "pokka", ru: "pokka", pl: "pokka", ja: "macos-say", bg: "macos-say" });
  Object.assign(voice, { mode: "manual" });
  expect(voicePlan(voice).tts).toMatchObject({ en: "pokka", ru: "macos-say" });
});

test("Easy ignores the voice an older file kept for the languages not added", () => {
  const { voice } = defaultSettings();
  voice.tts.default = "zonos3-mini";
  expect(voicePlan(voice).tts).toMatchObject({ en: "pokka", ru: "pokka", ja: "macos-say" });
});

test("an Easy file from before Pokka speaks with Pokka, a Manual one with what it names", () => {
  const { voice } = defaultSettings();
  voice.tts.languages = { en: "kokoro-en", uk: "holos-uk" };
  expect(voicePlan(voice).tts).toMatchObject({ en: "pokka", uk: "pokka" });
  Object.assign(voice, { mode: "manual" });
  expect(voicePlan(voice).tts).toMatchObject({ en: "kokoro-en", uk: "holos-uk" });
});

test("Manual listens to an added language with its own model, and drops one that hears first anyway", () => {
  const { voice } = defaultSettings();
  Object.assign(voice, { mode: "manual", listen: { uk: "parakeet-tdt-0.6b-v3-uk", en: "whisper-large-v3-turbo", pl: "parakeet-tdt-0.6b-v3" } });
  voice.tts.languages = { en: "kokoro-en", uk: "holos-uk" };
  expect(voicePlan(voice).listen).toEqual({ uk: "parakeet-tdt-0.6b-v3-uk" });
});

test("the first to hear is a model chosen in the table: the one that knows most of its languages, then the one that heard first before", () => {
  const { voice } = defaultSettings();
  const first = (stt: string, listen: Record<string, string>, ...languages: ("uk" | "ja")[]): string => {
    Object.assign(voice, { mode: "manual", stt, listen });
    voice.tts.languages = { en: "pokka", ...Object.fromEntries(languages.map((l) => [l, "macos-say"])) };
    return voicePlan(voice).stt;
  };
  const [whisper, parakeet, tuned] = ["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3", "parakeet-tdt-0.6b-v3-uk"] as const;
  expect(first(whisper, {})).toBe(whisper);
  expect(first(whisper, { en: parakeet })).toBe(parakeet);
  expect(first(whisper, { uk: tuned }, "uk")).toBe(whisper);
  expect(first(tuned, { en: whisper }, "uk")).toBe(tuned);
  expect(first(parakeet, { ja: whisper }, "ja")).toBe(whisper);
  expect(voicePlan(voice).listen).toEqual({ en: parakeet });
  expect(first(parakeet, { en: whisper }, "ja")).toBe(whisper);
  expect(voicePlan(voice).listen).toEqual({});
});
