import { h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import type { Screen } from "./live.js";
import { diskText } from "./load.js";

export const diskLine = (s: Screen): HTMLElement =>
  s.island(() => diskText(s.models.view()), () => h("p", { className: "hint v-disk-text", attrs: { "data-note": "disk" }, text: diskText(s.models.view()) }));

export function modelsProblem(s: Screen): HTMLElement {
  return s.island(() => s.models.note(), () => {
    const p = h("p", { className: "error v-problem", attrs: { role: "status", "data-note": "voice-problem" }, text: s.models.note() });
    p.hidden = s.models.note() === "";
    return p;
  });
}

export function disk(s: Screen): HTMLElement {
  const all = h("button", { className: "secondary", text: nameOf("voice-models"), attrs: { type: "button", name: "all-voice-models" } });
  all.addEventListener("click", () => s.openLibrary());
  return setting("voice-models", h("div", { className: "v-disk" }, [diskLine(s), all]));
}
