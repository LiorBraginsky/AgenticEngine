/**
 * The voice catalogue: the voice models and helpers the Engine offers. Static data, no I/O,
 * shared by the daemon (settings, downloads; re-exported from its settings/catalog.ts) and the
 * overlay.
 *
 * Voice models follow ADR-0020 (2026-12-09 spike result, amended 2026-12-19): one default per
 * stage, the others are optional downloads, like a model picker. Ids are stable keys stored in
 * settings.json; the voice runtime maps them to files. A new model is one row here.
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
  /**
   * Languages it was tuned for, beyond handling them: a user who has one of these languages sees
   * it first among the models to choose from. Absent for a model tuned for none.
   */
  tunedFor?: readonly VoiceLanguage[];
  /** Approximate download size in MB (Hugging Face file sizes, 2026-12-09); 0 when nothing to download. */
  sizeMb: number;
  license: string;
  /**
   * What a new install uses. English is the only default language (owner 2026-12-19): one STT
   * that hears every language, a voice for English, and the voice that fills in for the rest.
   * Any other language gets its own voice only when the user adds it.
   */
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
    isDefault: false,
    tunedFor: ["uk"],
    note: "Tuned for Ukrainian: also hears English and English words inside Ukrainian.",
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
    isDefault: true,
    note: "Default. NVIDIA's multilingual model (25 languages).",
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
    tunedFor: ["ru"],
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
    isDefault: false,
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
    isDefault: false,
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
