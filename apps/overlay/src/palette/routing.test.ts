import { describe, expect, test } from "bun:test";
import { answerInline, outcomeInline, shownInPill, type WidgetKind } from "./routing.js";

describe("answerInline", () => {
  const cases: [boolean, boolean, WidgetKind, boolean][] = [
    // viaPalette, visible, widgetKind, inline?
    [true, true, undefined, true],
    [true, false, undefined, false], // hidden while thinking → widget card, so it is seen
    [true, true, "app", false], // an MCP App owns the widget surface
    [false, true, undefined, false], // asked another way (voice) → widget
    [false, false, undefined, false],
  ];
  for (const [viaPalette, paletteVisible, widgetKind, want] of cases) {
    test(`via=${viaPalette} visible=${paletteVisible} widget=${String(widgetKind)} → ${want}`, () => {
      expect(answerInline({ viaPalette, paletteVisible, widgetKind })).toBe(want);
    });
  }
});

describe("outcomeInline", () => {
  const cases: [boolean, boolean, WidgetKind, boolean, boolean][] = [
    // viaPalette, visible, widgetKind, answeredInline, inline?
    [true, true, undefined, false, true], // error/no answer while visible → palette shows it
    [true, true, undefined, true, true],
    [true, false, undefined, true, true], // answered inline, then hidden: already recorded
    [true, false, undefined, false, false], // error while hidden → widget card
    [true, true, "text", false, false], // the widget owns a text card (hidden-path answer)
    [true, true, "picker", false, false],
    [true, true, "app", true, false],
    [false, true, undefined, false, false],
  ];
  for (const [viaPalette, paletteVisible, widgetKind, answeredInline, want] of cases) {
    test(`via=${viaPalette} visible=${paletteVisible} widget=${String(widgetKind)} answered=${answeredInline} → ${want}`, () => {
      expect(outcomeInline({ viaPalette, paletteVisible, widgetKind, answeredInline })).toBe(want);
    });
  }
});

describe("shownInPill", () => {
  const cases: [boolean, boolean, WidgetKind, boolean][] = [
    // spoken, pillVisible, widgetKind, pill only (no widget card)?
    [true, true, undefined, true], // voice turn in the pill: captions show it, no card under it
    [true, true, "loader", true],
    [true, false, undefined, false], // pill closed mid-turn → the answer goes to the card
    [false, true, undefined, false], // typed turn while the pill is up → card as before
    [true, true, "app", false], // an MCP App needs the widget surface
    [true, true, "picker", false], // so does a picker
  ];
  for (const [spoken, pillVisible, widgetKind, want] of cases) {
    test(`spoken=${spoken} pill=${pillVisible} widget=${String(widgetKind)} → ${want}`, () => {
      expect(shownInPill({ spoken, pillVisible, widgetKind })).toBe(want);
    });
  }
});
