import { z } from "zod";
import type { ReplyLanguage, SpeechSpeed, VoiceHelper, VoiceLanguage, VoiceModel } from "../voice-catalog.js";
import type { MonthLimits } from "../limits.js";
import type { ThinkingLevel } from "../thinking.js";
import type { VoiceModeSettings } from "../voice-modes.js";
import type { AppearancePref, PillPosition, Theme } from "./appearance.js";

export type Permission = "never" | "once" | "armed";
export type PresenceMode = "character" | "orb" | "voice-only";
export type Character = "ember" | "bit" | "spirit" | "mage" | "chibi";
export type AgentChoice = "default" | "llm" | "mock";
export type Role = "brain" | "fast" | "memory";
export type EndpointProfile = "ollama" | "generic";
export type HotkeyId = "palette" | "voice";

export const USAGE_MODES = ["keyboard", "voice", "both"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];

export type BackgroundWork = "on" | "off" | null;

export interface MemorySwitches {
  facts: BackgroundWork;
  summaries: BackgroundWork;
}

export interface EndpointSettings {
  baseUrl: string;
  profile: EndpointProfile;
  tools?: boolean;
}

export interface TtsChoice {
  default: string;
  languages: Partial<Record<VoiceLanguage, string>>;
}

export const MAX_MY_MODELS = 50;

export interface MyModel {
  ref: string;
  name: string;
  tools?: boolean;
  tasks?: boolean;
  paused?: boolean;
}

export type NoTasks = "paused" | "off";

export function whyNoTasks(model: Pick<MyModel, "tasks" | "paused"> | undefined): NoTasks | undefined {
  if (model?.paused === true) return "paused";
  return model?.tasks === false ? "off" : undefined;
}

export interface EngineSettings {
  version: 1;
  agent: AgentChoice;
  models: Record<Role, string | null>;
  myModels?: MyModel[];
  endpoints: Record<string, EndpointSettings>;
  voice: { enabled: boolean; stt: string; tts: TtsChoice; replyLanguage: ReplyLanguage; speed?: SpeechSpeed } & VoiceModeSettings;
  presence: { mode: PresenceMode; character: Character };
  appearance?: AppearancePref;
  hotkeys?: Record<HotkeyId, string>;
  usage?: UsageMode;
  claudeCode?: { folder: string | null };
  memory?: MemorySwitches & { since: number | null };
  limits?: MonthLimits;
  tasks?: { mode: "manual" | "auto"; thinking?: ThinkingLevel };
  seeScreen?: boolean;
  proactivity: {
    prepare: Permission;
    speakFirst: Permission;
    quietHours: { start: string; end: string };
    privatePlace: boolean;
    mutedUntil: string | null;
    silenced: { key: string; label: string; why: "never" | "ignored" }[];
  };
}

export type ModelState =
  | { state: "builtin" }
  | { state: "installed"; bytes: number }
  | { state: "missing"; bytes: number; isCutShort?: true }
  | { state: "queued"; bytes: number }
  | { state: "downloading"; bytes: number }
  | { state: "failed"; bytes: number; detail: string };

export type VoiceHelperView = Omit<VoiceHelper, "source">;

const VoiceFallbackView = z.object({
  lang: z.string(),
  model: z.string(),
  label: z.string().optional(),
  fallback: z.string().nullable(),
  why: z.string(),
  during: z.enum(["loading", "speaking"]),
  trying: z.boolean(),
});
export type VoiceFallbackView = z.infer<typeof VoiceFallbackView>;

export interface SpeechModel {
  name: string;
  via?: string;
}

export interface SpeechModels {
  hears?: SpeechModel | undefined;
  hearsAgain: { lang: string; model: SpeechModel }[];
  speaks: { langs: string[]; model?: SpeechModel | undefined; insteadOf?: SpeechModel }[];
}

export type SpeechState = SpeechModels | "off" | "failed";

export interface VoiceModelsView {
  canDownload: boolean;
  inUse: string[];
  models: VoiceModel[];
  helpers: VoiceHelperView[];
  states: Record<string, ModelState>;
  usedBytes?: number;
  fallbacks?: VoiceFallbackView[];
  loadedVoices?: string[];
  speech?: SpeechState;
}

export interface EngineModelEntry {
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

export type EngineModelState =
  | { state: "installed"; bytes: number }
  | { state: "missing"; bytes: number }
  | { state: "queued"; bytes: number }
  | { state: "downloading"; bytes: number; done: number }
  | { state: "failed"; bytes: number; detail: string };

export interface EngineModelsView {
  canDownload: boolean;
  inUse: string[];
  server: string;
  models: EngineModelEntry[];
  states: Record<string, EngineModelState>;
  usedBytes?: number;
}

export const DataCondition = z.object({
  company: z.string().min(1),
  setting: z.string().min(1),
  keptDays: z.number().int().positive(),
  changeIn: z.string().min(1),
  changeAt: z.url({ protocol: /^https$/ }),
});
export type DataCondition = z.infer<typeof DataCondition>;

export const ServiceAccount = z.object({
  company: z.string().min(1),
  place: z.string().min(1),
  keysAt: z.url({ protocol: /^https$/ }),
  creditAt: z.url({ protocol: /^https$/ }).optional(),
});
export type ServiceAccount = z.infer<typeof ServiceAccount>;

export interface ProviderEntry {
  vendor: string;
  label: string;
  name?: string;
  connection: "api-key" | "local" | "sign-in";
  keyProvider?: string;
  keyHelp?: string;
  logo?: string;
  endpoint?: { name: string; baseUrl: string; profile: string };
  suggestedModels: string[];
  modelNames?: Record<string, string>;
  comingSoon?: boolean;
  dataCondition?: DataCondition;
  account?: ServiceAccount;
}

export interface LocalServerEntry {
  name: string;
  label: string;
  baseUrl: string;
  profile: string;
  tools?: boolean;
}

export type KeyState = "present" | "missing" | "denied" | "unavailable";

export interface KeyStatus {
  name: string;
  label: string;
  provider: string;
  setCommand: string;
  state: KeyState;
  inEnv?: true;
}

export interface RunningRole {
  ref: string | null;
  error: string | null;
}

export interface SettingsView {
  settings: EngineSettings;
  revision?: string;
  status: {
    loadError: string | null;
    restartRequired: boolean;
    overriddenByEnv: string[];
    runningAgent: string;
    running: Record<Role, RunningRole>;
    keys: KeyStatus[];
  };
  keyEntry?: boolean;
  catalog: {
    providers: ProviderEntry[];
    localServers?: LocalServerEntry[];
    voiceModels: VoiceModel[];
    replyLanguages: ReplyLanguage[];
    permissionLevels: Permission[];
    presenceModes: PresenceMode[];
    characters: Character[];
    themes?: Theme[];
    pillPositions?: PillPosition[];
  };
}

export type TurnEntry =
  | { at: string; kind: "heard"; stt: string; lang: string }
  | { at: string; kind: "answered"; agent: string; model: string | null; ok: boolean; ms: number; error?: string }
  | { at: string; kind: "routed"; to: string }
  | { at: string; kind: "spoke"; tts: string; lang: string; fallback?: string }
  | { at: string; kind: "voice-warning"; message: string };

export interface TurnsView {
  revision?: string;
  whoAnswers: { agent: string; brain: string | null } | null;
  voice: { enabled: boolean; stt: string; tts: Record<string, string> };
  recentTurns: TurnEntry[];
}

export type LocalModelsReply = { reachable: true; models: string[] } | { reachable: false; reason: string };

export const KeyRequest = z.object({ provider: z.string(), value: z.string(), address: z.string().optional() });
export type KeyRequest = z.infer<typeof KeyRequest>;

export const KeyRemoveRequest = z.strictObject({ provider: z.string().min(1).max(100), address: z.string().max(2048).optional() });
export type KeyRemoveRequest = z.infer<typeof KeyRemoveRequest>;
export interface VoiceModelRequest { model: string }

export const OpenPlaceRequest = z.strictObject({ what: z.enum(["logs"]) });
export type OpenPlaceRequest = z.infer<typeof OpenPlaceRequest>;

export interface LocalModelsQuery { endpoint: string }

export type RemoteModelsQuery = { endpoint: string } | { provider: string };

export interface RemoteModelEntry {
  id: string;
  name: string;
  free: boolean;
  maker?: string;
  contextTokens?: number;
  inPrice?: number;
  outPrice?: number;
  images?: boolean;
  created?: number;
}

export const DataRetention = z.enum(["kept", "not_kept"]);
export type DataRetention = z.infer<typeof DataRetention>;

export const KeyProblem = z.enum(["key_refused", "no_credit"]);
export type KeyProblem = z.infer<typeof KeyProblem>;

export type RemoteModelsReply =
  | { reachable: true; models: RemoteModelEntry[]; retention?: DataRetention }
  | { reachable: false; reason: string; otherKey?: string };

export const VOICE_SERVICE_REASONS = ["no_key", "refused", "offline", "limit", "not_downloaded", "unavailable", "failed"] as const;
export type VoiceServiceReason = (typeof VOICE_SERVICE_REASONS)[number];
const Reason = z.enum(VOICE_SERVICE_REASONS);

const DataBrief = z.object({
  badge: z.string().min(1),
  line: z.string().min(1),
  points: z.array(z.object({ title: z.string().min(1), text: z.string().min(1) })).min(1),
});
export type DataBrief = z.infer<typeof DataBrief>;

export const ServiceTerms = z.object({ text: z.string().min(1), at: z.url({ protocol: /^https$/ }), brief: DataBrief.optional() });
export type ServiceTerms = z.infer<typeof ServiceTerms>;

export const VoiceServiceView = z.object({
  id: z.string(),
  label: z.string(),
  hears: z.boolean(),
  speaks: z.boolean(),
  listsVoices: z.boolean(),
  note: z.string().optional(),
  keyPage: z.string().optional(),
  custom: z.literal(true).optional(),
  key: z.enum(["present", "missing", "denied", "unavailable"]),
  connected: z.boolean(),
  keyProvider: z.string().optional(),
  starter: z.object({ id: z.string(), name: z.string(), languages: z.array(z.string()) }).optional(),
  terms: ServiceTerms.optional(),
});
export type VoiceServiceView = z.infer<typeof VoiceServiceView>;

export const VoiceServicesReply = z.object({ services: z.array(VoiceServiceView) });
export type VoiceServicesReply = z.infer<typeof VoiceServicesReply>;

const ServiceVoice = z.object({ id: z.string(), name: z.string(), note: z.string().optional(), sample: z.boolean() });

export const VoiceServiceVoicesReply = z.discriminatedUnion("reachable", [
  z.object({ reachable: z.literal(true), voices: z.array(ServiceVoice), next: z.string().optional() }),
  z.object({ reachable: z.literal(false), reason: Reason }),
]);
export type VoiceServiceVoicesReply = z.infer<typeof VoiceServiceVoicesReply>;

export const VoiceSampleReply = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), type: z.enum(["audio/mpeg", "audio/wav", "audio/ogg"]), audio: z.base64() }),
  z.object({ ok: z.literal(false), reason: Reason }),
]);
export type VoiceSampleReply = z.infer<typeof VoiceSampleReply>;

export interface VoiceServiceVoicesQuery { service: string; q?: string; cursor?: string }
export type VoiceSampleQuery = { service: string; voice: string } | { model: string; voice?: string };

const objectish = z.union([z.null(), z.array(z.unknown()), z.looseObject({})]);

export const SettingsViewReply = z.looseObject({ settings: objectish, status: objectish, catalog: objectish });

export const VoiceModelsReply = z.looseObject({
  canDownload: z.boolean(),
  inUse: z.array(z.unknown()),
  models: z.array(z.unknown()),
  helpers: z.array(z.unknown()),
  states: z.union([z.array(z.unknown()), z.looseObject({})]),
  fallbacks: z.array(VoiceFallbackView).optional(),
  loadedVoices: z.array(z.string()).optional(),
  usedBytes: z.number().optional(),
});

export const EngineModelsReply = z.looseObject({
  canDownload: z.boolean(),
  inUse: z.array(z.string()),
  server: z.string(),
  models: z.array(z.unknown()),
  states: z.looseObject({}),
  usedBytes: z.number().optional(),
});

export interface ModelCatalogAddRequest {
  repo: string;
  licence?: string;
}

export interface CatalogEntry {
  repo: string;
  publisher: string;
  downloads: number;
  likes: number;
  licence: string;
}

export interface ModelCatalogQuery { q: string }

export interface ModelCatalogView {
  results: CatalogEntry[];
}

export const ModelCatalogReply = z.looseObject({ results: z.array(z.unknown()) });

export const SETTINGS_TIMEOUT_MS = 5000;
