import { expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import { speakerFor, voiceOf, voicesAhead } from "./leading-voice.js";
import type { VoiceWorker } from "./worker-host.js";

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

test("who spoke: the service when it knows the language, else the local voice under the language it belongs to", () => {
  const worker = (service?: string) => ({ speaksWith: () => service }) as unknown as VoiceWorker;
  expect(speakerFor("ru", talk("uk"), worker("speech:x"))).toEqual({ lang: "ru", model: "speech:x" });
  expect(speakerFor("ru", talk("uk"), worker())).toEqual({ lang: "uk", model: "pokka" });
  expect(speakerFor("bg", talk("uk"), worker())).toEqual({ lang: "bg", model: "macos-say" });
});

test("a voice of this Mac is loaded ahead only for a language the service does not speak, also when it is the talk's voice", () => {
  const worker = { speaksWith: (l?: string) => (l === "en" ? "speech:x" : undefined) } as unknown as VoiceWorker;
  const t = { tts: { en: "pokka" }, added: ["en" as const], recent: [] };
  expect(voicesAhead("en", t, worker)).toEqual([]);
  expect(voicesAhead("pl", t, worker)).toEqual(["en"]);
  expect(voicesAhead("en", t, undefined)).toEqual(["en"]);
});
