import { DEFAULT_STT, hearsFirst, voiceMode, type VoiceModel } from "@agentic/contracts";
import type { VoiceLanguage } from "../types.js";
import { keptModels, languagesOf, listed, neededModels, type VoiceSettings } from "./choices.js";
import { languageName } from "./models-text.js";

const AGAIN = "until you download it again.";

export function whatStops(voice: VoiceSettings, models: readonly VoiceModel[], ids: readonly string[]): string {
  const mode = voiceMode(voice);
  const { hear, speak } = neededModels(voice, mode);
  const gone = models.filter((m) => ids.includes(m.id));
  const namesFor = (stage: VoiceModel["stage"], needed: readonly string[]): string => {
    const langs = new Set<VoiceLanguage>(gone.filter((m) => m.stage === stage && needed.includes(m.id)).flatMap((m) => languagesOf(voice, m)));
    return listed([...langs].map(languageName));
  };
  const first = mode === "easy" ? DEFAULT_STT : hearsFirst(voice);
  const [heard, spoken] = [namesFor("stt", hear), namesFor("tts", speak)];
  const stops = [
    hear.includes(first) && ids.includes(first) ? `Engine will not hear you ${AGAIN}` : heard === "" ? "" : `You chose it to hear ${heard}.`,
    spoken === "" ? "" : `The macOS voice will speak ${spoken} ${AGAIN}`,
  ].filter((t) => t !== "");
  if (stops.length > 0) return stops.join(" ");
  return keptModels(voice).some((id) => ids.includes(id)) ? "Nothing uses it now, but it is your choice in Manual." : `Nothing you chose uses ${ids.length === 1 ? "it" : "them"}.`;
}
