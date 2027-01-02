import { button, icon, pressRow, pressWith, tooltip, type TooltipPoint } from "../ui/index.js";
import { h, setting } from "./dom.js";
import { nameOf, type SettingId } from "./index-of-settings.js";

export function openButton(label: string, onClick: () => void): HTMLButtonElement {
  const open = button(label, { kind: "plain", tight: true, onClick, className: "st-open" });
  open.append(icon("next", 14));
  return open;
}

export interface OpenRowOptions {
  hint: string;
  onClick: () => void;
  says?: string;
  name?: string;
  tips?: readonly TooltipPoint[];
}

export function openRow(id: SettingId, { hint, onClick, says, name, tips = [] }: OpenRowOptions): HTMLElement {
  const title = nameOf(id);
  const aside = h("span", { className: "st-goes" }, [says === undefined ? null : h("span", { text: says }), icon("next", 14)]);
  const row = pressRow({ title, sub: hint, onClick, look: "bare", ...(name === undefined ? {} : { attrs: { name } }) });
  const line = setting(id, pressWith(row, [tips.length === 0 ? null : tooltip(h("span"), { about: title, points: tips }), aside]));
  line.dataset["tipRow"] = "";
  return line;
}
