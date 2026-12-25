export const VOICE_LANGUAGES = [
  "uk", "en", "ru", "ar", "bg", "bn", "ca", "cs", "da", "de",
  "el", "es", "fi", "fr", "he", "hi", "hr", "hu", "id", "it",
  "ja", "kk", "kn", "ko", "lt", "ms", "nl", "no", "pl", "pt",
  "ro", "sk", "sl", "sv", "ta", "te", "th", "tr", "vi", "zh",
] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];
export const DEFAULT_VOICE_LANGUAGE: VoiceLanguage = "en";
export const REPLY_LANGUAGES = ["auto", ...VOICE_LANGUAGES] as const;
export type ReplyLanguage = (typeof REPLY_LANGUAGES)[number];
export const SPEECH_SPEEDS = ["slow", "normal", "fast"] as const;
export type SpeechSpeed = (typeof SPEECH_SPEEDS)[number];

const PARAKEET_LANGUAGES: readonly VoiceLanguage[] = [
  "uk", "en", "ru", "bg", "cs", "da", "de", "el", "es", "fi",
  "fr", "hr", "hu", "it", "lt", "nl", "pl", "pt", "ro", "sk",
  "sl", "sv",
];

export interface VoiceModel {
  id: string;
  stage: "stt" | "tts";
  label: string;
  languages: readonly VoiceLanguage[];
  tunedFor?: readonly VoiceLanguage[];
  fineTune?: boolean;
  sizeMb: number;
  license: string;
  isDefault: boolean;
  note?: string;
  source?: HfSource;
  voices?: readonly BuiltInVoice[];
  defaultVoice?: string;
}

export interface BuiltInVoice {
  id: string;
  label: string;
  lang: VoiceLanguage;
  gender: "female" | "male" | "neutral";
  license: string;
  credit?: string;
}

export interface HfSource {
  repo: string;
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
    fineTune: true,
    note: "Tuned for Ukrainian: also hears English and English words inside Ukrainian.",
    source: {
      repo: "ihnatov-yuri/parakeet-tdt-0.6b-v3-uk",
      include: ["config.json", "generation_config.json", "processor_config.json", "tokenizer*", "model.safetensors"],
    },
  },
  {
    id: "parakeet-tdt-0.6b-v3",
    stage: "stt",
    label: "Parakeet TDT 0.6B v3 (multilingual)",
    languages: PARAKEET_LANGUAGES,
    sizeMb: 2510,
    license: "CC-BY-4.0",
    isDefault: false,
    note: "NVIDIA's multilingual model (25 languages). Answers start about 0.6 s sooner than with Whisper.",
    source: {
      repo: "nvidia/parakeet-tdt-0.6b-v3",
      include: ["config.json", "generation_config.json", "processor_config.json", "tokenizer*", "model.safetensors"],
    },
  },
  {
    id: "whisper-large-v3-turbo",
    stage: "stt",
    label: "Whisper large-v3-turbo",
    languages: VOICE_LANGUAGES,
    sizeMb: 1615,
    license: "MIT",
    isDefault: true,
    note: "Default. Hears every language here.",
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
    label: "Qwen3-TTS (10 languages)",
    languages: ["de", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh", "en"],
    tunedFor: ["de", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh"],
    sizeMb: 1900,
    license: "Apache-2.0",
    isDefault: false,
    source: { repo: "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16" },
  },
  {
    id: "zonos3-mini",
    stage: "tts",
    label: "ZONOS3-Mini (one voice: English, Russian, Ukrainian)",
    languages: ["uk", "en", "ru"],
    sizeMb: 1410,
    license: "Apache-2.0",
    isDefault: false,
    note: "Experimental. One voice for three languages, but its preset voice is English: Lior's Mac test (2026-12-10) found it poor. Clones AGENTIC_ZONOS_REF_AUDIO if set.",
    source: { repo: "mlx-community/ZONOS3-Mini" },
  },
  {
    id: "macos-say",
    stage: "tts",
    label: "macOS system voice",
    languages: VOICE_LANGUAGES,
    sizeMb: 0,
    license: "system",
    isDefault: true,
    note: "No download. Speaks a language that has no voice of its own, and stands in while a voice is missing.",
  },
];

function defaultListening(): string {
  const [m, ...rest] = VOICE_MODELS.filter((v) => v.stage === "stt" && v.isDefault);
  if (m === undefined || rest.length > 0) throw new Error("the catalog needs exactly one default listening model");
  return m.id;
}

export const DEFAULT_STT = defaultListening();

export const madeFor = (m: VoiceModel, lang: VoiceLanguage): boolean =>
  (m.languages.length === 1 && m.languages[0] === lang) || (m.tunedFor ?? []).includes(lang);

export function recommendedVoice(lang: VoiceLanguage): string {
  const voices = VOICE_MODELS.filter((m) => m.stage === "tts" && m.languages.includes(lang));
  const best = voices.find((m) => madeFor(m, lang)) ?? voices.find((m) => m.isDefault);
  if (best === undefined) throw new Error(`the catalog has no voice for ${lang}`);
  return best.id;
}

export interface VoiceHelper {
  id: string;
  label: string;
  sizeMb: number;
  license: string;
  source: HfSource;
}

export const VOICE_LIBRARIES: Omit<VoiceHelper, "source"> = {
  id: "voice-libraries",
  label: "Voice libraries (run the models)",
  sizeMb: 450,
  license: "various open source",
};

export const VOICE_HELPERS: readonly VoiceHelper[] = [
  { id: "silero-vad", label: "Silero VAD (hears when you speak)", sizeMb: 2, license: "MIT", source: { repo: "mlx-community/silero-vad" } },
  { id: "smart-turn-v3", label: "Smart Turn v3 (hears when you finished)", sizeMb: 32, license: "BSD-2-Clause", source: { repo: "mlx-community/smart-turn-v3" } },
];
