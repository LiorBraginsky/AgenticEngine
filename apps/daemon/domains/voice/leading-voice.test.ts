import { expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import { voiceOf } from "./leading-voice.js";

const tts = { en: "kokoro-en", uk: "pokka", ja: "macos-say", ru: "macos-say", bg: "macos-say", de: "qwen3-tts-ru" };
const talk = (...recent: SpokenLang[]) => ({ tts, added: ["en", "uk", "ja", "de"] as const, recent });

test("a language that is not in the table is spoken by the voice of the conversation, if it can", () => {
  expect(voiceOf("ru", talk("uk", "en"))).toBe("uk");
  expect(voiceOf("ru", talk("ru", "uk"))).toBe("uk");
  expect(voiceOf("ru", talk("de", "uk"))).toBe("de");
  expect(voiceOf("ru", talk("en", "uk"))).toBe("ru");
  expect(voiceOf("bg", talk("uk"))).toBe("bg");
  expect(voiceOf("ru", talk())).toBe("ru");
});

test("an added language, and one that has a voice of its own, keep it", () => {
  expect(voiceOf("ja", talk("uk"))).toBe("ja");
  expect(voiceOf("en", talk("uk"))).toBe("en");
  expect(voiceOf("ru", { tts: { ...tts, ru: "pokka" }, added: ["en"], recent: ["en"] })).toBe("ru");
  expect(voiceOf("ru", { tts, added: [], recent: ["uk"] })).toBe("ru");
});
