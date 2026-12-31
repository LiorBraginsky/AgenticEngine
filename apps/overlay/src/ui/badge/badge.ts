import { el } from "../dom/dom.js";
import { icon, type IconName } from "../icon/icon.js";

export interface BadgeOptions {
  tone?: "quiet" | "accent";
  className?: string;
  lead?: IconName;
}

export function badge(text: string, { tone = "quiet", className = "", lead }: BadgeOptions = {}): HTMLSpanElement {
  return el("span", ["ds-badge", tone === "accent" ? "ds-badge-accent" : "", className].filter((c) => c !== "").join(" "), [lead === undefined ? null : icon(lead, 11), text]);
}
