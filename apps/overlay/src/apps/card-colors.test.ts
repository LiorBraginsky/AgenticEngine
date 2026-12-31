import { expect, test } from "bun:test";
import { CARD_COLORS, CARD_SIZES, defaultColor, type ColorPref } from "@agentic/contracts";
import { tones } from "../appearance/color.js";
import { cardColors } from "./card-colors.js";

const amber = { dots: [{ h: 80, s: 0.85 }], intensity: 0.8, grain: 0.2 };
const chosen: ColorPref = { ...defaultColor(), same: false, fills: { ...defaultColor().fills, cards: amber } };

test("Engine's own card gets the cards' colours, Graphite included, and its own red only in the dark", () => {
  for (const [color, fill] of [[chosen, amber], [defaultColor(), defaultColor().fills.cards]] as const) for (const dark of [false, true]) {
    const given = cardColors(color, dark);
    const names = Object.keys(CARD_COLORS).filter((name) => dark || name !== "--color-text-danger");
    expect(Object.keys(given).sort()).toEqual(names.sort());
    expect(given["--color-background-inverse"]).toBe(tones(fill, { ...color.panel, kind: "off" }, dark)["--ds-accent"]!);
  }
});

test("Engine's own card also gets the app's fonts, text sizes and corner, as the design system has them now", () => {
  const root = document.documentElement.style;
  const set = { "--ds-font": "Inter, sans-serif", "--ds-font-mono": "Menlo", "--ds-text-heading": "17px", "--ds-text-body": "14px", "--ds-text-small": "13px", "--ds-radius-ctl": "9px" };
  for (const [token, value] of Object.entries(set)) root.setProperty(token, value);
  try {
    const given = cardColors(defaultColor(), false);
    expect(Object.keys(CARD_SIZES).map((name) => given[name])).toEqual(Object.values(set));
  } finally {
    for (const token of Object.keys(set)) root.removeProperty(token);
  }
});
