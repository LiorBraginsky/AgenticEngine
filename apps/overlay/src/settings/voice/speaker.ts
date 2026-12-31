import { isKeptLocal, recommendedVoice, voiceMode, type VoiceSampleQuery } from "@agentic/contracts";
import { LANGUAGE_PACKS } from "../../onboarding/language.js";
import { button } from "../../ui/index.js";
import type { VoiceLanguage, VoiceModel } from "../types.js";
import { listed, speakerId, speaksWith, tableLanguages, type VoiceSettings } from "./choices.js";
import type { Screen } from "./live.js";
import { inUse } from "./menu.js";
import { languageName } from "./models-text.js";
import { canPress, sampleWord, type SampleState } from "./player.js";

export function listenButton(s: Screen, query: VoiceSampleQuery, name: string, place: "list" | "row" = "list"): HTMLElement {
  const read = (): SampleState => s.player.state(query);
  return s.island(
    () => JSON.stringify(read()),
    () => {
      const state = read();
      return button(sampleWord(state), {
        kind: place === "row" ? "normal" : "plain",
        onClick: () => s.player.press(query),
        attrs: {
          ...(place === "list" ? { tabindex: "-1" } : {}),
          ...(canPress(state) ? {} : { "aria-disabled": "true" }),
          name: `listen ${name}`, "aria-label": `${sampleWord(state)}: ${name}`, "data-sample": state.at,
        },
      });
    },
  );
}

export const NEXT_NOTE = "You will hear a new voice from the next conversation.";

export const hasChoice = (m: VoiceModel | undefined): m is VoiceModel & { voices: NonNullable<VoiceModel["voices"]> } => (m?.voices?.length ?? 0) > 1;

export type Speaker = NonNullable<VoiceModel["voices"]>[number];

export function spokenWith(voice: VoiceSettings, model: string): VoiceLanguage[] {
  const mode = voiceMode(voice);
  const isByService = mode === "cloud" && voice.cloud?.speak !== undefined;
  return tableLanguages(voice).filter((l) => (mode === "easy" ? recommendedVoice(l) : speaksWith(voice, l)) === model && (!isByService || isKeptLocal(voice, l)));
}

export function fittingFirst(voices: readonly Speaker[], here: VoiceLanguage | undefined, spoken: readonly VoiceLanguage[]): Speaker[] {
  const groups = [(v: Speaker) => v.lang === here, (v: Speaker) => v.lang !== here && spoken.includes(v.lang), (v: Speaker) => v.lang !== here && !spoken.includes(v.lang)];
  return groups.flatMap((fits) => voices.filter(fits));
}

function noteOf(v: Speaker): { note?: string } {
  const language = LANGUAGE_PACKS[v.lang].english;
  return v.label.includes(language) ? {} : { note: language };
}

export function speakerPicker(s: Screen, model: VoiceModel, where: string, here?: VoiceLanguage): HTMLElement | null {
  if (!hasChoice(model)) return null;
  const now = speakerId(s.voice, model);
  const current = model.voices.find((v) => v.id === now);
  const spoken = spokenWith(s.voice, model.id);
  const name = `menu speaker ${where} ${model.id}`;
  return s.list({
    name,
    label: `Voices of ${model.label}`,
    size: "small",
    trigger: { text: current?.label ?? "Pick a voice", about: `Voice of ${model.label}: ${current?.label ?? "not chosen"}. Change` },
    foot: `${spoken.length > 1 ? `One voice for ${listed(spoken.map(languageName))}. ` : ""}${NEXT_NOTE}`,
    content: () => ({ groups: [{ rows: fittingFirst(model.voices, here, spoken).map((v) => ({
      id: v.id,
      label: v.label,
      ...noteOf(v),
      ...inUse(v.id === now),
      side: listenButton(s, { model: model.id, voice: v.id }, v.label),
      pick: () => s.edit((voice) => { voice.speakers = { ...voice.speakers, [model.id]: v.id }; }, name),
    })) }] }),
  });
}
