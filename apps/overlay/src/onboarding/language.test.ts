import { test, expect } from "bun:test";
import { DEFAULT_LANGUAGE, formatSize, LANGUAGE_PACKS, parseVoiceLanguage } from "./language.js";
import { VOICE_LANGUAGES } from "../settings/types.js";

test("each language has its own voice; English is the only default language", () => {
  for (const l of VOICE_LANGUAGES) expect(LANGUAGE_PACKS[l].tts.length).toBeGreaterThan(0);
  expect(DEFAULT_LANGUAGE).toBe("en");
  expect([LANGUAGE_PACKS.en.tts, LANGUAGE_PACKS.ru.tts, LANGUAGE_PACKS.uk.tts]).toEqual(["kokoro-en", "qwen3-tts-ru", "holos-uk"]);
});

test("parseVoiceLanguage accepts only voice languages", () => {
  expect(parseVoiceLanguage("uk")).toBe("uk");
  for (const bad of ["auto", "UK", "xx", 1, null, undefined, {}]) expect(parseVoiceLanguage(bad)).toBeUndefined();
});

test("formatSize: GB from 1000 MB up", () => {
  expect(formatSize(2510)).toBe("2.5 GB");
  expect(formatSize(540)).toBe("540 MB");
});
