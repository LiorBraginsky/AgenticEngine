import { VOICE_LANGUAGES, type EngineSettings, type VoiceLanguage } from "../settings/types.js";

export interface LanguagePack {
  name: string;
  english: string;
  tts: string;
}

export const LANGUAGE_PACKS: Readonly<Record<VoiceLanguage, LanguagePack>> = {
  uk: { name: "Українська", english: "Ukrainian", tts: "holos-uk" },
  en: { name: "English", english: "English", tts: "kokoro-en" },
  ru: { name: "Русский", english: "Russian", tts: "qwen3-tts-ru" },
};

export const RECOMMENDED_STT = "parakeet-tdt-0.6b-v3";

export const DEFAULT_LANGUAGE: VoiceLanguage = "en";

export function parseVoiceLanguage(x: unknown): VoiceLanguage | undefined {
  return VOICE_LANGUAGES.find((l) => l === x);
}

export interface VoiceChoice {
  languages: VoiceLanguage[];
  stt?: string;
  voices: Partial<Record<VoiceLanguage, string>>;
}

export function recommendedVoices(languages: readonly VoiceLanguage[]): { stt: string; voices: Partial<Record<VoiceLanguage, string>> } {
  const voices: Partial<Record<VoiceLanguage, string>> = {};
  for (const l of languages) voices[l] = LANGUAGE_PACKS[l].tts;
  return { stt: RECOMMENDED_STT, voices };
}

const isModelId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 64;

export function parseVoiceChoice(x: unknown): VoiceChoice | undefined {
  if (typeof x !== "object" || x === null) return undefined;
  const raw = x as { languages?: unknown; stt?: unknown; voices?: unknown };
  if (!Array.isArray(raw.languages)) return undefined;
  const listed: unknown[] = raw.languages;
  const languages = VOICE_LANGUAGES.filter((l) => listed.includes(l));
  const voices: Partial<Record<VoiceLanguage, string>> = {};
  if (typeof raw.voices === "object" && raw.voices !== null) {
    for (const l of languages) {
      const v = (raw.voices as Record<string, unknown>)[l];
      if (isModelId(v)) voices[l] = v;
    }
  }
  return { languages, ...(isModelId(raw.stt) ? { stt: raw.stt } : {}), voices };
}

export function withVoiceChoice(s: EngineSettings, c: VoiceChoice): EngineSettings {
  if (c.stt === undefined && Object.keys(c.voices).length === 0) return s;
  return {
    ...s,
    voice: { ...s.voice, stt: c.stt ?? s.voice.stt, tts: { ...s.voice.tts, languages: { ...s.voice.tts.languages, ...c.voices } } },
  };
}

export function voiceFor(s: EngineSettings, lang: VoiceLanguage): string {
  return s.voice.tts.languages[lang] ?? s.voice.tts.default;
}

export function formatSize(mb: number): string {
  return mb >= 1000 ? `${(Math.round(mb / 100) / 10).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export const VOICE_HELPER_IDS: readonly string[] = ["silero-vad", "smart-turn-v3"];

export function choiceDownloads(s: EngineSettings, c: VoiceChoice): string[] {
  return [...new Set([s.voice.stt, ...c.languages.map((l) => voiceFor(s, l)), ...VOICE_HELPER_IDS])];
}
