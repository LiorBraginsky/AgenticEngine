import { describe, expect, test } from "bun:test";
import { answerInline, outcomeInline, shownInPill, type WidgetKind } from "./routing.js";

describe("answerInline", () => {
  const cases: [boolean, boolean, WidgetKind, boolean][] = [
    [true, true, undefined, true],
    [true, false, undefined, false],
    [true, true, "app", false],
    [false, true, undefined, false],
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
    [true, true, undefined, false, true],
    [true, true, undefined, true, true],
    [true, false, undefined, true, true],
    [true, false, undefined, false, false],
    [true, true, "text", false, false],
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
    [true, true, undefined, true],
    [true, true, "loader", true],
    [true, false, undefined, false],
    [false, true, undefined, false],
    [true, true, "app", false],
    [true, true, "picker", false],
  ];
  for (const [spoken, pillVisible, widgetKind, want] of cases) {
    test(`spoken=${spoken} pill=${pillVisible} widget=${String(widgetKind)} → ${want}`, () => {
      expect(shownInPill({ spoken, pillVisible, widgetKind })).toBe(want);
    });
  }
});
