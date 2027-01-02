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
  isRetired?: true;
  sizeMb: number;
  license: string;
  credit?: string;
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
  revision?: string;
  include?: readonly string[];
  required?: readonly string[];
}

const POKKA_VOICES: readonly BuiltInVoice[] = [
  { id: "en-us-f", label: "English (US), female", lang: "en", gender: "female", license: "CC0-1.0" },
  { id: "en-us-f2", label: "English (US), female 2", lang: "en", gender: "female", license: "CC-BY-4.0", credit: "CSTR VCTK Corpus, University of Edinburgh" },
  { id: "en-us-m", label: "English (US), male", lang: "en", gender: "male", license: "CC-BY-4.0", credit: "LibriSpeech ASR Corpus, enhanced by Kyutai" },
  { id: "en-us-m2", label: "English (US), male 2", lang: "en", gender: "male", license: "CC-BY-4.0", credit: "CSTR VCTK Corpus, University of Edinburgh" },
  { id: "en-gb-m", label: "English (UK), male", lang: "en", gender: "male", license: "CC-BY-4.0", credit: "CSTR VCTK Corpus, University of Edinburgh" },
  { id: "en-gb-f", label: "English (UK), female", lang: "en", gender: "female", license: "CC-BY-4.0", credit: "CSTR VCTK Corpus, University of Edinburgh" },
  { id: "en-gb-m2", label: "English (UK), male 2", lang: "en", gender: "male", license: "CC0-1.0" },
  { id: "en-gb-m3", label: "English (UK), male 3", lang: "en", gender: "male", license: "CC-BY-4.0", credit: "Hi-Fi Multi-Speaker English TTS, NVIDIA" },
  { id: "en-au-m", label: "English (Australia), male", lang: "en", gender: "male", license: "CC-BY-4.0", credit: "CSTR VCTK Corpus, University of Edinburgh" },
  { id: "en-intl-f", label: "English (international), female", lang: "en", gender: "female", license: "CC0-1.0" },
  { id: "en-intl-m", label: "English (international), male", lang: "en", gender: "male", license: "CC0-1.0" },
  { id: "fr", label: "French, female", lang: "fr", gender: "female", license: "CC-BY-4.0", credit: "SIWIS French Speech Synthesis Database, Idiap" },
  { id: "de", label: "German, male", lang: "de", gender: "male", license: "CC-BY-4.0", credit: "Thorsten-Voice, Thorsten Müller" },
  { id: "es", label: "Spanish, female", lang: "es", gender: "female", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "es-m", label: "Spanish, male", lang: "es", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "it", label: "Italian, female", lang: "it", gender: "female", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "pt", label: "Portuguese, male", lang: "pt", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "ru", label: "Russian, male", lang: "ru", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "ru-f", label: "Russian, female", lang: "ru", gender: "female", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "ar", label: "Arabic, female", lang: "ar", gender: "female", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "zh", label: "Chinese, female", lang: "zh", gender: "female", license: "Apache-2.0", credit: "AISHELL-3, Beijing Shell Shell Technology" },
  { id: "ko", label: "Korean, male", lang: "ko", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "ko-f", label: "Korean, female", lang: "ko", gender: "female", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "hi", label: "Hindi, female", lang: "hi", gender: "female", license: "CC-BY-4.0", credit: "SYSPIN Hindi, SPIRE Lab, IISc Bangalore" },
  { id: "hi-m", label: "Hindi, male", lang: "hi", gender: "male", license: "CC-BY-4.0", credit: "SYSPIN Hindi, SPIRE Lab, IISc Bangalore" },
  { id: "cs", label: "Czech, female", lang: "cs", gender: "female", license: "CC-BY-4.0", credit: "Czech Speech Combined, chosenek" },
  { id: "uk", label: "Ukrainian, female", lang: "uk", gender: "female", license: "Apache-2.0", credit: "OpenTTS Ukrainian, Yehor Smoliakov" },
  { id: "tr", label: "Turkish, male", lang: "tr", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "id", label: "Indonesian, male", lang: "id", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "pl", label: "Polish, male", lang: "pl", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "nl", label: "Dutch, male", lang: "nl", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "vi", label: "Vietnamese, male", lang: "vi", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "sv", label: "Swedish, male", lang: "sv", gender: "male", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "th", label: "Thai, female", lang: "th", gender: "female", license: "CC-BY-4.0", credit: "FLEURS-R corpus, Koizumi et al." },
  { id: "bn", label: "Bengali, female", lang: "bn", gender: "female", license: "CC-BY-4.0", credit: "Rasa, AI4Bharat" },
];

const KOKORO_VOICES: readonly BuiltInVoice[] = [
  { id: "af_heart", label: "Heart, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_alloy", label: "Alloy, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_aoede", label: "Aoede, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_bella", label: "Bella, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_kore", label: "Kore, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_nicole", label: "Nicole, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_nova", label: "Nova, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_sarah", label: "Sarah, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "af_sky", label: "Sky, English (US), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "am_fenrir", label: "Fenrir, English (US), male", lang: "en", gender: "male", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "am_michael", label: "Michael, English (US), male", lang: "en", gender: "male", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "am_puck", label: "Puck, English (US), male", lang: "en", gender: "male", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "bf_emma", label: "Emma, English (UK), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "bf_isabella", label: "Isabella, English (UK), female", lang: "en", gender: "female", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "bm_fable", label: "Fable, English (UK), male", lang: "en", gender: "male", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
  { id: "bm_george", label: "George, English (UK), male", lang: "en", gender: "male", license: "Apache-2.0", credit: "Kokoro-82M, hexgrad" },
];

const QWEN3_VOICES: readonly BuiltInVoice[] = [
  { id: "serena", label: "Serena, Chinese, female", lang: "zh", gender: "female", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "vivian", label: "Vivian, Chinese, female", lang: "zh", gender: "female", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "uncle_fu", label: "Uncle Fu, Chinese, male", lang: "zh", gender: "male", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "dylan", label: "Dylan, Chinese (Beijing), male", lang: "zh", gender: "male", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "eric", label: "Eric, Chinese (Sichuan), male", lang: "zh", gender: "male", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "ryan", label: "Ryan, English, male", lang: "en", gender: "male", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "aiden", label: "Aiden, English, male", lang: "en", gender: "male", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "ono_anna", label: "Ono Anna, Japanese, female", lang: "ja", gender: "female", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
  { id: "sohee", label: "Sohee, Korean, female", lang: "ko", gender: "female", license: "Apache-2.0", credit: "Qwen3-TTS, Alibaba Cloud" },
];

export const VOICE_MODELS: readonly VoiceModel[] = [
  {
    id: "parakeet-tdt-0.6b-v3-uk",
    stage: "stt",
    label: "Parakeet TDT 0.6B v3 (Ukrainian fine-tune)",
    languages: ["uk", "en", "ru"],
    sizeMb: 2510,
    license: "CC-BY-4.0",
    credit: "Ukrainian fine-tune by Yuri Ihnatov of Parakeet TDT 0.6B v3 by NVIDIA",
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
    id: "engine-parakeet",
    stage: "stt",
    label: "Engine Parakeet (9 languages)",
    languages: ["uk", "en", "ru", "de", "es", "fr", "it", "pl", "pt"],
    sizeMb: 1255,
    license: "CC-BY-4.0",
    credit: "Parakeet TDT 0.6B v3 by NVIDIA, Parakeet Ultra by Moondream and the Ukrainian fine-tune by Yuri Ihnatov, merged and trained further for Engine on YODAS-Granary by ESPnet (CC-BY-3.0)",
    isDefault: false,
    note: "Trained for Engine. Keeps English sentences inside another language.",
    source: {
      repo: "libradev/engine-parakeet",
      revision: "0c228916894a41b4d7436f8c15f9da16f8da30a8",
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
    credit: "NVIDIA",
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
    source: { repo: "mlx-community/whisper-large-v3-turbo", required: ["config.json", "weights.*"] },
  },
  {
    id: "holos-uk",
    stage: "tts",
    label: "HolosTTS (Ukrainian)",
    languages: ["uk"],
    sizeMb: 540,
    license: "MIT, but its author took the voices without their owners' consent",
    note: "No longer offered for download. One that is already here keeps working.",
    isDefault: false,
    isRetired: true,
    source: { repo: "patriotyk/HolosTTS", include: ["mlx/config.json", "mlx/model.safetensors", "mlx/voices.npz"] },
  },
  {
    id: "kokoro-en",
    stage: "tts",
    label: "Kokoro (English)",
    languages: ["en"],
    sizeMb: 345,
    license: "Apache-2.0",
    isDefault: false,
    source: {
      repo: "mlx-community/Kokoro-82M-bf16",
      required: ["config.json", "kokoro-v1_0.safetensors", ...KOKORO_VOICES.map((v) => `voices/${v.id}.safetensors`)],
    },
    voices: KOKORO_VOICES,
    defaultVoice: "af_heart",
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
    source: {
      repo: "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16",
      required: [
        "config.json", "model.safetensors", "tokenizer_config.json", "vocab.json", "merges.txt",
        "speech_tokenizer/config.json", "speech_tokenizer/model.safetensors",
      ],
    },
    voices: QWEN3_VOICES,
    defaultVoice: "serena",
  },
  {
    id: "zonos3-mini",
    stage: "tts",
    label: "ZONOS3-Mini (one voice: English, Russian, Ukrainian)",
    languages: ["uk", "en", "ru"],
    sizeMb: 1410,
    license: "Apache-2.0",
    isDefault: false,
    note: "Experimental. One voice for three languages, but its preset voice is English: a listening test on a Mac (2026-12-10) found it poor. Clones AGENTIC_ZONOS_REF_AUDIO if set.",
    source: {
      repo: "mlx-community/ZONOS3-Mini",
      required: ["config.json", "model.safetensors", "tokenizer.json", "voices.json", "codec/config.json", "codec/model.safetensors", "voices/Jett_en-energetic_M_1.embedding.npz"],
    },
  },
  {
    id: "pokka",
    stage: "tts",
    label: "Pokka (one voice, 21 languages)",
    languages: [
      "uk", "en", "ru", "ar", "bn", "cs", "de", "es", "fr", "hi", "id",
      "it", "ko", "nl", "pl", "pt", "sv", "th", "tr", "vi", "zh",
    ],
    sizeMb: 497,
    license: "Apache-2.0",
    isDefault: true,
    note: "Default. The same voice in every language, also when languages mix in one sentence.",
    source: {
      repo: "bgub/pokka",
      include: [
        "pokka-q8/config.json", "pokka-q8/frontend-pin.json", "pokka-q8/model.safetensors", "pokka-q8/tokenizer-v5.json",
        "pokka-q8/assets/*", "pokka-q8/voices/voices.json", "pokka-q8/voices/ATTRIBUTION.md", "pokka-q8/voices/presets/*",
      ],
    },
    voices: POKKA_VOICES,
    defaultVoice: "uk",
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

export const isRetired = (id: string): boolean => VOICE_MODELS.some((m) => m.id === id && m.isRetired === true);

export function recommendedVoice(lang: VoiceLanguage): string {
  const best = VOICE_MODELS.find((m) => m.stage === "tts" && m.isDefault && m.languages.includes(lang));
  if (best === undefined) throw new Error(`the catalog has no voice for ${lang}`);
  return best.id;
}

const ONCE_RECOMMENDED: Readonly<Partial<Record<VoiceLanguage, string>>> = {
  uk: "holos-uk", en: "kokoro-en",
  de: "qwen3-tts-ru", es: "qwen3-tts-ru", fr: "qwen3-tts-ru", it: "qwen3-tts-ru", ja: "qwen3-tts-ru",
  ko: "qwen3-tts-ru", pt: "qwen3-tts-ru", ru: "qwen3-tts-ru", zh: "qwen3-tts-ru",
};

export const onceRecommendedVoice = (lang: VoiceLanguage): string => ONCE_RECOMMENDED[lang] ?? "macos-say";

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
  { id: "silero-vad", label: "Silero VAD (hears when you speak)", sizeMb: 2, license: "MIT", source: { repo: "mlx-community/silero-vad", required: ["config.json", "model.safetensors"] } },
  { id: "smart-turn-v3", label: "Smart Turn v3 (hears when you finished)", sizeMb: 32, license: "BSD-2-Clause", source: { repo: "mlx-community/smart-turn-v3", required: ["config.json", "model.safetensors"] } },
];

export const VOICE_PRINTS: Pick<VoiceHelper, "id" | "source"> = {
  id: "campplus-voxceleb",
  source: {
    repo: "Wespeaker/wespeaker-voxceleb-campplus",
    revision: "acf623ad8ca746e50baa432255cf8fc57c669c45",
    include: ["voxceleb_CAM++.onnx"],
  },
};
