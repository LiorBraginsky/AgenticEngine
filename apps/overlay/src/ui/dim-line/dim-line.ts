import { button, el, freeText } from "../ds.js";

export interface DimLine {
  el: HTMLElement;
  set(text: string): void;
}

export function dimLine(action: string, onAction: () => void): DimLine {
  const words = freeText(el("span"));
  const act = button(action, { kind: "plain", onClick: onAction });
  return {
    el: el("div", "ds-dim", [words, act]),
    set(text) {
      words.textContent = text;
      act.setAttribute("aria-label", `${action}: ${text}`);
    },
  };
}
