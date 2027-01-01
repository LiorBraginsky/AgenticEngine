import { el } from "../dom/dom.js";
import { icon } from "../icon/icon.js";

export interface PressRowOptions {
  title: Node | string;
  sub?: Node | string;
  mark?: boolean;
  lead?: Node | null;
  aside?: Node | string | null;
  look?: "line" | "bare" | "tile" | "door";
  wraps?: boolean;
  onClick?: () => void;
  className?: string;
  attrs?: Readonly<Record<string, string>>;
}

const LOOKS = { line: "", bare: "ds-press-bare", tile: "ds-press-tile", door: "ds-press-door" } as const;

function part(name: string, child: Node | string | null | undefined): HTMLElement | null {
  return child === undefined || child === null || child === "" ? null : el("span", `ds-press-${name}`, [child]);
}

export function pressWith(row: HTMLButtonElement, ends: readonly (Node | null)[], className = ""): HTMLDivElement {
  return el("div", ["ds-press-with", className].filter((c) => c !== "").join(" "), [row, ...ends]);
}

export function pressEnds(actions: readonly Node[]): HTMLSpanElement | null {
  return actions.length === 0 ? null : el("span", "ds-press-ends", [...actions]);
}

export function pressRow({ title, sub, mark = false, lead, aside, look = "line", wraps = false, onClick, className = "", attrs = {} }: PressRowOptions): HTMLButtonElement {
  const row = el("button", ["ds-press", LOOKS[look], wraps ? "ds-press-wraps" : "", className].filter((c) => c !== "").join(" "), [
    mark ? el("span", "ds-press-mark") : null,
    part("lead", lead),
    el("span", "ds-press-text", [part("title", title), part("sub", sub)]),
    part("aside", aside),
    look === "door" ? icon("next", 16) : null,
  ]);
  row.type = "button";
  for (const [name, value] of Object.entries(attrs)) row.setAttribute(name, value);
  if (onClick) row.addEventListener("click", onClick);
  return row;
}
