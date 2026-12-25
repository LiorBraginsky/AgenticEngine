import type { SilenceMinutes } from "./limits.js";
import { DEFAULT_STT, DEFAULT_VOICE_LANGUAGE, recommendedVoice, VOICE_LANGUAGES, VOICE_MODELS, type VoiceLanguage } from "./voice-catalog.js";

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
  silenceMinutes?: SilenceMinutes | undefined;
}

export interface VoiceChoices extends VoiceModeSettings {
  stt: string;
  tts: { default: string; languages: Partial<Record<VoiceLanguage, string>> };
}

export function addedLanguages(voice: Pick<VoiceChoices, "tts">): VoiceLanguage[] {
  return VOICE_LANGUAGES.filter((l) => l === DEFAULT_VOICE_LANGUAGE || voice.tts.languages[l] !== undefined);
}

export function voiceMode(voice: VoiceChoices): VoiceMode {
  if (voice.mode !== undefined) return voice.mode;
  const recommended = addedLanguages(voice).every((l) => (voice.tts.languages[l] ?? voice.tts.default) === recommendedVoice(l));
  return voice.stt === DEFAULT_STT && recommended ? "easy" : "manual";
}

export function speakerOf(voice: Pick<VoiceModeSettings, "speakers">, modelId: string): string | undefined {
  return voice.speakers?.[modelId] ?? VOICE_MODELS.find((m) => m.id === modelId)?.defaultVoice;
}
