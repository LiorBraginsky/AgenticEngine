import { addLanguage, voiceMode, type VoiceChoices } from "@agentic/contracts";
import { VOICE_LANGUAGES, type EngineSettings, type VoiceLanguage } from "../settings/types.js";
import { keptModels, neededModels, removeLanguage } from "../settings/voice/choices.js";
import { LANGUAGE_PACKS, VOICE_HELPER_IDS } from "./language.js";

export interface VoiceChoice {
  add: VoiceLanguage[];
  remove: VoiceLanguage[];
}

export function parseVoiceChoice(x: unknown): VoiceChoice | undefined {
  if (typeof x !== "object" || x === null) return undefined;
  const raw = x as { add?: unknown; remove?: unknown };
  if (!Array.isArray(raw.add) || !Array.isArray(raw.remove)) return undefined;
  const known = (listed: unknown[]): VoiceLanguage[] => VOICE_LANGUAGES.filter((l) => listed.includes(l));
  const add = known(raw.add);
  return { add, remove: known(raw.remove).filter((l) => !add.includes(l)) };
}

export function withLanguages<V extends VoiceChoices>(stored: V, { add, remove }: VoiceChoice): V {
  const voice = structuredClone(stored);
  for (const l of add) if (voice.tts.languages[l] === undefined) addLanguage(voice, l);
  for (const l of remove) if (voice.tts.languages[l] !== undefined) removeLanguage(voice, l);
  const mode = voiceMode(stored);
  if (voiceMode(voice) !== mode) voice.mode = mode;
  return voice;
}

export const withVoiceChoice = (s: EngineSettings, c: VoiceChoice): EngineSettings => ({ ...s, voice: withLanguages(s.voice, c) });

export function chosenModels(voice: VoiceChoices): string[] {
  const { hear, speak } = neededModels(voice, voiceMode(voice));
  return [...new Set([...hear, ...speak])];
}

const STOP_TRIES = 3;

export interface Fetching {
  download(model: string): Promise<unknown>;
  stop(model: string): Promise<boolean>;
  current(): boolean;
}

export async function fetchChosen(voice: VoiceChoices & { enabled: boolean }, choice: VoiceChoice, { download, stop, current }: Fetching): Promise<void> {
  const needed = [...chosenModels(voice), ...VOICE_HELPER_IDS];
  const kept = keptModels(voice);
  const dropped = new Set(choice.remove.map((l) => LANGUAGE_PACKS[l].tts).filter((id) => !kept.includes(id)));
  for (const id of dropped) {
    for (let left = STOP_TRIES; left > 0 && current(); left--) if (await stop(id)) break;
  }
  if (!voice.enabled) return;
  for (const id of needed) if (current()) await download(id);
}
