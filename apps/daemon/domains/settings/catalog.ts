import { addedLanguages, DEFAULT_STT, DEFAULT_VOICE_LANGUAGE, hearsAtLast, hearsFirst, recommendedVoice, VOICE_LANGUAGES, VOICE_MODELS, voiceMode, type ProviderEntry, type VoiceChoices, type VoiceLanguage, type VoiceModel } from "@agentic/contracts";
import { CHAT_CONNECTIONS, MODEL_SERVER_URL, parseModelRef, SPEECH_ADAPTERS, type ChatConnection, type ChatRow } from "../models/index.js";
import { compatSecretName, providerForSecretName } from "../secrets/index.js";

export { isRetired, MAX_COLOR_DOTS, MAX_HUE, PANEL_KINDS, REPLY_LANGUAGES, SPEECH_SPEEDS, VOICE_HELPERS, VOICE_LANGUAGES, VOICE_LIBRARIES, VOICE_MODELS, VOICE_PRINTS, WINDOW_KINDS, defaultColor } from "@agentic/contracts";
export type { HfSource, ReplyLanguage, VoiceHelper, VoiceLanguage, VoiceModel, WindowKind } from "@agentic/contracts";

export function voiceModel(id: string): VoiceModel | undefined {
  return VOICE_MODELS.find((m) => m.id === id);
}

export function defaultTts(): string {
  const m = VOICE_MODELS.find((v) => v.stage === "tts" && v.isDefault && VOICE_LANGUAGES.every((l) => v.languages.includes(l)));
  if (!m) throw new Error("catalog has no default multilingual TTS voice");
  return m.id;
}

export function defaultTtsLanguages(): Partial<Record<VoiceLanguage, string>> {
  return { [DEFAULT_VOICE_LANGUAGE]: recommendedVoice(DEFAULT_VOICE_LANGUAGE) };
}

export interface VoicePlan {
  stt: string;
  tts: Record<VoiceLanguage, string>;
  listen: Partial<Record<VoiceLanguage, string>>;
}

export function usesCloud(voice: VoiceChoices, part: "hear" | "speak"): boolean {
  const { mode, cloud } = voice;
  const service = cloud?.[part]?.service;
  return mode === "cloud" && service !== undefined && cloud?.services.includes(service) === true && SPEECH_ADAPTERS.some((a) => a.id === service && a[part] !== undefined);
}

export function voicePlan(voice: VoiceChoices): VoicePlan {
  const speech = (pick: (l: VoiceLanguage) => string): VoicePlan["tts"] => Object.fromEntries(VOICE_LANGUAGES.map((l) => [l, pick(l)])) as VoicePlan["tts"];
  if (voiceMode(voice) === "easy") return { stt: DEFAULT_STT, tts: speech(recommendedVoice), listen: {} };
  const added = addedLanguages(voice);
  const stt = hearsFirst(voice);
  const listen = Object.fromEntries(added.map((l) => [l, hearsAtLast(voice, l)] as const).filter(([, model]) => model !== stt));
  return { stt, tts: speech((l) => (added.includes(l) ? (voice.tts.languages[l] ?? voice.tts.default) : defaultTts())), listen };
}

function entryOf({ id: vendor, access }: ChatConnection, row: ChatRow): ProviderEntry {
  if (access.kind === "sign-in") return { vendor, connection: "sign-in", ...row };
  const secret = access.kind === "key" ? access.secret : row.endpoint && compatSecretName(row.endpoint.name);
  return secret ? { vendor, connection: "api-key", keyProvider: providerForSecretName(secret), ...row } : { vendor, connection: "local", ...row };
}

export const PROVIDERS: readonly ProviderEntry[] = CHAT_CONNECTIONS.flatMap((c) => c.rows.map((row) => entryOf(c, row)));

export const providersFor = (signedIn: boolean): readonly ProviderEntry[] =>
  signedIn ? PROVIDERS.map((p) => (p.connection === "sign-in" ? { ...p, comingSoon: false } : p)) : PROVIDERS;

export interface LocalServer {
  name: string;
  label: string;
  baseUrl: string;
  profile: "ollama" | "generic";
  tools?: boolean;
}

export const LOCAL_SERVERS: readonly LocalServer[] = [
  { name: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" },
  { name: "lmstudio", label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" },
];

export const ENGINE_SERVER: LocalServer = { name: "engine", label: "Engine", baseUrl: MODEL_SERVER_URL, profile: "generic", tools: true };

export function localServerLabel(name: string): string | undefined {
  return name === ENGINE_SERVER.name ? undefined : (LOCAL_SERVERS.find((s) => s.name === name)?.label ?? name);
}

function aiNames({ provider, model, endpoint }: { provider: string; model: string; endpoint?: string }): { name: string; service: string | null } {
  const entry = PROVIDERS.find((p) => (endpoint === undefined ? p.vendor === provider && p.endpoint === undefined : p.endpoint?.name === endpoint));
  const service = endpoint !== undefined && entry === undefined ? localServerLabel(endpoint) : entry?.connection === "local" ? undefined : (entry?.name ?? entry?.label.replace(/ \(.*\)$/, "").replace(/^Sign in with /, ""));
  const name = entry?.modelNames?.[model] ?? model;
  return { name, service: service ?? null };
}

export function aiName(ref: Parameters<typeof aiNames>[0]): string {
  const { name, service } = aiNames(ref);
  return service === null ? name : `${name} from ${service}`;
}

export function namesOf(modelRef: string, own: readonly { ref: string; name: string }[] = []): { name: string; service: string | null } {
  const parsed = parseModelRef(modelRef);
  const named = parsed.ok ? aiNames(parsed.value) : { name: modelRef, service: null };
  return { ...named, name: own.find((m) => m.ref === modelRef)?.name ?? named.name };
}

export interface EngineModel {
  id: string;
  name: string;
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  licence: string;
  licenceUrl: string;
  recommended: boolean;
  note: string;
}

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
export const CHARACTERS = ["ember", "bit", "spirit", "mage", "chibi"] as const;
export const THEMES = ["system", "light", "dark"] as const;
export const PILL_POSITIONS = ["top-right", "top-center", "top-left", "bottom-right", "bottom-center", "bottom-left", "custom"] as const;
export const PILL_STYLES = ["captions", "compact"] as const;
