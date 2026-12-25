import { addedLanguages, DEFAULT_STT, hearsFirst, listensWith, recommendedVoice, voiceMode, type VoiceChoices, type VoiceMode } from "@agentic/contracts";
import { byEnglishName, DEFAULT_LANGUAGE } from "../../onboarding/language.js";
import type { EngineSettings, VoiceLanguage, VoiceModel } from "../types.js";

export type VoiceSettings = EngineSettings["voice"];

export function tableLanguages(voice: Pick<VoiceChoices, "tts">): VoiceLanguage[] {
  return [DEFAULT_LANGUAGE, ...byEnglishName(addedLanguages(voice).filter((l) => l !== DEFAULT_LANGUAGE))];
}

export const speaksWith = (voice: VoiceChoices, lang: VoiceLanguage): string => voice.tts.languages[lang] ?? voice.tts.default;

function setListen(voice: VoiceChoices, listen: NonNullable<VoiceChoices["listen"]>): void {
  if (Object.keys(listen).length === 0) delete voice.listen;
  else voice.listen = listen;
}

export function pickListening(voice: VoiceSettings, langs: readonly VoiceLanguage[], id: string): void {
  const listen = Object.fromEntries(tableLanguages(voice).map((l) => [l, langs.includes(l) ? id : listensWith(voice, l)]));
  voice.stt = hearsFirst({ ...voice, listen });
  setListen(voice, Object.fromEntries(Object.entries(listen).filter(([, model]) => model !== voice.stt)));
}

export function addLanguage(voice: VoiceChoices, lang: VoiceLanguage): void {
  voice.tts.languages[lang] = recommendedVoice(lang);
}

export function removeLanguage(voice: VoiceChoices, lang: VoiceLanguage): void {
  delete voice.tts.languages[lang];
  setListen(voice, Object.fromEntries(Object.entries(voice.listen ?? {}).filter(([l]) => l !== lang)));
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
  const hear = unique([hearsFirst(voice), ...languages.map((l) => listensWith(voice, l))]);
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
