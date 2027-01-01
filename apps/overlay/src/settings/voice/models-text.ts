import { VOICE_LANGUAGES } from "@agentic/contracts";
import { formatSize, LANGUAGE_PACKS, parseVoiceLanguage } from "../../onboarding/language.js";
import type { VoiceLanguage, VoiceModel } from "../types.js";
import { listed } from "./choices.js";
import type { Screen } from "./live.js";

const MOST_NAMED = 3;

export const languageName = (l: VoiceLanguage): string => LANGUAGE_PACKS[l].english;

export function languagesText(languages: readonly VoiceLanguage[]): string {
  if (languages.length === VOICE_LANGUAGES.length) return `All ${languages.length} languages`;
  return languages.length > MOST_NAMED ? `${languages.length} languages` : listed(languages.map(languageName));
}

export const NOT_LISTED = "Languages not listed";

const MOST_WORDS = 6;
export const isShort = (text: string): boolean => text.split(" ").length <= MOST_WORDS;

export function shortLanguages(languages: readonly string[], mine: readonly VoiceLanguage[]): string {
  const lacking = mine.filter((l) => !languages.includes(l));
  const names = `${listed(lacking.map(languageName))} not listed`;
  return [languagesLine(languages, mine), names].find(isShort) ?? `${lacking.length} of your languages not listed`;
}

export function languagesLine(languages: readonly string[], mine: readonly VoiceLanguage[]): string {
  const known = languages.flatMap((l) => parseVoiceLanguage(l) ?? []);
  const all = known.length < languages.length ? `${languages.length} languages` : languagesText(known);
  const lacking = mine.filter((l) => !languages.includes(l));
  if (lacking.length > 0) return `${all}. ${listed(lacking.map(languageName))} not listed`;
  return languages.length > MOST_NAMED && languages.length < VOICE_LANGUAGES.length ? `${all}, yours included` : all;
}

export const modelOf = (s: Screen, id: string): VoiceModel | undefined => s.view.catalog.voiceModels.find((m) => m.id === id);
export const labelOf = (s: Screen, id: string): string => modelOf(s, id)?.label ?? id;
const withoutNote = (label: string): string => label.replace(/ \([^)]*\)$/, "");
export function shortLabel(s: Screen, id: string): string {
  const [label, short] = [labelOf(s, id), withoutNote(labelOf(s, id))];
  return s.view.catalog.voiceModels.some((m) => m.id !== id && withoutNote(m.label) === short) ? label : short;
}
export const sizeOf = (s: Screen, ids: readonly string[]): number => ids.reduce((mb, id) => mb + (modelOf(s, id)?.sizeMb ?? 0), 0);
export const sizeText = (mb: number): string => (mb > 0 ? `${formatSize(mb)}, free.` : "Built into macOS, free.");
