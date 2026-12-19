/**
 * What the settings routes take and answer (client side). The types mirror the daemon's
 * apps/daemon/domains/settings/schema.ts and http-routes.ts, which keep their own declarations;
 * the voice types (languages, models, helpers) are the daemon's own, from ../voice-catalog.ts.
 * The reply schemas accept exactly what the overlay's settings client accepts today: a shallow
 * check of the top-level fields, the types carry the rest.
 */
import { z } from "zod";
import type { ReplyLanguage, VoiceHelper, VoiceLanguage, VoiceModel } from "../voice-catalog.js";
import type { AppearancePref, PillPosition, PillStyle, Theme } from "./appearance.js";

export type Permission = "never" | "once" | "armed";
export type PresenceMode = "character" | "orb" | "voice-only";
export type Character = "ember" | "bit";
export type AgentChoice = "default" | "llm" | "mock";
export type Role = "brain" | "fast" | "memory";
export type EndpointProfile = "ollama" | "generic";
export type HotkeyId = "palette" | "voice";

/** `usage` as the Engine stores it (daemon schema USAGE_MODES). */
export const USAGE_MODES = ["keyboard", "voice", "both"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];

export interface EndpointSettings {
  baseUrl: string;
  profile: EndpointProfile;
  /** The user said models on this server call tools. Absent: off. */
  tools?: boolean;
}

/** One voice for every language, plus per-language overrides (daemon settings/catalog.ts). */
export interface TtsChoice {
  default: string;
  languages: Partial<Record<VoiceLanguage, string>>;
}

export interface EngineSettings {
  version: 1;
  agent: AgentChoice;
  models: Record<Role, string | null>;
  endpoints: Record<string, EndpointSettings>;
  voice: { enabled: boolean; stt: string; tts: TtsChoice; replyLanguage: ReplyLanguage };
  presence: { mode: PresenceMode; character: Character };
  /** Theme and voice pill. Absent from an older engine. */
  appearance?: AppearancePref;
  /** Global hotkeys (accelerators). Absent from an older engine. */
  hotkeys?: Record<HotkeyId, string>;
  /** The main way. Absent from an older engine. */
  usage?: UsageMode;
  /** Legacy Claude Code folder: no field in the UI since spec engine-master-agent (projects come from the daemon registry). Kept so a save round-trips it. */
  claudeCode?: { folder: string | null };
  proactivity: {
    remember: Permission;
    prepare: Permission;
    speakFirst: Permission;
    quietHours: { start: string; end: string };
    privatePlace: boolean;
    mutedUntil: string | null;
    silenced: { key: string; label: string; why: "never" | "ignored" }[];
  };
}

/** GET /settings/voice-models (daemon settings/http-routes.ts `voiceModelsView`). */
export type ModelState =
  | { state: "builtin" }
  | { state: "installed"; bytes: number }
  | { state: "missing"; bytes: number }
  | { state: "queued"; bytes: number }
  | { state: "downloading"; bytes: number }
  | { state: "failed"; bytes: number; detail: string };

/**
 * A voice helper as the overlay reads it: the catalogue's VoiceHelper (../voice-catalog.ts)
 * without `source`. The daemon sends `source` too; the overlay never reads it.
 */
export type VoiceHelperView = Omit<VoiceHelper, "source">;

export interface VoiceModelsView {
  canDownload: boolean;
  inUse: string[];
  models: VoiceModel[];
  helpers: VoiceHelperView[];
  states: Record<string, ModelState>;
}

/** A model Engine runs itself (daemon settings/catalog.ts ENGINE_MODELS). */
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

/** GET /settings/engine-models: what Engine's own server can run and where each download stands. */
export interface EngineModelsView {
  canDownload: boolean;
  /** The served ids the roles use (the file name without `.gguf`). */
  inUse: string[];
  /** The settings endpoint name of Engine's own server. */
  server: string;
  models: EngineModelEntry[];
  states: Record<string, EngineModelState>;
}

export interface ProviderEntry {
  vendor: string;
  label: string;
  /** The short name a list of choices shows; absent: the label. */
  name?: string;
  connection: "api-key" | "local" | "sign-in";
  keyProvider?: string;
  /** Where the user creates the key, as a place to go ("site → page"). */
  keyHelp?: string;
  /** The provider's mark for a tile: SVG path data on a 24 × 24 box, drawn in the text colour. */
  logo?: string;
  /** A named server this provider is reached through: settings need it in `endpoints`, model refs end in `@name`. */
  endpoint?: { name: string; baseUrl: string; profile: string };
  suggestedModels: string[];
  comingSoon?: boolean;
}

/** A model server another app runs on this Mac (daemon settings/catalog.ts LOCAL_SERVERS). */
export interface LocalServerEntry {
  name: string;
  label: string;
  baseUrl: string;
  profile: string;
  /** Its models call tools (Engine's own server). */
  tools?: boolean;
}

export type KeyState = "present" | "missing" | "denied" | "unavailable";

export interface KeyStatus {
  name: string;
  label: string;
  /** `keychain-set` / POST /settings/key provider argument. */
  provider: string;
  setCommand: string;
  state: KeyState;
}

export interface RunningRole {
  ref: string | null;
  error: string | null;
}

export interface SettingsView {
  settings: EngineSettings;
  /**
   * Names this settings content (not the schema's `settings.version`). Sent back as If-Match
   * so the Engine refuses a write made from a stale copy. An older Engine sends none.
   */
  revision?: string;
  status: {
    loadError: string | null;
    restartRequired: boolean;
    overriddenByEnv: string[];
    runningAgent: string;
    running: Record<Role, RunningRole>;
    keys: KeyStatus[];
  };
  /** Keys can be entered on this screen (macOS daemon). */
  keyEntry?: boolean;
  catalog: {
    providers: ProviderEntry[];
    /** Absent from an older engine: then only the `ollama` server is looked for. */
    localServers?: LocalServerEntry[];
    voiceModels: VoiceModel[];
    replyLanguages: ReplyLanguage[];
    permissionLevels: Permission[];
    presenceModes: PresenceMode[];
    characters: Character[];
    /** Absent from an older engine. */
    themes?: Theme[];
    pillPositions?: PillPosition[];
    pillStyles?: PillStyle[];
  };
}

/** One line of the engine's turn trace (model ids, languages, timings; never content). */
export type TurnEntry =
  | { at: string; kind: "heard"; stt: string; lang: string }
  | { at: string; kind: "answered"; agent: string; model: string | null; ok: boolean; ms: number; error?: string }
  | { at: string; kind: "routed"; to: string }
  | { at: string; kind: "spoke"; tts: string; lang: string; fallback?: string }
  | { at: string; kind: "voice-warning"; message: string };

/** GET /settings/turns: who answers now and the last turns. */
export interface TurnsView {
  whoAnswers: { agent: string; brain: string | null } | null;
  voice: { enabled: boolean; stt: string; tts: Record<string, string> };
  recentTurns: TurnEntry[];
}

/** GET /settings/local-models?endpoint=<name>: what a configured local server offers. */
export type LocalModelsReply = { reachable: true; models: string[] } | { reachable: false; reason: string };

/** Request bodies and queries (what the overlay sends; the daemon re-validates). */
export interface KeyRequest { provider: string; value: string }
export interface VoiceModelRequest { model: string }
export interface LocalModelsQuery { endpoint: string }

/** GET /settings/remote-models?endpoint=: the tool-calling models a catalogue server offers. */
export type RemoteModelsReply =
  | { reachable: true; models: { id: string; name: string; free: boolean }[] }
  | { reachable: false; reason: string };

/** A JSON value whose `typeof` is "object": null, an array or an object. */
const objectish = z.union([z.null(), z.array(z.unknown()), z.looseObject({})]);

/** The settings view as the overlay checks it today: `settings`, `status`, `catalog` present, each `typeof "object"`. */
export const SettingsViewReply = z.looseObject({ settings: objectish, status: objectish, catalog: objectish });

/** The voice models view as the overlay checks it today: the top-level fields and their kinds. */
export const VoiceModelsReply = z.looseObject({
  canDownload: z.boolean(),
  inUse: z.array(z.unknown()),
  models: z.array(z.unknown()),
  helpers: z.array(z.unknown()),
  states: z.union([z.array(z.unknown()), z.looseObject({})]),
});

/** The Engine models view as the overlay checks it: the top-level fields and their kinds. */
export const EngineModelsReply = z.looseObject({
  canDownload: z.boolean(),
  inUse: z.array(z.string()),
  server: z.string(),
  models: z.array(z.unknown()),
  states: z.looseObject({}),
});

/** POST /settings/engine-models/add: one GGUF repository of the catalogue. */
export interface ModelCatalogAddRequest {
  repo: string;
  licence?: string;
}

/** One catalogue row: neutral facts, no recommendation. */
export interface CatalogEntry {
  repo: string;
  publisher: string;
  downloads: number;
  likes: number;
  licence: string;
}

export interface ModelCatalogQuery { q: string }

/** GET /settings/model-catalog?q=: GGUF repositories from known publishers. */
export interface ModelCatalogView {
  results: CatalogEntry[];
}

export const ModelCatalogReply = z.looseObject({ results: z.array(z.unknown()) });

/** The settings and speak-first client timeout. */
export const SETTINGS_TIMEOUT_MS = 5000;
