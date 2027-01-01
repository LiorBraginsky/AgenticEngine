import { addedLanguages, DEFAULT_STT, hearsAtLast, hearsFirst, isKeptLocal, listensWith, recommendedVoice, setListening, speakerIn, VOICE_MODELS, voiceMode, type VoiceChoices, type VoiceMode, type VoiceServiceView } from "@agentic/contracts";
import { byEnglishName, DEFAULT_LANGUAGE } from "../../onboarding/language.js";
import type { EngineSettings, VoiceLanguage, VoiceModel } from "../types.js";

export type VoiceSettings = EngineSettings["voice"];

export function tableLanguages(voice: Pick<VoiceChoices, "tts">): VoiceLanguage[] {
  return [DEFAULT_LANGUAGE, ...byEnglishName(addedLanguages(voice).filter((l) => l !== DEFAULT_LANGUAGE))];
}

export const speaksWith = (voice: VoiceChoices, lang: VoiceLanguage): string => voice.tts.languages[lang] ?? voice.tts.default;

export function pickListening(voice: VoiceSettings, langs: readonly VoiceLanguage[], id: string): void {
  const before = structuredClone(voice);
  setListening(voice, (l) => (langs.includes(l) ? id : listensWith(before, l)));
}

export function speakHere(voice: VoiceChoices, lang: VoiceLanguage, model: string | null): void {
  const { localLanguages = [], ...cloud } = voice.cloud ?? { services: [] };
  const kept = [...localLanguages.filter((l) => l !== lang), ...(model === null ? [] : [lang])];
  if (model !== null) voice.tts.languages[lang] = model;
  if (voice.cloud !== undefined || kept.length > 0) voice.cloud = { ...cloud, ...(kept.length > 0 ? { localLanguages: kept } : {}) };
}

export function removeLanguage(voice: VoiceChoices, lang: VoiceLanguage): void {
  speakHere(voice, lang, null);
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
  if (mode === "cloud") return { hear: voice.cloud?.hear === undefined ? hear : [], speak: voice.cloud?.speak === undefined ? speak : unique(languages.filter((l) => isKeptLocal(voice, l)).map((l) => speaksWith(voice, l))) };
  return { hear, speak };
}

export const BUILT_IN_VOICES: readonly string[] = VOICE_MODELS.filter((m) => m.stage === "tts" && m.sizeMb === 0).map((m) => m.id);

export function newlyNeeded(before: VoiceSettings, after: VoiceSettings): string[] {
  const needed = (voice: VoiceSettings, mode = voiceMode(voice)): string[] => {
    const { hear, speak } = neededModels(voice, mode);
    return [...hear, ...speak, ...(mode === "cloud" && voice.cloud?.speak !== undefined ? [] : BUILT_IN_VOICES)];
  };
  const had = [...needed(before), ...needed(before, voiceMode(after))];
  return unique(needed(after)).filter((id) => !had.includes(id));
}

export function resumedBy(after: VoiceSettings, cutShort: readonly string[]): string[] {
  const { hear, speak } = neededModels(after, voiceMode(after));
  return unique([...hear, ...speak]).filter((id) => cutShort.includes(id));
}

export function withKnownServices(voice: VoiceSettings, known: readonly Pick<VoiceServiceView, "id" | "hears" | "speaks">[]): VoiceSettings {
  if (voice.cloud === undefined) return voice;
  const { hear, speak, ...rest } = voice.cloud;
  const does = (id: string, job: "hears" | "speaks"): boolean => rest.services.includes(id) && known.some((x) => x.id === id && x[job]);
  return { ...voice, cloud: { ...rest, ...(hear !== undefined && does(hear.service, "hears") ? { hear } : {}), ...(speak !== undefined && does(speak.service, "speaks") ? { speak } : {}) } };
}

export const isSpokenByService = (voice: VoiceChoices, lang: VoiceLanguage): boolean =>
  voiceMode(voice) === "cloud" && voice.cloud?.speak !== undefined && !isKeptLocal(voice, lang);

export function modelHere(voice: VoiceChoices, stage: VoiceModel["stage"], l: VoiceLanguage): string {
  const easy = voiceMode(voice) === "easy";
  if (stage === "stt") return easy ? DEFAULT_STT : hearsAtLast(voice, l);
  return easy ? recommendedVoice(l) : speaksWith(voice, l);
}

export function languagesOf(voice: VoiceChoices, { id, stage }: Pick<VoiceModel, "id" | "stage">): VoiceLanguage[] {
  return tableLanguages(voice).filter((l) => modelHere(voice, stage, l) === id && (stage === "stt" || !isSpokenByService(voice, l)));
}

export function keptModels(voice: VoiceChoices): string[] {
  const modes = new Set<VoiceMode>(["manual", voiceMode(voice)]);
  return [...modes].flatMap((mode) => Object.values(neededModels(voice, mode)).flat());
}

export function speakerId(voice: VoiceSettings, model: VoiceModel): string | undefined {
  return speakerIn(model, voice);
}

export function listed(names: readonly string[], word: "and" | "or" = "and"): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${word} ${names[names.length - 1] ?? ""}`;
}
