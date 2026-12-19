/**
 * Settings wire types: declared once in @agentic/contracts (ROUTE_IO), mirrored from the daemon
 * (apps/daemon/domains/settings/schema.ts and http-routes.ts `view()`): the overlay never
 * imports daemon code. This file keeps the overlay's own constants.
 */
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

/**
 * The overlay writes only a main way ("voice" | "keyboard") into `usage`; "both" is the
 * Engine's default and an older pick, read as Type (onboarding/usage.ts mainWayOf). It no longer
 * decides which hotkeys are bound.
 */
export const DEFAULT_USAGE: UsageMode = "both";
/** The main way to use the Engine (onboarding ONB-04), in display order. */
export const MAIN_WAYS = ["voice", "keyboard"] as const;
export type MainWay = (typeof MAIN_WAYS)[number];

export const ROLES: readonly Role[] = ["brain", "memory", "fast"];
export const VOICE_LANGUAGES: readonly VoiceLanguage[] = ["uk", "en", "ru"];
