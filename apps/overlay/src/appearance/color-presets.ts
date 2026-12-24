import type { ColorDot } from "@agentic/contracts";
import { el } from "../ui/ds.js";
import { PRESETS, isGray, swatch, type ColorPreset } from "./color.js";

export interface DotsControl {
  readonly el: HTMLElement;
  show(dots: readonly ColorDot[]): void;
}

export function presetOf(dots: readonly ColorDot[]): ColorPreset | undefined {
  if (dots.every(isGray)) return PRESETS[0];
  return PRESETS.find((preset) => preset.dots.length === dots.length && preset.dots.every((dot, n) => dot.h === dots[n]?.h && dot.s === dots[n].s));
}

export interface PresetRowOptions {
  readonly label: string;
  readonly presets?: readonly ColorPreset[];
  readonly nameOf?: (preset: ColorPreset) => string;
  onPick(dots: ColorDot[]): void;
}

export function presetRow({ label, presets = PRESETS, nameOf = ({ name }) => name, onPick }: PresetRowOptions): DotsControl {
  const circles = presets.map((preset) => {
    const circle = el("button", "wc-preset");
    circle.type = "button";
    circle.title = preset.name;
    circle.setAttribute("aria-label", nameOf(preset));
    circle.style.setProperty("--wc-fill", swatch(preset.dots));
    circle.addEventListener("click", () => onPick([...preset.dots]));
    return circle;
  });
  const row = el("div", "wc-presets", circles);
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", label);
  return {
    el: row,
    show(dots) {
      const chosen = presetOf(dots);
      circles.forEach((circle, n) => circle.setAttribute("aria-pressed", String(presets[n] === chosen)));
    },
  };
}
