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
import { MODEL_SERVER_URL } from "../models/index.js";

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
  /** The provider's mark for a tile: SVG path data on a 24 × 24 box, drawn in the text colour. */
  logo?: string;
  /** A named server this provider is reached through: settings need it in `endpoints`, model refs end in `@name`. */
  endpoint?: { name: string; baseUrl: string; profile: "ollama" | "generic" };
  /** Suggested model ids; the user may type any other. */
  suggestedModels: readonly string[];
  /** Not wired in the daemon yet: shown, not selectable. */
  comingSoon?: boolean;
}

/**
 * Provider marks: single-path glyphs on a 24 × 24 box from the Simple Icons set (CC0). The marks
 * themselves stay their owners' trademarks; they are shown only to name the provider.
 */
const MARK = {
  spark: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
  blossom: "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z",
  star: "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81",
  router: "M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z",
} as const;

export const PROVIDERS: readonly ProviderEntry[] = [
  {
    vendor: "anthropic",
    label: "Anthropic (Claude)",
    connection: "api-key",
    keyProvider: "anthropic",
    logo: MARK.spark,
    suggestedModels: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-4-6"],
  },
  {
    vendor: "openai",
    label: "OpenAI (API key)",
    connection: "api-key",
    keyProvider: "openai",
    logo: MARK.blossom,
    suggestedModels: ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"],
  },
  {
    vendor: "google",
    label: "Google (Gemini)",
    name: "Gemini",
    connection: "api-key",
    keyProvider: "google",
    keyHelp: "aistudio.google.com → Get API key",
    logo: MARK.star,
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
    logo: MARK.router,
    endpoint: { name: "openrouter", baseUrl: "https://openrouter.ai/api/v1", profile: "generic" },
    suggestedModels: ["anthropic/claude-sonnet-5.5", "anthropic/claude-haiku-5.5", "openai/gpt-6.2-sol"],
  },
  {
    vendor: "chatgpt",
    label: "Sign in with ChatGPT (your plan)",
    connection: "sign-in",
    logo: MARK.blossom,
    suggestedModels: ["gpt-6.2-sol"],
  },
];

/**
 * Model servers other apps run on this Mac, on their usual loopback address. Engine offers the
 * models they already have by asking their own server (GET /settings/local-models), never by
 * reading their model folders, so nothing is downloaded twice. Settings may name the same
 * server with another address; the settings win.
 */
export interface LocalServer {
  name: string;
  label: string;
  baseUrl: string;
  profile: "ollama" | "generic";
  /** Its models call tools (Engine's own server runs only models we vetted for that). */
  tools?: boolean;
}

export const LOCAL_SERVERS: readonly LocalServer[] = [
  { name: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" },
  { name: "lmstudio", label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" },
];

/** Engine's own server (models/model-server.ts): listed only when the build bundles it. */
export const ENGINE_SERVER: LocalServer = { name: "engine", label: "Engine", baseUrl: MODEL_SERVER_URL, profile: "generic", tools: true };

/** A model Engine downloads into its own server's folder: pinned file, size and SHA-256. */
export interface EngineModel {
  id: string;
  name: string;
  /** The file in the folder; the server names the model by it without `.gguf`. */
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  licence: string;
  licenceUrl: string;
  /** One of the few we tested with Engine (owner: only these get a positive mark). */
  recommended: boolean;
  note: string;
}

/**
 * The models Engine offers to download. Both passed the small-model eval through Ollama
 * (2026-12-10, 15/15 each); Gemma 4 E4B was faster on tool calls, so it comes first.
 */
export const ENGINE_MODELS: readonly EngineModel[] = [
  {
    id: "gemma-4-e4b",
    name: "Gemma 4 E4B",
    file: "gemma-4-E4B-it-Q4_0.gguf",
    url: "https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q4_0.gguf",
    bytes: 4590807392,
    sha256: "a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2",
    licence: "Apache-2.0",
    licenceUrl: "https://www.apache.org/licenses/LICENSE-2.0",
    recommended: true,
    note: "Quick and good with tools. Wants 8 GB of memory.",
  },
  {
    id: "qwen3-8b",
    name: "Qwen3 8B",
    file: "Qwen3-8B-Q4_K_M.gguf",
    url: "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
    bytes: 5027783488,
    sha256: "d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785",
    licence: "Apache-2.0",
    licenceUrl: "https://www.apache.org/licenses/LICENSE-2.0",
    recommended: true,
    note: "Thinks longer, a little slower. Wants 16 GB of memory.",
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
