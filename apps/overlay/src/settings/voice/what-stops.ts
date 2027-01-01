import { voiceMode } from "@agentic/contracts";
import type { VoiceModelsView } from "../types.js";
import { keptModels, neededModels, type VoiceSettings } from "./choices.js";

export function isInUse(voice: VoiceSettings, view: Pick<VoiceModelsView, "inUse"> | null, id: string): boolean {
  const { hear, speak } = neededModels(voice, voiceMode(voice));
  return [...hear, ...speak, ...(view?.inUse ?? [])].includes(id);
}

export function whatStops(voice: VoiceSettings, ids: readonly string[]): string {
  return keptModels(voice).some((id) => ids.includes(id)) ? "Nothing uses it now, but it is your choice in Manual." : `Nothing you chose uses ${ids.length === 1 ? "it" : "them"}.`;
}
