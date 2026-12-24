import { expect, test } from "bun:test";
import { betterListening, offered, rankFor, suggestions } from "./model-rank.js";
import type { VoiceModel } from "../settings/types.js";

const m = (id: string, stage: "stt" | "tts", languages: VoiceModel["languages"], extra: Partial<VoiceModel> = {}): VoiceModel => ({
  id, stage, label: id, languages, sizeMb: 100, license: "x", isDefault: false, ...extra,
});
const ALL = ["uk", "en", "ru"] as const;
const models: VoiceModel[] = [
  m("base", "stt", [...ALL], { isDefault: true }),
  m("tuned-ru", "stt", [...ALL], { tunedFor: ["ru"] }),
  m("tuned-uk", "stt", [...ALL], { tunedFor: ["uk"] }),
  m("en-only", "stt", ["en"]),
  m("any", "tts", [...ALL]),
  m("say", "tts", [...ALL], { isDefault: true }),
  m("uk-voice", "tts", ["uk"]),
  m("en-voice", "tts", ["en"], { isDefault: true }),
];
const ids = (xs: readonly VoiceModel[]): string[] => xs.map((x) => x.id);

test("listening: with English alone the default is first; an added language brings its tuned model to the top", () => {
  expect(ids(rankFor(models, "stt", ["en"]))).toEqual(["base", "tuned-ru", "tuned-uk", "en-only"]);
  expect(ids(rankFor(models, "stt", ["en", "uk"]))).toEqual(["tuned-uk", "base", "tuned-ru", "en-only"]);
  expect(ids(rankFor(models, "stt", ["en", "uk", "ru"]))).toEqual(["tuned-ru", "tuned-uk", "base", "en-only"]);
});

test("a fine-tune for a language nobody added is last and not offered, unless it is the model in use", () => {
  const own = [m("fine-uk", "stt", [...ALL], { tunedFor: ["uk"], fineTune: true }), ...models];
  const english = rankFor(own, "stt", ["en"]);
  expect(ids(english)).toEqual(["base", "tuned-ru", "tuned-uk", "en-only", "fine-uk"]);
  expect(ids(offered(english, ["en"], "base"))).not.toContain("fine-uk");
  expect(ids(offered(english, ["en"], "fine-uk"))).toContain("fine-uk");
  expect(ids(offered(rankFor(own, "stt", ["en", "uk"]), ["en", "uk"], "base"))[0]).toBe("fine-uk");
});

test("listening: hearing every added language comes before being tuned for one of them", () => {
  const wide = m("wide", "stt", ["uk", "en", "ru", "ja"]);
  const own = [...models, wide];
  expect(ids(rankFor(own, "stt", ["en", "uk", "ja"]))[0]).toBe("wide");
  expect(betterListening(own, ["en", "uk", "ja"], "tuned-uk")?.id).toBe("wide");
  expect(betterListening(own, ["en", "ja"], "wide")).toBeUndefined();
});

test("a voice: only the ones that speak the language; made for it first, then the default", () => {
  expect(ids(rankFor(models, "uk", ["en", "uk"]))).toEqual(["uk-voice", "say", "any"]);
  expect(ids(rankFor(models, "en", ["en"]))).toEqual(["en-voice", "say", "any"]);
});

test("the short list is the best three, and always holds the model in use", () => {
  const ranked = rankFor(models, "stt", ["en", "uk"]);
  expect(ids(suggestions(ranked, "base"))).toEqual(["tuned-uk", "base", "tuned-ru"]);
  expect(ids(suggestions(ranked, "en-only"))).toEqual(["tuned-uk", "base", "en-only"]);
  expect(ids(suggestions(ranked, "gone"))).toEqual(["tuned-uk", "base", "tuned-ru"]);
});

test("a better listening model is offered only when it is tuned for more of the user's languages", () => {
  expect(betterListening(models, ["en"], "base")).toBeUndefined();
  expect(betterListening(models, ["en", "uk"], "base")?.id).toBe("tuned-uk");
  expect(betterListening(models, ["en", "uk"], "tuned-uk")).toBeUndefined();
  expect(betterListening(models, ["uk", "ru"], "tuned-uk")).toBeUndefined();
});
