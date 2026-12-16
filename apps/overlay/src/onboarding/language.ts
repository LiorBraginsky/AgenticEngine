/**
 * Languages and their voice models (onboarding step, owner 2026-12-11 and 2026-12-14): the user
 * lists the languages they speak, and for each sees the model that speaks it, plus the one model
 * that listens. They can change any of them and download them right there, so voice is ready
 * before the pill first opens. It locks nothing (ADR-0020 decision 4): input is never locked,
 * replies stay "same as I speak" (voice.replyLanguage is not touched), and languages not listed
 * keep their own voices. Only voice.stt and the listed languages' voices
 * (voice.tts.languages[lang]) change.
 *
 * One STT for all languages, not one per language. Rows show the models the Engine uses now
 * (language-step.ts setStored); until the Engine answers they show the recommended ones
 * (LANGUAGE_PACKS; the first language's STT). Only a model the user picked is written
 * (VoiceChoice), so moving on unchanged replaces nothing (catalog ids, daemon settings/catalog.ts).
 */
import { VOICE_LANGUAGES, type EngineSettings, type VoiceLanguage } from "../settings/types.js";

export interface LanguagePack {
  /** The language's own name, as its speakers write it. */
  name: string;
  /** Its English name, for a reader who doesn't read that script. */
  english: string;
  /** Catalog ids. */
  stt: string;
  tts: string;
}

export const LANGUAGE_PACKS: Readonly<Record<VoiceLanguage, LanguagePack>> = {
  // Parakeet's Ukrainian fine-tune also hears English words inside Ukrainian (surzhyk, code-switching).
  uk: { name: "Українська", english: "Ukrainian", stt: "parakeet-tdt-0.6b-v3-uk", tts: "holos-uk" },
  en: { name: "English", english: "English", stt: "parakeet-tdt-0.6b-v3", tts: "kokoro-en" },
  // Whisper turbo hears Russian better than either Parakeet (catalog note).
  ru: { name: "Русский", english: "Russian", stt: "whisper-large-v3-turbo", tts: "qwen3-tts-ru" },
};

/** The language the step starts with (owner 2026-12-14); more are added with "Add language". */
export const DEFAULT_LANGUAGE: VoiceLanguage = "en";

export function parseVoiceLanguage(x: unknown): VoiceLanguage | undefined {
  return VOICE_LANGUAGES.find((l) => l === x);
}

/**
 * What the step hands over: the languages listed, and only the models the user picked there
 * (Change, or Download of the model shown). A row left alone names no model, so the write keeps
 * whatever the Engine uses for it: the step may be confirmed before the Engine's settings
 * reached it, and must never replace stored models with its own guess.
 */
export interface VoiceChoice {
  languages: VoiceLanguage[];
  stt?: string;
  voices: Partial<Record<VoiceLanguage, string>>;
}

/** The models a row shows before the Engine's own are known: the first language's STT, each language's voice. */
export function recommendedVoices(languages: readonly VoiceLanguage[]): { stt: string; voices: Partial<Record<VoiceLanguage, string>> } {
  const voices: Partial<Record<VoiceLanguage, string>> = {};
  for (const l of languages) voices[l] = LANGUAGE_PACKS[l].tts;
  return { stt: LANGUAGE_PACKS[languages[0] ?? DEFAULT_LANGUAGE].stt, voices };
}

/** Shape only (ids are short strings): the Engine validates the ids and refuses unknown ones. */
const isModelId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 64;

/** A VoiceChoice from an event payload (widget → main), or undefined when it is not one. */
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

/** The picks applied to settings: a picked STT and picked voices; everything else as it was. */
export function withVoiceChoice(s: EngineSettings, c: VoiceChoice): EngineSettings {
  if (c.stt === undefined && Object.keys(c.voices).length === 0) return s;
  return {
    ...s,
    voice: { ...s.voice, stt: c.stt ?? s.voice.stt, tts: { ...s.voice.tts, languages: { ...s.voice.tts.languages, ...c.voices } } },
  };
}

/** The voice that speaks `lang` under these settings (its own, else the default one). */
export function voiceFor(s: EngineSettings, lang: VoiceLanguage): string {
  return s.voice.tts.languages[lang] ?? s.voice.tts.default;
}

/** "2.5 GB" / "345 MB". */
export function formatSize(mb: number): string {
  return mb >= 1000 ? `${(Math.round(mb / 100) / 10).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** Voice activity + end-of-turn helpers every voice session needs (daemon catalog VOICE_HELPERS). */
export const VOICE_HELPER_IDS: readonly string[] = ["silero-vad", "smart-turn-v3"];

/**
 * What to download once a choice is stored: the STT, the voice of each listed language and the
 * helpers, read from the settings as they are after the write. The Engine skips what it has.
 */
export function choiceDownloads(s: EngineSettings, c: VoiceChoice): string[] {
  return [...new Set([s.voice.stt, ...c.languages.map((l) => voiceFor(s, l)), ...VOICE_HELPER_IDS])];
}
