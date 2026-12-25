import { DEFAULT_VOICE_LANGUAGE, VOICE_MODELS } from "@agentic/contracts";
import type { SpokenLang } from "@agentic/voice-wire";
import { SYSTEM_VOICE, type LoadConfig, type VoiceWorker } from "./worker-host.js";

export interface Talk {
  tts: LoadConfig["tts"] | undefined;
  added: readonly SpokenLang[];
  recent: readonly SpokenLang[];
}

export function voiceOf(lang: SpokenLang, { tts, added, recent }: Talk): SpokenLang {
  if (added.length === 0 || added.includes(lang) || (tts?.[lang] ?? SYSTEM_VOICE) !== SYSTEM_VOICE) return lang;
  const leading = recent.find((l) => added.includes(l)) ?? DEFAULT_VOICE_LANGUAGE;
  const model = VOICE_MODELS.find((m) => m.id === tts?.[leading]);
  return model?.languages.includes(lang) ? leading : lang;
}

export function speakerFor(lang: SpokenLang, talk: Talk, worker: VoiceWorker): { lang: SpokenLang; model: string | undefined } {
  const cloud = worker.speaksWith?.(lang);
  const like = voiceOf(lang, talk);
  return cloud === undefined ? { lang: like, model: talk.tts?.[like] } : { lang, model: cloud };
}

export function voicesAhead(lang: SpokenLang, talk: Talk, worker: VoiceWorker | undefined): SpokenLang[] {
  return worker?.speaksWith?.(lang) === undefined ? [voiceOf(lang, talk)] : [];
}
