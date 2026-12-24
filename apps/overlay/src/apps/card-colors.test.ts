import { expect, test } from "bun:test";
import { CARD_COLORS, defaultColor, type ColorPref } from "@agentic/contracts";
import { tones } from "../appearance/color.js";
import { cardColors } from "./card-colors.js";

const amber = { dots: [{ h: 80, s: 0.85 }], intensity: 0.8, grain: 0.2 };
const chosen: ColorPref = { ...defaultColor(), same: false, fills: { ...defaultColor().fills, cards: amber } };

test("Engine's own card gets every colour it can read from the cards' fill, and none when nobody chose one", () => {
  expect(cardColors(defaultColor(), true)).toEqual({});
  for (const dark of [false, true]) {
    const given = cardColors(chosen, dark);
    expect(Object.keys(given).sort()).toEqual(Object.keys(CARD_COLORS).sort());
    expect(given["--color-background-inverse"]).toBe(tones(amber, { ...chosen.panel, kind: "off" }, dark)["--ds-accent"]!);
  }
});
