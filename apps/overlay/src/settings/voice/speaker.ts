import type { VoiceSampleQuery } from "@agentic/contracts";
import { LANGUAGE_PACKS } from "../../onboarding/language.js";
import { icon } from "../../ui/ds.js";
import { h } from "../dom.js";
import type { VoiceModel } from "../types.js";
import { speakerId } from "./choices.js";
import type { Screen } from "./live.js";
import { isReady } from "./load.js";
import { loadFor } from "./load-control.js";
import { firstChoice, menuItem, opener, popover } from "./menu.js";
import { canPress, sampleWord, type SampleState } from "./player.js";

export function listenButton(s: Screen, query: VoiceSampleQuery, name: string, ready: () => boolean = () => true): HTMLElement {
  const read = (): SampleState => (ready() ? s.player.state(query) : { at: "problem", reason: "not_downloaded" });
  return s.island(
    () => JSON.stringify(read()),
    () => {
      const state = read();
      const b = h("button", { className: "v-listen", text: sampleWord(state), attrs: { type: "button", name: `listen ${name}`, "aria-label": `${sampleWord(state)}: ${name}`, "data-sample": state.at } });
      b.disabled = !canPress(state);
      b.addEventListener("click", () => s.player.press(query));
      return b;
    },
  );
}

export const hasChoice = (m: VoiceModel | undefined): m is VoiceModel & { voices: NonNullable<VoiceModel["voices"]> } => (m?.voices?.length ?? 0) > 1;

export function speakerPicker(s: Screen, model: VoiceModel, where: string): HTMLElement | null {
  if (!hasChoice(model)) return null;
  const key = `speaker ${where} ${model.id}`;
  const now = speakerId(s.voice, model);
  const current = model.voices.find((v) => v.id === now);
  const button = h("button", { className: "v-speaker", attrs: { type: "button", "aria-label": `Voice of ${model.label}: ${current?.label ?? "not chosen"}. Change` } }, [
    h("span", { text: current?.label ?? "Pick a voice" }),
    icon("down", 12),
  ]);
  const ready = (): boolean => isReady(loadFor(s, { ids: [model.id] }));
  const menu = (): HTMLElement => popover(s, key, `Voices of ${model.label}`, [
    h("div", { className: "v-scroll", attrs: { "data-scroll": "" } }, model.voices.map((v) => menuItem({
      id: v.id,
      title: v.label,
      note: LANGUAGE_PACKS[v.lang].english,
      on: v.id === now,
      ...(v.id === now ? { mark: "In use" } : {}),
      aside: listenButton(s, { model: model.id, voice: v.id }, v.label, ready),
      pick: () => s.edit((voice) => { voice.speakers = { ...voice.speakers, [model.id]: v.id }; }, `menu ${key}`),
    }))),
  ]);
  return opener(s, key, button, firstChoice, menu);
}
