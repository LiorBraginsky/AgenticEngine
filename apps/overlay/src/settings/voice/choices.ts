import { addedLanguages, DEFAULT_STT, hearsAtLast, hearsFirst, listensWith, modelKnows, recommendedVoice, voiceMode, type VoiceChoices, type VoiceMode } from "@agentic/contracts";
import { byEnglishName, DEFAULT_LANGUAGE } from "../../onboarding/language.js";
import type { EngineSettings, VoiceLanguage, VoiceModel } from "../types.js";

export type VoiceSettings = EngineSettings["voice"];

export function tableLanguages(voice: Pick<VoiceChoices, "tts">): VoiceLanguage[] {
  return [DEFAULT_LANGUAGE, ...byEnglishName(addedLanguages(voice).filter((l) => l !== DEFAULT_LANGUAGE))];
}

export const speaksWith = (voice: VoiceChoices, lang: VoiceLanguage): string => voice.tts.languages[lang] ?? voice.tts.default;

function setListening(voice: VoiceChoices, chosen: (l: VoiceLanguage) => string): void {
  const rows = addedLanguages(voice).map((l) => [l, chosen(l)] as const);
  voice.stt = hearsFirst({ ...voice, listen: Object.fromEntries(rows) });
  const listen = Object.fromEntries(rows.filter(([, model]) => model !== voice.stt));
  if (Object.keys(listen).length === 0) delete voice.listen;
  else voice.listen = listen;
}

export function pickListening(voice: VoiceSettings, langs: readonly VoiceLanguage[], id: string): void {
  const before = structuredClone(voice);
  setListening(voice, (l) => (langs.includes(l) ? id : listensWith(before, l)));
}

export function addLanguage(voice: VoiceChoices, lang: VoiceLanguage): void {
  const before = structuredClone(voice);
  const used = [hearsFirst(before), ...addedLanguages(before).map((l) => listensWith(before, l))];
  const ears = used.find((id) => modelKnows(id, lang)) ?? hearsFirst(before);
  voice.tts.languages[lang] = recommendedVoice(lang);
  setListening(voice, (l) => (l === lang ? ears : listensWith(before, l)));
}

export function removeLanguage(voice: VoiceChoices, lang: VoiceLanguage): void {
  const before = structuredClone(voice);
  delete voice.tts.languages[lang];
  setListening(voice, (l) => listensWith(before, l));
}

export interface Needed {
  hear: string[];
  speak: string[];
}

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

export function neededModels(voice: VoiceChoices, mode: VoiceMode): Needed {
  const languages = tableLanguages(voice);
  if (mode === "easy") return { hear: [DEFAULT_STT], speak: unique(languages.map(recommendedVoice)) };
  const speak = unique(languages.map((l) => speaksWith(voice, l)));
  const hear = unique([hearsFirst(voice), ...languages.map((l) => hearsAtLast(voice, l))]);
  if (mode === "cloud") return { hear: voice.cloud?.hear === undefined ? hear : [], speak: voice.cloud?.speak === undefined ? speak : [] };
  return { hear, speak };
}

export function keptModels(voice: VoiceChoices): string[] {
  const mode = voiceMode(voice);
  const { hear, speak } = neededModels(voice, mode === "cloud" ? "manual" : mode);
  return [...hear, ...speak];
}

export function speakerId(voice: VoiceSettings, model: VoiceModel): string | undefined {
  return voice.speakers?.[model.id] ?? model.defaultVoice;
}

export function listed(names: readonly string[], word: "and" | "or" = "and"): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${word} ${names[names.length - 1] ?? ""}`;
}
