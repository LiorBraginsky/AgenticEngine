import { DEFAULT_VOICE_LANGUAGE, VOICE_MODELS } from "@agentic/contracts";
import type { SpokenLang } from "@agentic/voice-wire";
import type { CloudHearing, CloudSpeaking } from "../models/index.js";
import type { SpeechModel, SpeechModels } from "../providers/index.js";
import { SYSTEM_VOICE, type AbsentModels, type LoadConfig, type RunningModels } from "./worker-host.js";

export const SILENT = "nothing (silent)";

export interface SpeechNow {
  chosen: LoadConfig;
  running: RunningModels | undefined;
  hearing: Pick<CloudHearing, "label" | "model"> | undefined;
  speaking: Pick<CloudSpeaking, "id" | "label" | "model" | "speaks"> | undefined;
  absent: AbsentModels;
  fallbackFor: (lang: string, model: string) => string | undefined;
}

const local = (id: string): SpeechModel => ({ name: VOICE_MODELS.find((m) => m.id === id)?.label ?? id });
const remote = ({ label, model }: { label: string; model?: string }): SpeechModel => ({ name: model ?? label, via: label });

function listens({ chosen, running, hearing, absent }: SpeechNow): Pick<SpeechModels, "hears" | "hearsAgain"> {
  if (hearing) return { hears: remote(hearing), hearsAgain: [] };
  const here = (id: string): boolean => absent([id]).length === 0;
  const loaded = running?.stt;
  const first = loaded ?? (here(chosen.stt) ? chosen.stt : undefined);
  if (first === undefined) return { hears: undefined, hearsAgain: [] };
  const own = Object.entries((loaded === undefined ? chosen.listen : running?.listen) ?? {});
  return {
    hears: local(first),
    hearsAgain: own.filter(([, id]) => id !== first && (loaded !== undefined || here(id))).map(([lang, id]) => ({ lang, model: local(id) })),
  };
}

function speaksIn(lang: SpokenLang, { chosen, running, speaking, absent, fallbackFor }: SpeechNow): Omit<SpeechModels["speaks"][number], "langs"> {
  const wanted = running?.tts[lang] ?? chosen.tts[lang] ?? SYSTEM_VOICE;
  const here = running === undefined && absent([wanted]).length > 0 ? SYSTEM_VOICE : wanted;
  const mine = speaking?.speaks(lang) ? speaking : undefined;
  const chosenModel = mine ? remote(mine) : local(here);
  const instead = fallbackFor(lang, mine?.id ?? here);
  if (instead === undefined) return { model: chosenModel };
  return { model: instead === SILENT ? undefined : local(instead), insteadOf: chosenModel };
}

export function speechModels(now: SpeechNow): SpeechModels {
  const speaks: SpeechModels["speaks"] = [];
  for (const lang of now.chosen.added?.length ? now.chosen.added : [DEFAULT_VOICE_LANGUAGE]) {
    const one = speaksIn(lang, now);
    const same = speaks.find((s) => s.model?.name === one.model?.name && s.model?.via === one.model?.via && s.insteadOf?.name === one.insteadOf?.name);
    if (same) same.langs.push(lang);
    else speaks.push({ langs: [lang], ...one });
  }
  return { ...listens(now), speaks };
}
