import { describe, expect, test } from "bun:test";
import { addedLanguages, hearsAtLast, voiceMode, type VoiceChoices } from "@agentic/contracts";
import { addSpokenLanguage, type LanguageSettings } from "./add-language.js";
import type { LoadConfig } from "./worker-host.js";

const EASY: VoiceChoices = { stt: "whisper-large-v3-turbo", tts: { default: "macos-say", languages: { en: "pokka" } } };

function settings(stored: VoiceChoices, more: Partial<LanguageSettings> & { cloudHears?: boolean } = {}) {
  const saved: VoiceChoices[] = [];
  const now = () => structuredClone(saved.at(-1) ?? stored);
  const plan = (): LoadConfig => {
    const voice = now();
    const listen = Object.fromEntries(addedLanguages(voice).map((l) => [l, hearsAtLast(voice, l)]));
    return { stt: voice.stt, listen, tts: voice.tts.languages, ...(more.cloudHears ? { cloudHears: true } : {}) };
  };
  return { saved, voice: now, save: (voice: VoiceChoices) => (saved.push(voice), true), plan, fetches: () => false, ...more };
}

describe("adding a language", () => {
  test("saves it with its voice; nothing is said to be downloading when nothing is", () => {
    const s = settings(EASY);
    expect(addSpokenLanguage("pl", s)).toStrictEqual({ kind: "added", heard: "now", fetching: undefined });
    expect(s.saved).toMatchObject([{ stt: "whisper-large-v3-turbo", tts: { languages: { en: "pokka", pl: "pokka" } } }]);
  });

  test("one that is there already is not saved again, English too", () => {
    const s = settings({ ...EASY, tts: { default: "macos-say", languages: { en: "pokka", pl: "pokka" } } });
    expect([addSpokenLanguage("pl", s), addSpokenLanguage("en", s)]).toEqual([{ kind: "already" }, { kind: "already" }]);
    expect(s.saved).toEqual([]);
  });

  test("the voice mode stays what it was, also where the new voice would read as another mode", () => {
    const fromBefore: VoiceChoices = { ...EASY, tts: { default: "macos-say", languages: { en: "kokoro-en" } } };
    const own: VoiceChoices = { ...EASY, tts: { default: "macos-say", languages: { en: "macos-say" } } };
    for (const [stored, mode] of [[EASY, "easy"], [fromBefore, "easy"], [own, "manual"], [{ ...EASY, mode: "cloud" }, "cloud"]] as const) {
      expect(voiceMode(stored)).toBe(mode);
      const s = settings(stored);
      addSpokenLanguage("pl", s);
      expect(s.saved.map(voiceMode)).toEqual([mode]);
    }
  });

  test("a listening model that does not know the language is reported, unless a cloud service listens", () => {
    const parakeet: VoiceChoices = { ...EASY, mode: "manual", stt: "parakeet-tdt-0.6b-v3" };
    expect(addSpokenLanguage("ja", settings(parakeet))).toMatchObject({ heard: "not known" });
    expect(addSpokenLanguage("pl", settings(parakeet))).toMatchObject({ heard: "now" });
    expect(addSpokenLanguage("ja", settings(parakeet, { cloudHears: true }))).toMatchObject({ heard: "now" });
  });

  test("a voice that has to be downloaded is named with its size", () => {
    const asked: string[] = [];
    const s = settings(EASY, { fetches: (id) => (asked.push(id), id === "pokka") });
    expect(addSpokenLanguage("pl", s)).toEqual({ kind: "added", heard: "now", fetching: { label: expect.stringContaining("Pokka"), mb: expect.any(Number) } });
    expect(asked).toEqual(["whisper-large-v3-turbo", "pokka"]);
  });

  test("a listening model that is not here yet is fetched, and hears the language once it is here", () => {
    const fetches = (id: string) => id === "whisper-large-v3-turbo";
    expect(addSpokenLanguage("pl", settings(EASY, { fetches }))).toStrictEqual({ kind: "added", heard: "once here", fetching: undefined });
    expect(addSpokenLanguage("pl", settings(EASY, { fetches, cloudHears: true }))).toMatchObject({ heard: "now" });
  });

  test("settings that cannot be saved add nothing", () => {
    expect(addSpokenLanguage("pl", settings(EASY, { save: () => false }))).toEqual({ kind: "failed" });
  });
});
