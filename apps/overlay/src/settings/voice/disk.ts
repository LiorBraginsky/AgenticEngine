import { voiceMode } from "@agentic/contracts";
import { field, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import type { Screen } from "./live.js";
import type { VoiceModelsView } from "../types.js";
import { listed, neededModels, type VoiceSettings } from "./choices.js";
import { diskText } from "./load.js";
import { loadControl } from "./load-control.js";
import { labelOf } from "./models-text.js";

export const diskLine = (s: Screen): HTMLElement =>
  s.island(() => diskText(s.models.view()), () => h("p", { className: "hint v-disk-text", attrs: { "data-note": "disk" }, text: diskText(s.models.view()) }));

export function modelsProblem(s: Screen): HTMLElement {
  return s.island(() => s.models.note(), () => {
    const p = h("p", { className: "error v-problem", attrs: { role: "status", "data-note": "voice-problem" }, text: s.models.note() });
    p.hidden = s.models.note() === "";
    return p;
  });
}

export function unusedModels(view: VoiceModelsView | null, voice: VoiceSettings): string[] {
  if (view === null) return [];
  const mode = voiceMode(voice);
  const { hear, speak } = neededModels(voice, mode === "cloud" ? "manual" : mode);
  return view.models.filter((m) => view.states[m.id]?.state === "installed" && ![...hear, ...speak].includes(m.id)).map((m) => m.id);
}

export function unused(s: Screen): HTMLElement {
  const ids = (): string[] => unusedModels(s.models.view(), s.voice);
  return s.island(
    () => ids().join(),
    () => {
      const now = ids();
      const what = listed(now.map((id) => labelOf(s, id)));
      const row = setting("voice-unused", field(nameOf("voice-unused"), loadControl(s, { key: "unused", look: "row", what, ids: now }), `${what}. Nothing you chose uses ${now.length === 1 ? "it" : "them"}.`));
      row.hidden = now.length === 0;
      return row;
    },
  );
}

export function disk(s: Screen): HTMLElement {
  const all = h("button", { className: "secondary", text: nameOf("voice-models"), attrs: { type: "button", name: "all-voice-models" } });
  all.addEventListener("click", () => s.openLibrary());
  return setting("voice-models", h("div", { className: "v-disk" }, [diskLine(s), all]));
}
