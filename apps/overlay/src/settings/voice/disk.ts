import { button } from "../../ui/index.js";
import { field, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import type { Screen } from "./live.js";
import type { VoiceModelsView } from "../types.js";
import { keptModels, listed, type VoiceSettings } from "./choices.js";
import { loadControl, refusalOf } from "./load-control.js";
import { labelOf, shortLabel } from "./models-text.js";

export function modelsProblem(s: Screen, rows: () => readonly string[] = () => []): HTMLElement {
  const read = (): string => (rows().some((id) => s.models.failed(id) === s.models.note()) ? "" : s.models.note());
  return s.island(read, () => {
    const p = h("p", { className: "error v-problem", attrs: { role: "status", "data-note": "voice-problem" }, text: read() });
    p.hidden = read() === "";
    return p;
  });
}

export function unusedModels(view: VoiceModelsView | null, voice: VoiceSettings): string[] {
  if (view === null) return [];
  const used = [...keptModels(voice), ...view.inUse];
  return view.models.filter((m) => view.states[m.id]?.state === "installed" && !used.includes(m.id)).map((m) => m.id);
}

export function unused(s: Screen): HTMLElement {
  const ids = (): string[] => unusedModels(s.models.view(), s.voice);
  return s.island(
    () => ids().join(),
    () => {
      const now = ids();
      const what = listed(now.map((id) => labelOf(s, id)));
      const row = setting("voice-unused", field(nameOf("voice-unused"), loadControl(s, { key: "unused", look: "row", what, ids: now }), now.length === 1 ? shortLabel(s, now[0]!) : `${now.length} models`, false, [{ title: what, text: `Nothing you chose uses ${now.length === 1 ? "it" : "them"}.` }]));
      row.append(...now.map((id) => refusalOf(s, id, `${labelOf(s, id)}: `)));
      row.hidden = now.length === 0;
      return row;
    },
  );
}

export function disk(s: Screen): HTMLElement {
  const all = button(nameOf("voice-models"), { onClick: () => s.openLibrary(), attrs: { name: "all-voice-models", "data-item": "get-voice" } });
  return setting("voice-models", h("div", { className: "v-disk" }, [all]));
}
