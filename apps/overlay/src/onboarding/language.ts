import { DEFAULT_STT, DEFAULT_VOICE_LANGUAGE, VOICE_MODELS } from "@agentic/contracts";
import { VOICE_LANGUAGES, type EngineSettings, type VoiceLanguage, type VoiceModel } from "../settings/types.js";
import { madeFor } from "./model-rank.js";

export interface LanguagePack {
  name: string;
  english: string;
  tts: string;
}

const NAMES: Readonly<Record<VoiceLanguage, readonly [name: string, english: string]>> = {
  uk: ["Українська", "Ukrainian"],
  en: ["English", "English"],
  ru: ["Русский", "Russian"],
  ar: ["العربية", "Arabic"],
  bg: ["Български", "Bulgarian"],
  bn: ["বাংলা", "Bengali"],
  ca: ["Català", "Catalan"],
  cs: ["Čeština", "Czech"],
  da: ["Dansk", "Danish"],
  de: ["Deutsch", "German"],
  el: ["Ελληνικά", "Greek"],
  es: ["Español", "Spanish"],
  fi: ["Suomi", "Finnish"],
  fr: ["Français", "French"],
  he: ["עברית", "Hebrew"],
  hi: ["हिन्दी", "Hindi"],
  hr: ["Hrvatski", "Croatian"],
  hu: ["Magyar", "Hungarian"],
  id: ["Bahasa Indonesia", "Indonesian"],
  it: ["Italiano", "Italian"],
  ja: ["日本語", "Japanese"],
  kk: ["Қазақша", "Kazakh"],
  kn: ["ಕನ್ನಡ", "Kannada"],
  ko: ["한국어", "Korean"],
  lt: ["Lietuvių", "Lithuanian"],
  ms: ["Bahasa Melayu", "Malay"],
  nl: ["Nederlands", "Dutch"],
  no: ["Norsk", "Norwegian"],
  pl: ["Polski", "Polish"],
  pt: ["Português", "Portuguese"],
  ro: ["Română", "Romanian"],
  sk: ["Slovenčina", "Slovak"],
  sl: ["Slovenščina", "Slovenian"],
  sv: ["Svenska", "Swedish"],
  ta: ["தமிழ்", "Tamil"],
  te: ["తెలుగు", "Telugu"],
  th: ["ไทย", "Thai"],
  tr: ["Türkçe", "Turkish"],
  vi: ["Tiếng Việt", "Vietnamese"],
  zh: ["中文", "Chinese"],
};

const speaker = (l: VoiceLanguage): VoiceModel | undefined =>
  VOICE_MODELS.find((m) => m.stage === "tts" && madeFor(m, l)) ?? VOICE_MODELS.find((m) => m.stage === "tts" && m.isDefault && m.languages.includes(l));

export const LANGUAGE_PACKS = Object.fromEntries(
  VOICE_LANGUAGES.map((l) => [l, { name: NAMES[l][0], english: NAMES[l][1], tts: speaker(l)?.id ?? "" }]),
) as Readonly<Record<VoiceLanguage, LanguagePack>>;

export function byEnglishName(languages: readonly VoiceLanguage[]): VoiceLanguage[] {
  return [...languages].sort((a, b) => LANGUAGE_PACKS[a].english.localeCompare(LANGUAGE_PACKS[b].english, "en"));
}

export const RECOMMENDED_STT = DEFAULT_STT;

export const DEFAULT_LANGUAGE: VoiceLanguage = DEFAULT_VOICE_LANGUAGE;

export function parseVoiceLanguage(x: unknown): VoiceLanguage | undefined {
  return VOICE_LANGUAGES.find((l) => l === x);
}

export interface VoiceChoice {
  languages: VoiceLanguage[];
  stt?: string;
  voices: Partial<Record<VoiceLanguage, string>>;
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
