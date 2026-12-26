import type { CARD_COLORS, CARD_SIZES, ColorPref } from "@agentic/contracts";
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

const SIZES: Record<keyof typeof CARD_SIZES, `--ds-${string}`> = {
  "--font-sans": "--ds-font",
  "--font-mono": "--ds-font-mono",
  "--font-heading-sm-size": "--ds-text-heading",
  "--font-text-md-size": "--ds-text-body",
  "--font-text-sm-size": "--ds-text-small",
  "--border-radius-sm": "--ds-radius-ctl",
};

function cardSizes(): [string, string][] {
  const page = window.getComputedStyle(document.documentElement);
  return Object.entries(SIZES).flatMap(([name, token]): [string, string][] => {
    const value = page.getPropertyValue(token).trim();
    return value === "" ? [] : [[name, value]];
  });
}

export function cardColors(color: ColorPref, dark: boolean): Record<string, string> {
  const painted = tones(fillFor(color, "cards"), { ...color.panel, kind: "off" }, dark);
  const colours = Object.entries(TOKENS).flatMap(([name, token]): [string, string][] => {
    const value = painted[token];
    return value === undefined ? [] : [[name, value]];
  });
  return Object.fromEntries([...colours, ...cardSizes()]);
}
