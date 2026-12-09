/**
 * Settings catalogue: the choices the settings screen offers. Static data, no I/O.
 *
 * Voice models follow ADR-0020 (2026-12-09 spike result): one default per stage, the
 * others are optional downloads, like a model picker. Ids are stable keys stored in
 * settings.json; the voice runtime maps them to files. A new model is one row here.
 *
 * Providers follow ADR-0019 §7: three ways to connect (API key, local model, subscription
 * sign-in). `keyProvider` is the `keychain-set` argument for the provider's key.
 */

export const REPLY_LANGUAGES = ["auto", "uk", "en", "ru"] as const;
export type ReplyLanguage = (typeof REPLY_LANGUAGES)[number];
/** A language a TTS voice speaks: every reply language except "auto". */
export type VoiceLanguage = Exclude<ReplyLanguage, "auto">;
export const VOICE_LANGUAGES: readonly VoiceLanguage[] = ["uk", "en", "ru"];

export interface VoiceModel {
  id: string;
  stage: "stt" | "tts";
  label: string;
  /** Languages it handles. STT input is never locked to one of them (ADR-0020 decision 4). */
  languages: readonly VoiceLanguage[];
  /** Approximate download size in MB; 0 when unknown or nothing to download. */
  sizeMb: number;
  license: string;
  /** The default for its stage (per language for TTS). */
  isDefault: boolean;
  note?: string;
}

export const VOICE_MODELS: readonly VoiceModel[] = [
  {
    id: "parakeet-tdt-0.6b-v3-uk",
    stage: "stt",
    label: "Parakeet TDT 0.6B v3 (Ukrainian fine-tune)",
    languages: ["uk", "en", "ru"],
    sizeMb: 640,
    license: "CC-BY-4.0",
    isDefault: true,
    note: "Default. Ukrainian, English and English words inside Ukrainian.",
  },
  {
    id: "parakeet-tdt-0.6b-v3",
    stage: "stt",
    label: "Parakeet TDT 0.6B v3 (multilingual)",
    languages: ["uk", "en", "ru"],
    sizeMb: 2500,
    license: "CC-BY-4.0",
    isDefault: false,
    note: "NVIDIA's base model: stronger Russian, slightly weaker Ukrainian. Same speed as the default.",
  },
  {
    id: "whisper-large-v3-turbo",
    stage: "stt",
    label: "Whisper large-v3-turbo",
    languages: ["uk", "en", "ru"],
    sizeMb: 1600,
    license: "MIT",
    isDefault: false,
    note: "Better Russian, about 0.6 s slower.",
  },
  {
    id: "holos-uk",
    stage: "tts",
    label: "HolosTTS (Ukrainian)",
    languages: ["uk"],
    sizeMb: 0,
    license: "to be confirmed",
    note: "The shipped Ukrainian voice must be one we have the rights to (ADR-0020).",
    isDefault: true,
  },
  {
    id: "kokoro-en",
    stage: "tts",
    label: "Kokoro (English)",
    languages: ["en"],
    sizeMb: 330,
    license: "Apache-2.0",
    isDefault: true,
  },
  {
    id: "qwen3-tts-ru",
    stage: "tts",
    label: "Qwen3-TTS (Russian)",
    languages: ["ru"],
    sizeMb: 1200,
    license: "Apache-2.0",
    isDefault: true,
  },
  {
    id: "zonos3-mini",
    stage: "tts",
    label: "ZONOS3-Mini (one voice, all languages)",
    languages: ["uk", "en", "ru"],
    sizeMb: 1000,
    license: "Apache-2.0",
    isDefault: false,
    note: "Experimental. One voice for every language; clones AGENTIC_ZONOS_REF_AUDIO if set.",
  },
  {
    id: "macos-say",
    stage: "tts",
    label: "macOS system voice",
    languages: ["uk", "en", "ru"],
    sizeMb: 0,
    license: "system",
    isDefault: false,
    note: "No download; fallback when a model is missing.",
  },
];

export function voiceModel(id: string): VoiceModel | undefined {
  return VOICE_MODELS.find((m) => m.id === id);
}

export function defaultStt(): string {
  const m = VOICE_MODELS.find((v) => v.stage === "stt" && v.isDefault);
  if (!m) throw new Error("catalog has no default STT model");
  return m.id;
}

export function defaultTts(lang: VoiceLanguage): string {
  const m = VOICE_MODELS.find((v) => v.stage === "tts" && v.isDefault && v.languages.includes(lang));
  if (!m) throw new Error(`catalog has no default TTS voice for ${lang}`);
  return m.id;
}

export type ConnectionKind = "api-key" | "local" | "sign-in";

export interface ProviderEntry {
  /** The vendor part of a model ref. */
  vendor: string;
  label: string;
  connection: ConnectionKind;
  /** `keychain-set` argument for its key, when it takes one. */
  keyProvider?: string;
  /** Suggested model ids; the user may type any other. */
  suggestedModels: readonly string[];
  /** Not wired in the daemon yet: shown, not selectable. */
  comingSoon?: boolean;
}

export const PROVIDERS: readonly ProviderEntry[] = [
  {
    vendor: "anthropic",
    label: "Anthropic (Claude)",
    connection: "api-key",
    keyProvider: "anthropic",
    suggestedModels: ["claude-sonnet-4-6", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"],
  },
  {
    vendor: "openai",
    label: "OpenAI (API key)",
    connection: "api-key",
    keyProvider: "openai",
    suggestedModels: ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"],
  },
  {
    vendor: "google",
    label: "Google (Gemini)",
    connection: "api-key",
    keyProvider: "google",
    suggestedModels: ["gemini-3.8-flash"],
  },
  {
    vendor: "openai-compat",
    label: "Local model or OpenAI-compatible server (Ollama, LM Studio, DeepSeek…)",
    connection: "local",
    suggestedModels: ["qwen3:8b", "llama3.2:3b"],
  },
  {
    vendor: "chatgpt",
    label: "Sign in with ChatGPT (your plan)",
    connection: "sign-in",
    suggestedModels: [],
    comingSoon: true,
  },
];

export const PRESENCE_MODES = ["character", "orb", "voice-only"] as const;
export const CHARACTERS = ["ember", "bit"] as const;
