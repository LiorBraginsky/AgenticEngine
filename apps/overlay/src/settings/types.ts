/**
 * Settings wire types. Redeclared from the daemon (packages/daemon/src/settings/schema.ts
 * and http-routes.ts `view()`): the overlay never imports daemon code. Keep in step.
 */
import type { AppearancePref, PillPosition, PillStyle, Theme } from "../appearance/prefs.js";

export type Permission = "never" | "once" | "armed";
export type ReplyLanguage = "auto" | "uk" | "en" | "ru";
export type VoiceLanguage = Exclude<ReplyLanguage, "auto">;
export type PresenceMode = "character" | "orb" | "voice-only";
export type Character = "ember" | "bit";
export type AgentChoice = "default" | "llm" | "mock";
export type Role = "brain" | "fast" | "memory";
export type EndpointProfile = "ollama" | "generic";
export type HotkeyId = "palette" | "voice";
export const DEFAULT_HOTKEYS: Readonly<Record<HotkeyId, string>> = {
  palette: "CommandOrControl+Shift+Space",
  voice: "PageUp",
};

/**
 * `usage` as the Engine stores it (daemon schema USAGE_MODES). The overlay writes only a main
 * way ("voice" | "keyboard"); "both" is the Engine's default and an older pick, read as Type
 * (onboarding/usage.ts mainWayOf). It no longer decides which hotkeys are bound.
 */
export const USAGE_MODES = ["keyboard", "voice", "both"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];
export const DEFAULT_USAGE: UsageMode = "both";
/** The main way to use the Engine (onboarding ONB-04), in display order. */
export const MAIN_WAYS = ["voice", "keyboard"] as const;
export type MainWay = (typeof MAIN_WAYS)[number];

export interface EndpointSettings {
  baseUrl: string;
  profile: EndpointProfile;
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
  /** Theme and voice pill (appearance/prefs.ts). Absent from an older engine. */
  appearance?: AppearancePref;
  /** Global hotkeys (accelerators, hotkeys/accelerator.ts). Absent from an older engine. */
  hotkeys?: Record<HotkeyId, string>;
  /** The main way (onboarding/usage.ts). Absent from an older engine. */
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

export interface VoiceModel {
  id: string;
  stage: "stt" | "tts";
  label: string;
  languages: VoiceLanguage[];
  sizeMb: number;
  license: string;
  isDefault: boolean;
  note?: string;
  /** Hugging Face source; absent for a system voice (nothing to download). */
  source?: { repo: string; include?: string[] };
}

/** GET /settings/voice-models (daemon settings/http-routes.ts `voiceModelsView`). */
export type ModelState =
  | { state: "builtin" }
  | { state: "installed"; bytes: number }
  | { state: "missing"; bytes: number }
  | { state: "queued"; bytes: number }
  | { state: "downloading"; bytes: number }
  | { state: "failed"; bytes: number; detail: string };

export interface VoiceHelper {
  id: string;
  label: string;
  sizeMb: number;
  license: string;
}

export interface VoiceModelsView {
  canDownload: boolean;
  inUse: string[];
  models: VoiceModel[];
  helpers: VoiceHelper[];
  states: Record<string, ModelState>;
}

export interface ProviderEntry {
  vendor: string;
  label: string;
  connection: "api-key" | "local" | "sign-in";
  keyProvider?: string;
  suggestedModels: string[];
  comingSoon?: boolean;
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

export const ROLES: readonly Role[] = ["brain", "memory", "fast"];
export const VOICE_LANGUAGES: readonly VoiceLanguage[] = ["uk", "en", "ru"];
