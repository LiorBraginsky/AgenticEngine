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
  /** Approximate download size in MB (Hugging Face file sizes, 2026-12-09); 0 when nothing to download. */
  sizeMb: number;
  license: string;
  /** The default for its stage (per language for TTS). */
  isDefault: boolean;
  note?: string;
  /**
   * Where the weights come from (Hugging Face repo and file patterns); absent when nothing
   * is downloaded (a system voice). Must match CATALOG in packages/voice-worker/voice_worker.py,
   * which loads these exact files from the same Hugging Face cache.
   */
  source?: HfSource;
}

export interface HfSource {
  repo: string;
  /** Glob patterns of the files to fetch; absent fetches the whole repo. */
  include?: readonly string[];
}

export const VOICE_MODELS: readonly VoiceModel[] = [
  {
    id: "parakeet-tdt-0.6b-v3-uk",
    stage: "stt",
    label: "Parakeet TDT 0.6B v3 (Ukrainian fine-tune)",
    languages: ["uk", "en", "ru"],
    sizeMb: 2510,
    license: "CC-BY-4.0",
    isDefault: true,
    note: "Default. Ukrainian, English and English words inside Ukrainian.",
    // The fine-tune repo also carries CoreML exports; fetch only what the worker loads.
    source: {
      repo: "ihnatov-yuri/parakeet-tdt-0.6b-v3-uk",
      include: ["config.json", "generation_config.json", "processor_config.json", "tokenizer*", "model.safetensors"],
    },
  },
  {
    id: "parakeet-tdt-0.6b-v3",
    stage: "stt",
    label: "Parakeet TDT 0.6B v3 (multilingual)",
    languages: ["uk", "en", "ru"],
    sizeMb: 2510,
    license: "CC-BY-4.0",
    isDefault: false,
    note: "NVIDIA's multilingual base model (25 languages). Same speed as the default.",
    // The repo also holds .nemo and .gguf copies (~3 GB); only the transformers files are needed.
    source: {
      repo: "nvidia/parakeet-tdt-0.6b-v3",
      include: ["config.json", "generation_config.json", "processor_config.json", "tokenizer*", "model.safetensors"],
    },
  },
  {
    id: "whisper-large-v3-turbo",
    stage: "stt",
    label: "Whisper large-v3-turbo",
    languages: ["uk", "en", "ru"],
    sizeMb: 1615,
    license: "MIT",
    isDefault: false,
    note: "Better Russian, about 0.6 s slower.",
    source: { repo: "mlx-community/whisper-large-v3-turbo" },
  },
  {
    id: "holos-uk",
    stage: "tts",
    label: "HolosTTS (Ukrainian)",
    languages: ["uk"],
    sizeMb: 540,
    license: "to be confirmed",
    note: "The shipped Ukrainian voice must be one we have the rights to (ADR-0020).",
    isDefault: true,
    source: { repo: "patriotyk/HolosTTS", include: ["mlx/config.json", "mlx/model.safetensors", "mlx/voices.npz"] },
  },
  {
    id: "kokoro-en",
    stage: "tts",
    label: "Kokoro (English)",
    languages: ["en"],
    sizeMb: 345,
    license: "Apache-2.0",
    isDefault: true,
    source: { repo: "mlx-community/Kokoro-82M-bf16" },
  },
  {
    id: "qwen3-tts-ru",
    stage: "tts",
    label: "Qwen3-TTS (Russian)",
    languages: ["ru"],
    sizeMb: 1900,
    license: "Apache-2.0",
    isDefault: true,
    source: { repo: "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16" },
  },
  {
    id: "zonos3-mini",
    stage: "tts",
    label: "ZONOS3-Mini (one voice, all languages)",
    languages: ["uk", "en", "ru"],
    sizeMb: 1410,
    license: "Apache-2.0",
    isDefault: false,
    note: "Experimental. One voice for every language, but its preset voice is English: Lior's Mac test (2026-12-10) found it poor. Clones AGENTIC_ZONOS_REF_AUDIO if set.",
    source: { repo: "mlx-community/ZONOS3-Mini" },
  },
  {
    id: "macos-say",
    stage: "tts",
    label: "macOS system voice",
    languages: ["uk", "en", "ru"],
    sizeMb: 0,
    license: "system",
    isDefault: true,
    note: "No download. Speaks a language that has no voice of its own, and stands in while a voice is missing.",
  },
];

/**
 * Helpers every voice conversation needs (voice activity and end-of-turn detection).
 * Not user choices, so not in settings; listed so the model screen can fetch them too.
 */
export interface VoiceHelper {
  id: string;
  label: string;
  sizeMb: number;
  license: string;
  source: HfSource;
}

export const VOICE_HELPERS: readonly VoiceHelper[] = [
  { id: "silero-vad", label: "Silero VAD (hears when you speak)", sizeMb: 2, license: "MIT", source: { repo: "mlx-community/silero-vad" } },
  { id: "smart-turn-v3", label: "Smart Turn v3 (hears when you finished)", sizeMb: 32, license: "BSD-2-Clause", source: { repo: "mlx-community/smart-turn-v3" } },
];

export function voiceModel(id: string): VoiceModel | undefined {
  return VOICE_MODELS.find((m) => m.id === id);
}

export function defaultStt(): string {
  const m = VOICE_MODELS.find((v) => v.stage === "stt" && v.isDefault);
  if (!m) throw new Error("catalog has no default STT model");
  return m.id;
}

/**
 * The voice for a language with no voice of its own: a default that speaks every language.
 * Since 2026-12-10 (Lior's live test) that is the macOS voice: the only open model speaking all
 * three (ZONOS3-Mini, English preset) sounded poor, so each language has its own default voice
 * (defaultTtsLanguages) and this one only fills gaps.
 */
export function defaultTts(): string {
  const m = VOICE_MODELS.find((v) => v.stage === "tts" && v.isDefault && VOICE_LANGUAGES.every((l) => v.languages.includes(l)));
  if (!m) throw new Error("catalog has no default multilingual TTS voice");
  return m.id;
}

/** The best voice made for each language (the single-language defaults). */
export function defaultTtsLanguages(): Partial<Record<VoiceLanguage, string>> {
  const out: Partial<Record<VoiceLanguage, string>> = {};
  for (const l of VOICE_LANGUAGES) {
    const m = VOICE_MODELS.find((v) => v.stage === "tts" && v.isDefault && v.languages.length === 1 && v.languages[0] === l);
    if (m) out[l] = m.id;
  }
  return out;
}

/** settings.json `voice.tts`: one voice for every language, plus optional per-language overrides. */
export interface TtsChoice {
  default: string;
  languages: Partial<Record<VoiceLanguage, string>>;
}

/** The voice each language is spoken with: its override, else the default. */
export function resolveTts(t: TtsChoice): Record<VoiceLanguage, string> {
  return Object.fromEntries(VOICE_LANGUAGES.map((l) => [l, t.languages[l] ?? t.default])) as Record<VoiceLanguage, string>;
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
    suggestedModels: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-4-6"],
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
    // gemma4:e4b: 15/15 on the small-model eval on a 32 GB Mac (2026-12-10), smaller and faster than qwen3:8b.
    suggestedModels: ["gemma4:e4b", "qwen3:8b", "llama3.2:3b"],
  },
  {
    vendor: "chatgpt",
    label: "Sign in with ChatGPT (your plan)",
    connection: "sign-in",
    suggestedModels: ["gpt-6.2-sol"],
  },
];

export const PRESENCE_MODES = ["character", "orb", "voice-only"] as const;
export const CHARACTERS = ["ember", "bit"] as const;
/** Window theme (redesign v1 Appearance): follow macOS, or pin light or dark. */
export const THEMES = ["system", "light", "dark"] as const;
/**
 * Where the voice pill sits: six points of the screen's work area, or "custom" (where the user
 * dragged it, stored as fractions of the work area so it survives another display size).
 */
export const PILL_POSITIONS = ["top-right", "top-center", "top-left", "bottom-right", "bottom-center", "bottom-left", "custom"] as const;
/** Voice pill look: "captions" (variant B, orb row + two lines of text) or "compact" (orb row only). */
export const PILL_STYLES = ["captions", "compact"] as const;
