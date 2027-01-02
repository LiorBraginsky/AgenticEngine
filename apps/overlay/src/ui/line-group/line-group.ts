import { el } from "../dom/dom.js";

export interface LineGroupOptions {
  title: string;
  sub?: string;
  control?: Node;
}

export function boxLine(label: string, control: Node, attrs: Readonly<Record<string, string>> = {}): HTMLElement {
  const line = el("div", "ds-line", [el("span", "ds-line-label", [label]), control]);
  for (const [name, value] of Object.entries(attrs)) line.setAttribute(name, value);
  return line;
}

export function lineGroup({ title, sub = "", control }: LineGroupOptions, lines: readonly HTMLElement[]): HTMLElement {
  const words = el("div", "ds-line-words", [el("h2", "ds-line-title", [title]), sub === "" ? null : el("p", "ds-line-sub", [sub])]);
  return el("section", "ds-line-group", [el("div", "ds-line-head", [words, control]), el("div", "ds-line-box", [...lines])]);
}
