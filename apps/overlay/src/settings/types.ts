import type { HotkeyId, Role, UsageMode, VoiceLanguage } from "@agentic/contracts";

export { USAGE_MODES } from "@agentic/contracts";
export type {
  AgentChoice,
  EndpointProfile,
  EngineSettings,
  HotkeyId,
  KeyState,
  MemorySwitches,
  LocalServerEntry,
  ModelState,
  Permission,
  PresenceMode,
  ProviderEntry,
  ReplyLanguage,
  Role,
  SettingsView,
  UsageMode,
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
  voice: "CommandOrControl+Control+O",
};

export const DEFAULT_USAGE: UsageMode = "both";
export const MAIN_WAYS = ["voice", "keyboard"] as const;
export type MainWay = (typeof MAIN_WAYS)[number];

export const ROLES: readonly Role[] = ["brain", "memory", "fast"];
export const VOICE_LANGUAGES: readonly VoiceLanguage[] = ["uk", "en", "ru"];
