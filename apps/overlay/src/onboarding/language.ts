import { DEFAULT_STT, DEFAULT_VOICE_LANGUAGE, recommendedVoice } from "@agentic/contracts";
import { VOICE_LANGUAGES, type VoiceLanguage } from "../settings/types.js";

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

export const LANGUAGE_PACKS = Object.fromEntries(
  VOICE_LANGUAGES.map((l) => [l, { name: NAMES[l][0], english: NAMES[l][1], tts: recommendedVoice(l) }]),
) as Readonly<Record<VoiceLanguage, LanguagePack>>;

export function byEnglishName(languages: readonly VoiceLanguage[]): VoiceLanguage[] {
  return [...languages].sort((a, b) => LANGUAGE_PACKS[a].english.localeCompare(LANGUAGE_PACKS[b].english, "en"));
}

export const RECOMMENDED_STT = DEFAULT_STT;

export const DEFAULT_LANGUAGE: VoiceLanguage = DEFAULT_VOICE_LANGUAGE;

export function parseVoiceLanguage(x: unknown): VoiceLanguage | undefined {
  return VOICE_LANGUAGES.find((l) => l === x);
}

export function formatSize(mb: number): string {
  return mb >= 1000 ? `${(Math.round(mb / 100) / 10).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export const VOICE_HELPER_IDS: readonly string[] = ["silero-vad", "smart-turn-v3"];
