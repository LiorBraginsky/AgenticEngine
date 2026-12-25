import { DEFAULT_STT, DEFAULT_VOICE_LANGUAGE, VOICE_LANGUAGES, VOICE_MODELS, onceRecommendedVoice, recommendedVoice, type VoiceLanguage } from "./voice-catalog.js";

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
  custom?: CustomVoiceService | undefined;
}

export interface VoiceModeSettings {
  mode?: VoiceMode | undefined;
  listen?: Partial<Record<VoiceLanguage, string>> | undefined;
  speakers?: Record<string, string> | undefined;
  cloud?: CloudVoice | undefined;
}

export interface VoiceChoices extends VoiceModeSettings {
  stt: string;
  tts: { default: string; languages: Partial<Record<VoiceLanguage, string>> };
}

export function addedLanguages(voice: Pick<VoiceChoices, "tts">): VoiceLanguage[] {
  return VOICE_LANGUAGES.filter((l) => l === DEFAULT_VOICE_LANGUAGE || voice.tts.languages[l] !== undefined);
}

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

export function voiceMode(voice: VoiceChoices): VoiceMode {
  if (voice.mode !== undefined) return voice.mode;
  const all = (pick: (l: VoiceLanguage) => string): boolean => addedLanguages(voice).every((l) => (voice.tts.languages[l] ?? voice.tts.default) === pick(l));
  return voice.stt === DEFAULT_STT && (all(recommendedVoice) || all(onceRecommendedVoice)) ? "easy" : "manual";
}

export function speakerOf(voice: Pick<VoiceModeSettings, "speakers">, modelId: string): string | undefined {
  return voice.speakers?.[modelId] ?? VOICE_MODELS.find((m) => m.id === modelId)?.defaultVoice;
}
