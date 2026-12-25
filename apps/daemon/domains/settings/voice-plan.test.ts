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

test("a hand-written default voice keeps speaking the languages nobody added, also when the rest is recommended", () => {
  const { voice } = defaultSettings();
  voice.tts.default = "zonos3-mini";
  expect(voicePlan(voice).tts).toMatchObject({ en: "pokka", ru: "zonos3-mini" });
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

test("Easy chosen on the page forgets the voice Automatic has in Manual", () => {
  const { voice } = defaultSettings();
  Object.assign(voice, { mode: "easy" });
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

test("Manual listens to an added language with its own model, and drops one that is the automatic model anyway", () => {
  const { voice } = defaultSettings();
  Object.assign(voice, { mode: "manual", listen: { uk: "parakeet-tdt-0.6b-v3-uk", en: "whisper-large-v3-turbo", pl: "parakeet-tdt-0.6b-v3" } });
  voice.tts.languages = { en: "kokoro-en", uk: "holos-uk" };
  expect(voicePlan(voice).listen).toEqual({ uk: "parakeet-tdt-0.6b-v3-uk" });
});
