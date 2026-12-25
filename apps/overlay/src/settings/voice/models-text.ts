import { VOICE_LANGUAGES } from "@agentic/contracts";
import { formatSize, LANGUAGE_PACKS } from "../../onboarding/language.js";
import type { VoiceLanguage, VoiceModel } from "../types.js";
import { listed } from "./choices.js";
import type { Screen } from "./live.js";

const MOST_NAMED = 3;

export const languageName = (l: VoiceLanguage): string => LANGUAGE_PACKS[l].english;

export function languagesText(languages: readonly VoiceLanguage[]): string {
  if (languages.length === VOICE_LANGUAGES.length) return `All ${languages.length} languages`;
  return languages.length > MOST_NAMED ? `${languages.length} languages` : listed(languages.map(languageName));
}

export const modelOf = (s: Screen, id: string): VoiceModel | undefined => s.view.catalog.voiceModels.find((m) => m.id === id);
export const labelOf = (s: Screen, id: string): string => modelOf(s, id)?.label ?? id;
export const sizeOf = (s: Screen, ids: readonly string[]): number => ids.reduce((mb, id) => mb + (modelOf(s, id)?.sizeMb ?? 0), 0);
export const sizeText = (mb: number): string => (mb > 0 ? `${formatSize(mb)}, free.` : "Built into macOS, free.");
