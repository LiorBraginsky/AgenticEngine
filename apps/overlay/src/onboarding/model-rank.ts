import type { VoiceLanguage, VoiceModel } from "../settings/types.js";

export type RowKey = "stt" | VoiceLanguage;

export function tunedCount(m: VoiceModel, languages: readonly VoiceLanguage[]): number {
  return (m.tunedFor ?? []).filter((l) => languages.includes(l)).length;
}

export const isForOthers = (m: VoiceModel, languages: readonly VoiceLanguage[]): boolean => m.fineTune === true && tunedCount(m, languages) === 0;

export const madeFor = (m: VoiceModel, lang: VoiceLanguage): boolean =>
  (m.languages.length === 1 && m.languages[0] === lang) || (m.tunedFor ?? []).includes(lang);

export const unheard = (m: VoiceModel, languages: readonly VoiceLanguage[]): VoiceLanguage[] => languages.filter((l) => !m.languages.includes(l));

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

export function rankFor(models: readonly VoiceModel[], key: RowKey, languages: readonly VoiceLanguage[]): VoiceModel[] {
  if (key === "stt") {
    return byScores(models.filter((m) => m.stage === "stt"), (m) => [
      -unheard(m, languages).length,
      tunedCount(m, languages),
      isForOthers(m, languages) ? 0 : 1,
      m.isDefault ? 1 : 0,
    ]);
  }
  return byScores(models.filter((m) => m.stage === "tts" && m.languages.includes(key)), (m) => [madeFor(m, key) ? 1 : 0, m.isDefault ? 1 : 0]);
}

export function offered(ranked: readonly VoiceModel[], languages: readonly VoiceLanguage[], current: string): VoiceModel[] {
  return ranked.filter((m) => m.id === current || !isForOthers(m, languages));
}

export function suggestions(ranked: readonly VoiceModel[], current: string, n = 3): VoiceModel[] {
  const top = ranked.slice(0, n);
  const used = ranked.find((m) => m.id === current);
  if (used !== undefined && !top.includes(used)) top[top.length - 1] = used;
  return top;
}

export function betterListening(models: readonly VoiceModel[], languages: readonly VoiceLanguage[], current: string): VoiceModel | undefined {
  const best = rankFor(models, "stt", languages)[0];
  if (best === undefined || best.id === current) return undefined;
  const used = models.find((m) => m.id === current);
  if (used === undefined) return tunedCount(best, languages) > 0 ? best : undefined;
  const hearsMore = unheard(used, languages).length - unheard(best, languages).length;
  return hearsMore > 0 || (hearsMore === 0 && tunedCount(best, languages) > tunedCount(used, languages)) ? best : undefined;
}
