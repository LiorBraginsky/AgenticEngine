import type { HotkeyId, Role, UsageMode } from "@agentic/contracts";

export { SPEECH_SPEEDS, USAGE_MODES, VOICE_LANGUAGES } from "@agentic/contracts";
export type {
  AgentChoice,
  EndpointProfile,
  EngineSettings,
  HotkeyId,
  KeyState,
  KeyStatus,
  MemorySwitches,
  LocalServerEntry,
  ModelState,
  Permission,
  PresenceMode,
  ProviderEntry,
  ReplyLanguage,
  Role,
  SettingsView,
  SpeechSpeed,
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
