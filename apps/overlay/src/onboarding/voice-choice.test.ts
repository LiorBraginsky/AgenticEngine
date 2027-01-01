import { expect, test } from "bun:test";
import { DEFAULT_STT, recommendedVoice, type VoiceChoices } from "@agentic/contracts";
import { VOICE_HELPER_IDS } from "./language.js";
import { fetchChosen, parseVoiceChoice, withLanguages, type VoiceChoice } from "./voice-choice.js";

const EN = recommendedVoice("en");
const UK = recommendedVoice("uk");
const HAND = "kokoro-en";
const byHand: VoiceChoices = { stt: DEFAULT_STT, mode: "manual", tts: { default: HAND, languages: { en: HAND } } };
const base: VoiceChoices = { stt: DEFAULT_STT, tts: { default: EN, languages: { en: EN } } };

async function fetched(voice: VoiceChoices, choice: VoiceChoice, current = (): boolean => true, answers: boolean[] = [], enabled = true): Promise<string[]> {
  const calls: string[] = [];
  await fetchChosen({ ...voice, enabled }, choice, {
    download: (m) => Promise.resolve(calls.push(`get ${m}`)),
    stop: (m) => { calls.push(`stop ${m}`); return Promise.resolve(answers.shift() ?? true); },
    current: () => current() && calls.length < 20,
  });
  return calls;
}

test("an added language gets its recommended voice, a stored voice is never replaced, a removed one goes with its listening model", () => {
  const stored: VoiceChoices = { ...base, listen: { uk: "x" }, tts: { default: EN, languages: { en: "macos-say", uk: "other" } } };
  expect(withLanguages(stored, { add: ["en", "de"], remove: ["uk"] })).toEqual({ stt: DEFAULT_STT, tts: { default: EN, languages: { en: "macos-say", de: recommendedVoice("de") } } });
  expect(stored.tts.languages.uk).toBe("other");
  expect(withLanguages(base, { add: [], remove: ["uk"] })).toEqual(base);
});

test("a changed language never switches the mode of a file that has none saved", () => {
  const old: VoiceChoices = { stt: DEFAULT_STT, tts: { default: "macos-say", languages: { en: HAND } } };
  expect(withLanguages(old, { add: ["uk"], remove: [] })).toEqual({ ...old, mode: "easy", tts: { default: "macos-say", languages: { en: HAND, uk: UK } } });
  const picked: VoiceChoices = { ...old, tts: { default: "macos-say", languages: { en: HAND, uk: UK } } };
  expect(withLanguages(picked, { add: [], remove: ["uk"] })).toEqual({ ...old, mode: "manual" });
});

test("parseVoiceChoice keeps known languages and refuses what is no choice", () => {
  expect(parseVoiceChoice({ add: ["xx", "uk", 7], remove: ["uk", "de"] })).toEqual({ add: ["uk"], remove: ["de"] });
  for (const bad of [null, "uk", {}, { add: ["uk"] }, { add: "uk", remove: [] }]) expect(parseVoiceChoice(bad)).toBeUndefined();
});

test("a removed language's voice is stopped before the needed parts are asked for", async () => {
  const needed = [DEFAULT_STT, HAND, ...VOICE_HELPER_IDS].map((id) => `get ${id}`);
  expect(await fetched(byHand, { add: [], remove: ["uk"] })).toEqual([`stop ${UK}`, ...needed]);
  expect(await fetched(byHand, { add: [], remove: [] })).toEqual(needed);
  expect(await fetched(base, { add: [], remove: ["uk"] })).not.toContain(`stop ${UK}`);
});

test("a voice another language still speaks with is not stopped", async () => {
  const shared = recommendedVoice("ru");
  const voice: VoiceChoices = { ...base, tts: { default: EN, languages: { en: EN, de: shared } }, mode: "manual" };
  const calls = await fetched(voice, { add: [], remove: ["ru"] });
  expect(calls).toContain(`get ${shared}`);
  expect(calls).not.toContain(`stop ${shared}`);
});

test("a stop that got no answer is tried again; with a cloud voice the fallback's voice is kept", async () => {
  const calls = await fetched(byHand, { add: [], remove: ["uk"] }, () => true, [false, true]);
  expect(calls.filter((c) => c.startsWith("stop"))).toEqual([`stop ${UK}`, `stop ${UK}`]);
  const shared = recommendedVoice("ru");
  const cloud: VoiceChoices = { ...base, mode: "cloud", cloud: { services: ["x"], speak: { service: "x", voice: "v", name: "V" } }, tts: { default: EN, languages: { de: shared } } };
  expect(await fetched(cloud, { add: [], remove: ["ru"] })).not.toContain(`stop ${shared}`);
});

test("a newer choice ends the older one's requests", async () => {
  let asked = 0;
  expect(await fetched(base, { add: [], remove: [] }, () => ++asked <= 1)).toEqual([`get ${DEFAULT_STT}`]);
});

test("with voice off nothing is asked for, and a removed language's voice is still stopped", async () => {
  expect(await fetched(base, { add: ["uk"], remove: [] }, () => true, [], false)).toEqual([]);
  expect(await fetched(byHand, { add: [], remove: ["uk"] }, () => true, [], false)).toEqual([`stop ${UK}`]);
});
