import { DEFAULT_STT, VOICE_LANGUAGES, VOICE_MODELS, type ModelState, type VoiceModelsView, type VoiceServiceView } from "@agentic/contracts";
import { sampleView } from "./fixtures.test-util.js";
import { DEFAULT } from "./my-models.test-util.js";
import type { Offer } from "./one-key.js";
import type { EngineSettings, SettingsView } from "./types.js";

export const NORTH = "model:north";
export const BIG = "north:big";
export const TALKING = DEFAULT;

export const service = (more: Partial<VoiceServiceView> = {}): VoiceServiceView => ({
  id: "north", label: "Northwind", hears: true, speaks: true, listsVoices: true, key: "present", connected: false, keyProvider: NORTH,
  starter: { id: "v1", name: "Ada", languages: VOICE_LANGUAGES.filter((l) => l !== "uk") },
  terms: { text: "Northwind keeps recordings for 9 days.", at: "https://north.invalid/data" },
  ...more,
});
export const EARS_ONLY: VoiceServiceView = {
  id: "north", label: "Northwind", hears: true, speaks: false, listsVoices: false, key: "present", connected: false, keyProvider: NORTH,
  terms: { text: "Northwind keeps recordings for 9 days.", at: "https://north.invalid/data" },
};
export const LARK = service({ id: "lark", label: "Larkspur", keyProvider: "speech:lark", starter: { id: "l1", name: "Lina", languages: [...VOICE_LANGUAGES] }, terms: { text: "Larkspur keeps nothing.", at: "https://lark.invalid/data" } });

export function viewWith(voice: Partial<EngineSettings["voice"]> = {}, more: Partial<EngineSettings> = {}): SettingsView {
  const v = sampleView();
  v.catalog.voiceModels = [...VOICE_MODELS];
  v.catalog.providers.push({ vendor: "north", label: "Northwind", name: "Northwind", connection: "api-key", keyProvider: NORTH, suggestedModels: ["big", "small"], modelNames: { big: "North Big", small: "North Small" } });
  v.status.keys.push({ name: "NORTH", label: "Northwind", provider: NORTH, setCommand: "", state: "present" });
  v.settings = {
    ...v.settings, agent: "llm", ...more,
    voice: { ...v.settings.voice, enabled: true, mode: "easy", stt: DEFAULT_STT, tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } }, ...voice },
  };
  return v;
}

export function modelsView(states: Record<string, ModelState> = {}): VoiceModelsView {
  const here = Object.fromEntries(VOICE_MODELS.map((m): [string, ModelState] => [m.id, m.sizeMb === 0 ? { state: "builtin" } : { state: "installed", bytes: m.sizeMb * 1e6 }]));
  return { canDownload: true, inUse: [], models: [...VOICE_MODELS], helpers: [{ id: "ear-helper", label: "Ear helper", sizeMb: 10, license: "MIT" }], states: { ...here, "ear-helper": { state: "installed", bytes: 1 }, ...states } };
}

export const uses = (offer: Offer | undefined): string[] => [...(offer?.uses ?? [])];
