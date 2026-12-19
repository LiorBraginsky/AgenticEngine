/**
 * Settings catalogue: the choices the settings screen offers. Static data, no I/O.
 *
 * The voice models and helpers (ADR-0020) live in @agentic/contracts (voice-catalog.ts), shared
 * with the overlay; they are re-exported here unchanged, with the defaults derived from them.
 *
 * Providers follow ADR-0019 §7: three ways to connect (API key, local model, subscription
 * sign-in). `keyProvider` is the `keychain-set` argument for the provider's key.
 */
import { VOICE_LANGUAGES, VOICE_MODELS, type VoiceLanguage, type VoiceModel } from "@agentic/contracts";

export { REPLY_LANGUAGES, VOICE_HELPERS, VOICE_LANGUAGES, VOICE_MODELS } from "@agentic/contracts";
export type { HfSource, ReplyLanguage, VoiceHelper, VoiceLanguage, VoiceModel } from "@agentic/contracts";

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
 * Since 2026-12-10 (the owner's live test) that is the macOS voice: the only open model speaking
 * every language (ZONOS3-Mini, English preset) sounded poor. It speaks every language the user
 * has not given a voice.
 */
export function defaultTts(): string {
  const m = VOICE_MODELS.find((v) => v.stage === "tts" && v.isDefault && VOICE_LANGUAGES.every((l) => v.languages.includes(l)));
  if (!m) throw new Error("catalog has no default multilingual TTS voice");
  return m.id;
}

/**
 * The voices a new install starts with. English is the only default language (owner 2026-12-19),
 * so this names a voice for English alone: the user adds every other language, with its voice.
 */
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
  /** The short name a list of choices shows; absent: the label. */
  name?: string;
  connection: ConnectionKind;
  /** `keychain-set` argument for its key, when it takes one. */
  keyProvider?: string;
  /** Where the user creates the key, as a place to go ("site → page"). */
  keyHelp?: string;
  /** A named server this provider is reached through: settings need it in `endpoints`, model refs end in `@name`. */
  endpoint?: { name: string; baseUrl: string; profile: "ollama" | "generic" };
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
    name: "Gemini",
    connection: "api-key",
    keyProvider: "google",
    keyHelp: "aistudio.google.com → Get API key",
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
    // One key, many vendors' models. The ids are the router's own; each is in the model layer's
    // table of OpenAI-compatible models that call tools (models/config.ts).
    vendor: "openai-compat",
    label: "OpenRouter (one key, many models)",
    name: "OpenRouter",
    connection: "api-key",
    keyProvider: "compat:openrouter",
    keyHelp: "openrouter.ai → Keys",
    endpoint: { name: "openrouter", baseUrl: "https://openrouter.ai/api/v1", profile: "generic" },
    suggestedModels: ["anthropic/claude-sonnet-5.5", "anthropic/claude-haiku-5.5", "openai/gpt-6.2-sol"],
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
