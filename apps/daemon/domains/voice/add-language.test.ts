import { describe, expect, test } from "bun:test";
import { VOICE_MODELS, voiceMode, type VoiceChoices } from "@agentic/contracts";
import { askToAddLanguage, type LanguageChange, type LanguageSettings } from "./add-language.js";

const EASY: VoiceChoices = { stt: "whisper-large-v3-turbo", tts: { default: "macos-say", languages: { en: "pokka" } } };
const mbOf = (id: string): number => VOICE_MODELS.find((m) => m.id === id)!.sizeMb;

function settings(stored: VoiceChoices, more: Partial<LanguageSettings> = {}) {
  const saved: VoiceChoices[] = [];
  const cards: LanguageChange[] = [];
  const fetched: string[] = [];
  return {
    saved,
    cards,
    fetched,
    voice: () => structuredClone(saved.at(-1) ?? stored),
    save: (voice: VoiceChoices) => (saved.push(voice), true),
    cloudHears: () => false,
    absent: () => false,
    fetch: (id: string) => { fetched.push(id); },
    propose: (change: LanguageChange) => { cards.push(change); },
    ...more,
  };
}

describe("asking to add a language", () => {
  test("nothing is saved until the card is accepted; then the language is there with its voice", () => {
    const s = settings(EASY);
    expect(askToAddLanguage("pl", s)).toBe("asked");
    expect(s.saved).toEqual([]);
    expect(s.cards).toEqual([{ key: "language:pl", text: "Add Polish to your languages", accept: "Add", refuse: "Don't add", done: "Polish added", apply: expect.any(Function) }]);
    expect(s.cards[0]!.apply()).toBe(true);
    expect(s.saved).toMatchObject([{ stt: "whisper-large-v3-turbo", tts: { languages: { en: "pokka", pl: "pokka" } } }]);
    expect(s.fetched).toEqual([]);
  });

  test("one that is there already opens no card, English too", () => {
    const s = settings({ ...EASY, tts: { default: "macos-say", languages: { en: "pokka", pl: "pokka" } } });
    expect([askToAddLanguage("pl", s), askToAddLanguage("en", s)]).toEqual(["already", "already"]);
    expect(s.cards).toEqual([]);
  });

  test("a language added in Settings while the card waits is a success, and nothing is saved over it", () => {
    const s = settings(EASY);
    askToAddLanguage("pl", s);
    s.saved.push({ ...EASY, tts: { default: "macos-say", languages: { en: "pokka", pl: "macos-say" } } });
    expect(s.cards[0]!.apply()).toBe(true);
    expect(s.saved).toHaveLength(1);
  });

  test("other settings changed while the card waits stay", () => {
    const s = settings(EASY);
    askToAddLanguage("pl", s);
    s.saved.push({ ...EASY, tts: { default: "macos-say", languages: { en: "pokka", cs: "pokka" } } });
    s.cards[0]!.apply();
    expect(Object.keys(s.saved.at(-1)!.tts.languages).sort()).toEqual(["cs", "en", "pl"]);
  });

  test("the voice mode stays what it was, also where the new voice would read as another mode", () => {
    const fromBefore: VoiceChoices = { ...EASY, tts: { default: "macos-say", languages: { en: "kokoro-en" } } };
    const own: VoiceChoices = { ...EASY, tts: { default: "macos-say", languages: { en: "macos-say" } } };
    for (const [stored, mode] of [[EASY, "easy"], [fromBefore, "easy"], [own, "manual"], [{ ...EASY, mode: "cloud" }, "cloud"]] as const) {
      expect(voiceMode(stored)).toBe(mode);
      const s = settings(stored);
      askToAddLanguage("pl", s);
      s.cards[0]!.apply();
      expect(s.saved.map(voiceMode)).toEqual([mode]);
    }
  });

  test("the card warns when the listening model does not know the language, unless a cloud service listens", () => {
    const parakeet: VoiceChoices = { ...EASY, mode: "manual", stt: "parakeet-tdt-0.6b-v3" };
    const detail = (lang: "ja" | "pl", more?: Partial<LanguageSettings>) => {
      const s = settings(parakeet, more);
      askToAddLanguage(lang, s);
      return s.cards[0]!.detail;
    };
    expect(detail("ja")).toBe("The listening model you chose does not know this language.");
    expect(detail("pl")).toBeUndefined();
    expect(detail("ja", { cloudHears: () => true })).toBeUndefined();
  });

  test("the card says how much will download, and it is fetched only after the button", () => {
    const s = settings(EASY, { absent: (id) => id === "pokka" });
    askToAddLanguage("pl", s);
    expect(s.cards[0]!.detail).toBe(`Its voice will download, ${mbOf("pokka")} MB.`);
    expect(s.fetched).toEqual([]);
    s.cards[0]!.apply();
    expect(s.fetched).toEqual(["pokka"]);
    const both = settings(EASY, { absent: () => true });
    askToAddLanguage("pl", both);
    expect(both.cards[0]!.detail).toBe(`${mbOf("pokka") + mbOf("whisper-large-v3-turbo")} MB will download for it.`);
  });

  test("settings that cannot be saved add nothing and fetch nothing", () => {
    const s = settings(EASY, { save: () => false, absent: () => true });
    askToAddLanguage("pl", s);
    expect(s.cards[0]!.apply()).toBe(false);
    expect(s.fetched).toEqual([]);
  });
});
