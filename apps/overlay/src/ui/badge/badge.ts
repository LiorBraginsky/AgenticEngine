import { el } from "../dom/dom.js";

export interface BadgeOptions {
  tone?: "quiet" | "accent";
  className?: string;
}

export function badge(text: string, { tone = "quiet", className = "" }: BadgeOptions = {}): HTMLSpanElement {
  return el("span", ["ds-badge", tone === "accent" ? "ds-badge-accent" : "", className].filter((c) => c !== "").join(" "), [text]);
}
