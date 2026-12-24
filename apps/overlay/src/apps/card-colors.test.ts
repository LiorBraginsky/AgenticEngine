import { expect, test } from "bun:test";
import { CARD_COLORS, defaultColor, type ColorPref } from "@agentic/contracts";
import { tones } from "../appearance/color.js";
import { cardColors } from "./card-colors.js";

const amber = { dots: [{ h: 80, s: 0.85 }], intensity: 0.8, grain: 0.2 };
const chosen: ColorPref = { ...defaultColor(), same: false, fills: { ...defaultColor().fills, cards: amber } };

test("Engine's own card gets the cards' colours, its own red only in the dark, and none when nobody chose one", () => {
  expect(cardColors(defaultColor(), true)).toEqual({});
  for (const dark of [false, true]) {
    const given = cardColors(chosen, dark);
    const names = Object.keys(CARD_COLORS).filter((name) => dark || name !== "--color-text-danger");
    expect(Object.keys(given).sort()).toEqual(names.sort());
    expect(given["--color-background-inverse"]).toBe(tones(amber, { ...chosen.panel, kind: "off" }, dark)["--ds-accent"]!);
  }
});
