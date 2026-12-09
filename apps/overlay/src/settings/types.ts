/**
 * Settings wire types. Redeclared from the daemon (packages/daemon/src/settings/schema.ts
 * and http-routes.ts `view()`): the overlay never imports daemon code. Keep in step.
 */
export type Permission = "never" | "once" | "armed";
export type ReplyLanguage = "auto" | "uk" | "en" | "ru";
export type VoiceLanguage = Exclude<ReplyLanguage, "auto">;
export type PresenceMode = "character" | "orb" | "voice-only";
export type Character = "ember" | "bit";
export type AgentChoice = "default" | "llm" | "mock";
export type Role = "brain" | "fast" | "memory";
export type EndpointProfile = "ollama" | "generic";

export interface EndpointSettings {
  baseUrl: string;
  profile: EndpointProfile;
}

export interface EngineSettings {
  version: 1;
  agent: AgentChoice;
  models: Record<Role, string | null>;
  endpoints: Record<string, EndpointSettings>;
  voice: { stt: string; tts: Record<VoiceLanguage, string>; replyLanguage: ReplyLanguage };
  presence: { mode: PresenceMode; character: Character };
  proactivity: {
    remember: Permission;
    prepare: Permission;
    speakFirst: Permission;
    quietHours: { start: string; end: string };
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
  };
}

export const ROLES: readonly Role[] = ["brain", "memory", "fast"];
export const VOICE_LANGUAGES: readonly VoiceLanguage[] = ["uk", "en", "ru"];
