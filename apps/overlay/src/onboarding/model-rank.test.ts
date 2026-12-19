import { expect, test } from "bun:test";
import { betterListening, rankFor, suggestions } from "./model-rank.js";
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
  // Two added languages: both tuned models lead, in the catalogue's order; a model that does not
  // hear every language of the user is last.
  expect(ids(rankFor(models, "stt", ["en", "uk", "ru"]))).toEqual(["tuned-ru", "tuned-uk", "base", "en-only"]);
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
  // Already on a model tuned for one of two languages: the other tuned model is no better.
  expect(betterListening(models, ["uk", "ru"], "tuned-uk")).toBeUndefined();
});
