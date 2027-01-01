import type { HotkeyId, Role } from "@agentic/contracts";

export { SPEECH_SPEEDS, VOICE_LANGUAGES } from "@agentic/contracts";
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

export const ROLES: readonly Role[] = ["brain", "memory", "fast"];
