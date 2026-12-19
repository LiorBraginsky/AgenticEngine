/**
 * The order models are offered in (owner 2026-12-19): the ones that fit the languages the user
 * already has come first, so a model tuned for an added language is easy to find. Ranking only:
 * nothing here switches a model. Pure, no DOM.
 *
 * The catalogue says what a model is tuned for (`tunedFor`) and which languages it handles; no
 * language is treated specially here.
 */
import type { VoiceLanguage, VoiceModel } from "../settings/types.js";

export type RowKey = "stt" | VoiceLanguage;

/** How many of the user's languages a model was tuned for. */
export function tunedCount(m: VoiceModel, languages: readonly VoiceLanguage[]): number {
  return (m.tunedFor ?? []).filter((l) => languages.includes(l)).length;
}

/** A voice made for exactly this language. */
export const madeFor = (m: VoiceModel, lang: VoiceLanguage): boolean => m.languages.length === 1 && m.languages[0] === lang;

/** Sorts by the scores, highest first; the catalogue's own order breaks ties. */
function byScores(models: readonly VoiceModel[], scores: (m: VoiceModel) => number[]): VoiceModel[] {
  return models
    .map((m, i) => ({ m, i, s: scores(m) }))
    .sort((a, b) => {
      for (let k = 0; k < a.s.length; k++) {
        const d = (b.s[k] ?? 0) - (a.s[k] ?? 0);
        if (d !== 0) return d;
      }
      return a.i - b.i;
    })
    .map((x) => x.m);
}

/**
 * The models a row can use, best fit first.
 * Listening: tuned for more of the user's languages, then handling all of them, then the default.
 * A voice: the ones that speak that language; made for it first, then the default.
 */
export function rankFor(models: readonly VoiceModel[], key: RowKey, languages: readonly VoiceLanguage[]): VoiceModel[] {
  if (key === "stt") {
    return byScores(models.filter((m) => m.stage === "stt"), (m) => [
      tunedCount(m, languages),
      languages.every((l) => m.languages.includes(l)) ? 1 : 0,
      m.isDefault ? 1 : 0,
    ]);
  }
  return byScores(models.filter((m) => m.stage === "tts" && m.languages.includes(key)), (m) => [madeFor(m, key) ? 1 : 0, m.isDefault ? 1 : 0]);
}

/** The short list a row's menu shows: the best `n`, always with the model in use among them. */
export function suggestions(ranked: readonly VoiceModel[], current: string, n = 3): VoiceModel[] {
  const top = ranked.slice(0, n);
  const used = ranked.find((m) => m.id === current);
  if (used !== undefined && !top.includes(used)) top[top.length - 1] = used;
  return top;
}

/**
 * A listening model tuned for more of the user's languages than the one in use, when there is
 * one: offered once a language is added, never switched to.
 */
export function betterListening(models: readonly VoiceModel[], languages: readonly VoiceLanguage[], current: string): VoiceModel | undefined {
  const best = rankFor(models, "stt", languages)[0];
  if (best === undefined || best.id === current) return undefined;
  const used = models.find((m) => m.id === current);
  return tunedCount(best, languages) > (used === undefined ? 0 : tunedCount(used, languages)) ? best : undefined;
}
