import { addedLanguages, addLanguage, modelKnows, VOICE_MODELS, voiceMode, type VoiceChoices } from "@agentic/contracts";
import type { SpokenLang } from "@agentic/voice-wire";
import type { LoadConfig } from "./worker-host.js";

export type LanguageAdded =
  | { kind: "already" }
  | { kind: "added"; heard: "now" | "once here" | "not known"; fetching: { label: string; mb: number } | undefined }
  | { kind: "failed" };

export interface LanguageSettings {
  voice(): VoiceChoices;
  save(voice: VoiceChoices): boolean;
  plan(): LoadConfig;
  fetches(model: string): boolean;
}

export function addSpokenLanguage(lang: SpokenLang, settings: LanguageSettings): LanguageAdded {
  const voice = settings.voice();
  if (addedLanguages(voice).includes(lang)) return { kind: "already" };
  voice.mode ??= voiceMode(voice);
  addLanguage(voice, lang);
  if (!settings.save(voice)) return { kind: "failed" };
  const { stt, listen, tts, cloudHears = false } = settings.plan();
  const listener = listen?.[lang] ?? stt;
  const hears = cloudHears || modelKnows(listener, lang);
  const waits = !cloudHears && hears && settings.fetches(listener);
  const speaks = VOICE_MODELS.find((m) => m.id === tts[lang]);
  return {
    kind: "added",
    heard: !hears ? "not known" : waits ? "once here" : "now",
    fetching: speaks && settings.fetches(speaks.id) ? { label: speaks.label, mb: speaks.sizeMb } : undefined,
  };
}
