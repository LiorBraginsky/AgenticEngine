/**
 * Preferred language (onboarding step, Lior 2026-12-11): the language the user mostly speaks
 * picks the recommended voice models, so they download while onboarding is still open instead of
 * the first time voice opens. It locks nothing (ADR-0020 decision 4): input is never locked,
 * replies stay "same as I speak" (voice.replyLanguage is not touched), and the other languages
 * keep their own voices. Only voice.stt and that language's voice (voice.tts.languages[lang])
 * change. main then asks the Engine to download the pack (packDownloads): a save alone queues
 * nothing when the pack equals the defaults already stored (the usual Ukrainian first run).
 *
 * One STT per pack, not per-language arrays: the pick swaps the one STT model for the one that
 * hears that language best, and sets one voice for it (catalog ids, daemon settings/catalog.ts).
 */
import { VOICE_LANGUAGES, type EngineSettings, type VoiceLanguage, type VoiceModel } from "../settings/types.js";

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

export function parseVoiceLanguage(x: unknown): VoiceLanguage | undefined {
  return VOICE_LANGUAGES.find((l) => l === x);
}

/** The system's language when it is one Engine speaks ("uk-UA" → "uk"), else undefined. */
export function languageFromLocale(locales: readonly string[]): VoiceLanguage | undefined {
  for (const loc of locales) {
    const l = parseVoiceLanguage(loc.toLowerCase().split(/[-_]/)[0]);
    if (l !== undefined) return l;
  }
  return undefined;
}

/** The pick applied to settings: the pack's STT and that language's voice; nothing else. */
export function withLanguage(s: EngineSettings, lang: VoiceLanguage): EngineSettings {
  const pack = LANGUAGE_PACKS[lang];
  return {
    ...s,
    voice: { ...s.voice, stt: pack.stt, tts: { ...s.voice.tts, languages: { ...s.voice.tts.languages, [lang]: pack.tts } } },
  };
}

/** Download size of a pack in MB from the Engine's catalog, or undefined if a model is unknown. */
export function packSizeMb(lang: VoiceLanguage, catalog: readonly VoiceModel[]): number | undefined {
  const pack = LANGUAGE_PACKS[lang];
  let mb = 0;
  for (const id of [pack.stt, pack.tts]) {
    const m = catalog.find((v) => v.id === id);
    if (m === undefined) return undefined;
    mb += m.sizeMb;
  }
  return mb;
}

/** "about 3.1 GB" / "about 540 MB". */
export function formatSize(mb: number): string {
  return mb >= 1000 ? `about ${(Math.round(mb / 100) / 10).toFixed(1)} GB` : `about ${Math.round(mb)} MB`;
}

/** Voice activity + end-of-turn helpers every voice session needs (daemon catalog VOICE_HELPERS). */
const VOICE_HELPER_IDS = ["silero-vad", "smart-turn-v3"] as const;

/** What to download for a language: its STT, its voice and the helpers. The Engine skips what it has. */
export function packDownloads(lang: VoiceLanguage): string[] {
  const { stt, tts } = LANGUAGE_PACKS[lang];
  return [stt, tts, ...VOICE_HELPER_IDS];
}
