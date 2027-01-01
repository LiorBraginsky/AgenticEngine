import type { SpeechModel, SpeechState } from "@agentic/contracts";

export interface SpeechNow {
  name: string;
  model?: SpeechModel;
  models?: readonly SpeechModel[];
  isMixed?: true;
  problem?: string;
}

export interface SpeechJobs {
  listens: SpeechNow;
  speaks: SpeechNow;
}

export const shortName = (name: string): string => name.replace(/ \([^)]*\)$/, "");

function naming(models: readonly SpeechModel[]): (m: SpeechModel) => string {
  const full = [...new Set(models.map((m) => m.name))];
  return ({ name }) => (full.some((other) => other !== name && shortName(other) === shortName(name)) ? name : shortName(name));
}

function job(found: readonly (SpeechModel | undefined)[], lost: string): SpeechNow {
  const models = found.filter((m) => m !== undefined);
  const nameOnly = naming(models);
  const [model] = models;
  const each = [...new Map(models.map((m) => [`${m.name} ${m.via ?? ""}`, m])).values()];
  const places = new Set(models.map((m) => m.via));
  if (model === undefined) return { name: "No model right now", problem: lost };
  if (places.size === 1) return { name: [...new Set(models.map(nameOnly))].join(", "), model, models: each };
  return { name: [...new Set(models.map((m) => `${nameOnly(m)} ${m.via === undefined ? "on this Mac" : `with ${m.via}`}`))].join(", "), model, models: each, isMixed: true };
}

const both = (now: SpeechNow): SpeechJobs => ({ listens: now, speaks: now });

export function speechJobs(speech: SpeechState | undefined): SpeechJobs {
  if (speech === undefined) return both({ name: "Checking…" });
  if (speech === "off") return both({ name: "Voice is off" });
  if (speech === "failed") return both({ name: "Not working now", problem: "Voice did not start" });
  return {
    listens: job([speech.hears, ...speech.hearsAgain.map((h) => h.model)], "Engine can't hear you"),
    speaks: job(speech.speaks.map((s) => s.model), "Engine can't speak"),
  };
}
