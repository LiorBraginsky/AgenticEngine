import type { HotkeyId, Role, UsageMode, VoiceLanguage } from "@agentic/contracts";

export { USAGE_MODES } from "@agentic/contracts";
export type {
  AgentChoice,
  Character,
  EndpointProfile,
  EndpointSettings,
  EngineSettings,
  HotkeyId,
  KeyState,
  KeyStatus,
  LocalServerEntry,
  ModelState,
  Permission,
  PresenceMode,
  ProviderEntry,
  ReplyLanguage,
  Role,
  RunningRole,
  SettingsView,
  TtsChoice,
  UsageMode,
  VoiceHelperView as VoiceHelper,
  VoiceLanguage,
  VoiceModel,
  VoiceModelsView,
  EngineModelEntry,
  EngineModelState,
  EngineModelsView,
  CatalogEntry,
} from "@agentic/contracts";

export const DEFAULT_HOTKEYS: Readonly<Record<HotkeyId, string>> = {
  palette: "CommandOrControl+Shift+Space",
  voice: "PageUp",
};

export const DEFAULT_USAGE: UsageMode = "both";
export const MAIN_WAYS = ["voice", "keyboard"] as const;
export type MainWay = (typeof MAIN_WAYS)[number];

export const ROLES: readonly Role[] = ["brain", "memory", "fast"];
export const VOICE_LANGUAGES: readonly VoiceLanguage[] = ["uk", "en", "ru"];
