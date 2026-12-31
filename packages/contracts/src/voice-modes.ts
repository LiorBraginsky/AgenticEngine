import type { SilenceMinutes } from "./limits.js";
import { DEFAULT_STT, DEFAULT_VOICE_LANGUAGE, VOICE_LANGUAGES, VOICE_MODELS, onceRecommendedVoice, recommendedVoice, type VoiceLanguage, type VoiceModel } from "./voice-catalog.js";

export const VOICE_MODES = ["easy", "manual", "cloud"] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];

export const MAX_VOICE_SERVICES = 16;

export interface CloudHearing {
  service: string;
  model?: string | undefined;
}

export interface CloudSpeaking {
  service: string;
  voice: string;
  name: string;
  model?: string | undefined;
}

export interface CustomVoiceService {
  baseUrl: string;
  hearModel?: string | undefined;
  speakModel?: string | undefined;
  voice?: string | undefined;
}

export interface CloudVoice {
  services: string[];
  hear?: CloudHearing | undefined;
  speak?: CloudSpeaking | undefined;
  localLanguages?: VoiceLanguage[] | undefined;
  custom?: CustomVoiceService | undefined;
}

export interface VoiceModeSettings {
  mode?: VoiceMode | undefined;
  listen?: Partial<Record<VoiceLanguage, string>> | undefined;
  speakers?: Record<string, string> | undefined;
  cloud?: CloudVoice | undefined;
  silenceMinutes?: SilenceMinutes | undefined;
}

export interface VoiceChoices extends VoiceModeSettings {
  stt: string;
  tts: { default: string; languages: Partial<Record<VoiceLanguage, string>> };
}

export function addedLanguages(voice: Pick<VoiceChoices, "tts">): VoiceLanguage[] {
  return VOICE_LANGUAGES.filter((l) => l === DEFAULT_VOICE_LANGUAGE || voice.tts.languages[l] !== undefined);
}

export const isKeptLocal = (voice: Pick<VoiceChoices, "cloud">, lang: string): boolean => voice.cloud?.localLanguages?.some((l) => l === lang) ?? false;

export const listensWith = (voice: Pick<VoiceChoices, "stt" | "listen">, lang: VoiceLanguage): string => voice.listen?.[lang] ?? voice.stt;

export const modelKnows = (id: string, lang: VoiceLanguage): boolean => VOICE_MODELS.find((m) => m.id === id)?.languages.includes(lang) ?? false;

export function hearsFirst(voice: Pick<VoiceChoices, "stt" | "listen" | "tts">): string {
  const languages = addedLanguages(voice);
  const chosen = new Set(languages.map((l) => listensWith(voice, l)));
  const knows = (id: string): number => languages.filter((l) => modelKnows(id, l)).length;
  const ranked = [voice.stt, listensWith(voice, DEFAULT_VOICE_LANGUAGE), ...chosen].filter((id) => chosen.has(id)).map((id) => ({ id, known: knows(id) }));
  return ranked.reduce((best, next) => (next.known > best.known ? next : best)).id;
}

export function hearsAtLast(voice: Pick<VoiceChoices, "stt" | "listen" | "tts">, lang: VoiceLanguage): string {
  const own = listensWith(voice, lang);
  return modelKnows(own, lang) ? own : hearsFirst(voice);
}

export function setListening(voice: VoiceChoices, chosen: (l: VoiceLanguage) => string): void {
  const rows = addedLanguages(voice).map((l) => [l, chosen(l)] as const);
  voice.stt = hearsFirst({ ...voice, listen: Object.fromEntries(rows) });
  const listen = Object.fromEntries(rows.filter(([, model]) => model !== voice.stt));
  if (Object.keys(listen).length === 0) delete voice.listen;
  else voice.listen = listen;
}

export function addLanguage(voice: VoiceChoices, lang: VoiceLanguage): void {
  const before = structuredClone(voice);
  const used = [hearsFirst(before), ...addedLanguages(before).map((l) => listensWith(before, l))];
  const ears = used.find((id) => modelKnows(id, lang)) ?? hearsFirst(before);
  voice.tts.languages[lang] = recommendedVoice(lang);
  setListening(voice, (l) => (l === lang ? ears : listensWith(before, l)));
}

export function voiceMode(voice: VoiceChoices): VoiceMode {
  if (voice.mode !== undefined) return voice.mode;
  const all = (pick: (l: VoiceLanguage) => string): boolean => addedLanguages(voice).every((l) => (voice.tts.languages[l] ?? voice.tts.default) === pick(l));
  return voice.stt === DEFAULT_STT && (all(recommendedVoice) || all(onceRecommendedVoice)) ? "easy" : "manual";
}

export function speakerIn(model: Pick<VoiceModel, "id" | "languages" | "voices" | "defaultVoice">, voice: Pick<VoiceChoices, "speakers" | "tts">): string | undefined {
  const chosen = voice.speakers?.[model.id];
  if (chosen !== undefined) return chosen;
  const spoken = addedLanguages(voice).filter((l) => model.languages.includes(l));
  const usual = model.voices?.find((v) => v.id === model.defaultVoice);
  if (usual !== undefined && spoken.includes(usual.lang)) return usual.id;
  const added = spoken.filter((l) => l !== DEFAULT_VOICE_LANGUAGE);
  const own = (added.length > 0 ? added : [DEFAULT_VOICE_LANGUAGE]).flatMap((l) => model.voices?.find((v) => v.lang === l) ?? []);
  return own[0]?.id ?? model.defaultVoice;
}

export function speakerOf(voice: Pick<VoiceChoices, "speakers" | "tts">, modelId: string): string | undefined {
  const model = VOICE_MODELS.find((m) => m.id === modelId);
  return model === undefined ? voice.speakers?.[modelId] : speakerIn(model, voice);
}
