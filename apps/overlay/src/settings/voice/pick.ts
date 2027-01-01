import { DEFAULT_STT, listensWith, modelKnows, recommendedVoice, setListening, voiceMode, type CloudVoice, type VoiceServiceView } from "@agentic/contracts";
import type { VoiceLanguage, VoiceModel } from "../types.js";
import { BUILT_IN_VOICES, isSpokenByService, languagesOf, modelHere, pickListening, speakHere, tableLanguages, type VoiceSettings } from "./choices.js";
import { canSpeak, cloudOf, hearWith, isConnected, speakWith } from "./cloud-choice.js";

type Model = Pick<VoiceModel, "id" | "stage" | "languages">;

export const knownOf = (voice: VoiceSettings, { languages }: Pick<VoiceModel, "languages">): VoiceLanguage[] => tableLanguages(voice).filter((l) => languages.includes(l));

export const hearingService = (voice: VoiceSettings): string | undefined => (voiceMode(voice) === "cloud" ? cloudOf(voice).hear?.service : undefined);

export const speakingService = (voice: VoiceSettings): CloudVoice["speak"] => (voiceMode(voice) === "cloud" ? cloudOf(voice).speak : undefined);

export const usedFor = (voice: VoiceSettings, m: Model): VoiceLanguage[] => (m.stage === "stt" && hearingService(voice) !== undefined ? [] : languagesOf(voice, m).filter((l) => m.languages.includes(l)));

export function isChosen(voice: VoiceSettings, m: Model): boolean {
  const uses = usedFor(voice, m);
  return uses.length > 0 && uses.length === knownOf(voice, m).length;
}

export const hasKey = (voice: VoiceSettings, service: VoiceServiceView): boolean => (service.custom === true ? isConnected(voice, service) : service.key === "present");

export const speakingServices = (voice: VoiceSettings, services: readonly VoiceServiceView[]): VoiceServiceView[] => services.filter((x) => hasKey(voice, x) && canSpeak(voice, x));

export const searchableServices = (voice: VoiceSettings, services: readonly VoiceServiceView[]): string[] => speakingServices(voice, services).filter((x) => x.listsVoices).map((x) => x.id);

function olderVoice({ tts }: VoiceSettings, l: VoiceLanguage): string | undefined {
  return tts.languages[l] ?? (BUILT_IN_VOICES.includes(tts.default) ? undefined : tts.default);
}

function keepWhatWorks(voice: VoiceSettings, moved: Model["stage"]): void {
  const before = structuredClone(voice);
  const isEasy = voiceMode(before) === "easy";
  const kept = (stage: Model["stage"], l: VoiceLanguage, older: string | undefined, last: string): string => [older, modelHere(before, stage, l)].find((id) => id !== undefined && modelKnows(id, l)) ?? last;
  if (isEasy) voice.mode = "manual";
  if (isEasy || moved === "stt") setListening(voice, (l) => kept("stt", l, listensWith(before, l), DEFAULT_STT));
  if (!isEasy && moved !== "tts") return;
  for (const l of tableLanguages(before)) voice.tts.languages[l] = kept("tts", l, olderVoice(before, l), recommendedVoice(l));
}

export function useModel(voice: VoiceSettings, m: Model): void {
  keepWhatWorks(voice, m.stage);
  const known = knownOf(voice, m);
  const isAll = known.length === tableLanguages(voice).length;
  if (voiceMode(voice) !== "cloud") voice.mode = "manual";
  if (m.stage === "stt") {
    if (hearingService(voice) !== undefined) hearWith(voice, null);
    pickListening(voice, known, m.id);
    return;
  }
  for (const l of known) {
    if (!isAll && isSpokenByService(voice, l)) speakHere(voice, l, m.id);
    else voice.tts.languages[l] = m.id;
  }
  if (!isAll || speakingService(voice) === undefined) return;
  for (const l of known) speakHere(voice, l, null);
  speakWith(voice, null);
}

export function useService(voice: VoiceSettings, service: string, speak?: { voice: string; name: string }): void {
  keepWhatWorks(voice, speak === undefined ? "stt" : "tts");
  if (voiceMode(voice) !== "cloud") {
    if (speak === undefined) speakWith(voice, null);
    else hearWith(voice, null);
  }
  voice.mode = "cloud";
  if (speak === undefined) hearWith(voice, service);
  else speakWith(voice, { service, ...speak });
}

export interface Press {
  model?: Model;
  apply(voice: VoiceSettings): void;
}

export interface Move {
  language: VoiceLanguage;
  model: string;
  isSame: boolean;
  isOlder: boolean;
  isFetched: boolean;
}

export function afterPress(voice: VoiceSettings, { apply }: Press): VoiceSettings {
  const after = structuredClone(voice);
  apply(after);
  return after;
}

function onThisMac(voice: VoiceSettings, stage: Model["stage"], l: VoiceLanguage): string | undefined {
  const isAway = stage === "stt" ? hearingService(voice) !== undefined : isSpokenByService(voice, l);
  return isAway ? undefined : modelHere(voice, stage, l);
}

export function movesOf(voice: VoiceSettings, stage: Model["stage"], presses: readonly Press[], fetchedBy: (after: VoiceSettings) => readonly string[]): Move[] {
  const found = new Map<VoiceLanguage, Move>();
  for (const press of presses) {
    const { model: pressed } = press;
    const after = afterPress(voice, press);
    const fetched = fetchedBy(after);
    for (const language of tableLanguages(voice)) {
      const model = onThisMac(after, stage, language);
      if (model === undefined || (pressed?.id === model && pressed.languages.includes(language))) continue;
      const older = stage === "stt" ? listensWith(voice, language) : olderVoice(voice, language);
      found.set(language, { language, model, isSame: model === onThisMac(voice, stage, language), isOlder: model === older, isFetched: fetched.includes(model) });
    }
  }
  return tableLanguages(voice).flatMap((l) => found.get(l) ?? []);
}
