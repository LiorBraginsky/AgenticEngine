import { voiceMode } from "@agentic/contracts";
import { formatAccelerator } from "../../hotkeys/accelerator.js";
import { h, setting, yesNo } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { DEFAULT_HOTKEYS } from "../types.js";
import { listed, listensWith, neededModels, tableLanguages } from "./choices.js";
import type { Screen } from "./live.js";
import { isReady } from "./load.js";
import { loadFor } from "./load-control.js";
import { languageName, modelOf } from "./models-text.js";

const ANY = "Speak any language. Switch whenever you like.";

export const helperIds = (s: Screen): string[] => s.models.view()?.helpers.map((x) => x.id) ?? [];

export function readyToTalk(s: Screen): boolean {
  const { hear, speak } = neededModels(s.voice, voiceMode(s.voice));
  return isReady(loadFor(s, { ids: [...hear, ...speak], helpers: helperIds(s) }));
}

function spoken(s: Screen): string {
  const mode = voiceMode(s.voice);
  if (mode === "easy" || (mode === "cloud" && s.voice.cloud?.hear !== undefined)) return ANY;
  const languages = tableLanguages(s.voice).filter((l) => modelOf(s, listensWith(s.voice, l))?.languages.includes(l) !== false);
  return languages.length === 0 ? "" : `Speak ${listed(languages.map(languageName), "or")}.${languages.length > 1 ? " Switch whenever you like." : ""}`;
}

export function stageWords(s: Screen): { title: string; sub: string } {
  if (!s.voice.enabled) return { title: "Voice is off", sub: "Turn it on to talk with Engine." };
  if (readyToTalk(s)) return { title: `Press ${formatAccelerator(s.draft.hotkeys?.voice ?? DEFAULT_HOTKEYS.voice)} and speak`, sub: spoken(s) };
  return { title: "Almost ready to talk", sub: voiceMode(s.voice) === "easy" ? "Engine needs both models below first." : "Some models below are not downloaded yet." };
}

export function stage(s: Screen): HTMLElement {
  const words = s.island(
    () => JSON.stringify(stageWords(s)),
    () => {
      const { title, sub } = stageWords(s);
      return h("div", { className: "v-stage-text" }, [h("h2", { className: "v-stage-title", text: title }), h("p", { className: "v-stage-sub", text: sub })]);
    },
  );
  const on = yesNo("voice-enabled", s.voice.enabled, (checked) => s.edit((voice) => { voice.enabled = checked; }));
  on.setAttribute("aria-label", nameOf("voice-on"));
  const top = h("div", { className: "v-stage-row", attrs: { "data-on": String(s.voice.enabled) } }, [s.orb.el, words, on]);
  const shown = (): string[] => {
    const failed = s.models.view()?.fallbacks ?? [];
    const languages = [...new Set([...tableLanguages(s.voice), ...failed.map((f) => f.lang)])];
    const named = new Set<string>();
    return languages.filter((l) => {
      const mine = failed.filter((f) => f.lang === l && !named.has(f.model));
      for (const f of mine) named.add(f.model);
      return mine.length > 0 || !failed.some((f) => f.lang === l);
    });
  };
  const troubles = s.island(() => shown().join(), () => h("div", { className: "v-troubles" }, shown().map((l) => s.fallbacks(l))));
  return setting("voice-on", h("section", { className: "v-stage", attrs: { "aria-label": nameOf("voice-on"), "data-section": "voice" } }, [top, troubles]));
}
