import type { CARD_COLORS, ColorPref } from "@agentic/contracts";
import { fillFor, tones, type FillTones } from "../appearance/color.js";

const TOKENS: Record<keyof typeof CARD_COLORS, keyof FillTones> = {
  "--color-text-primary": "--ds-text",
  "--color-text-secondary": "--ds-text-2",
  "--color-text-danger": "--ds-bad",
  "--color-text-inverse": "--ds-accent-fg",
  "--color-background-inverse": "--ds-accent",
  "--color-background-secondary": "--ds-sel",
  "--color-background-tertiary": "--ds-ctl",
};

export function cardColors(color: ColorPref, dark: boolean): Record<string, string> {
  const painted = tones(fillFor(color, "cards"), { ...color.panel, kind: "off" }, dark);
  return Object.fromEntries(Object.entries(TOKENS).flatMap(([name, token]) => {
    const value = painted[token];
    return value === undefined ? [] : [[name, value]];
  }));
}
