/** Pill geometry: the six points, a dragged place kept on screen, compact size, card placement. */
import { test, expect } from "bun:test";
import { DEFAULT_APPEARANCE, type PillPref } from "../appearance/prefs.js";
import { customFromPoint, pillRect, pillSize, PILL_COMPACT_HEIGHT, widgetTopFor } from "./pill-place.js";
import { PILL_HEIGHT, PILL_MARGIN, PILL_WIDTH, pillPosition } from "./quick-voice.js";

// A 1440×900 logical screen at 2×, menu bar 25 px (outside the work area).
const m = { scaleFactor: 2, workArea: { position: { x: 0, y: 50 }, size: { width: 2880, height: 1750 } } };
const pill = (p: Partial<PillPref>): PillPref => ({ ...DEFAULT_APPEARANCE.pill, ...p });

test("default is the top-right corner, the same place as before this setting", () => {
  const r = pillRect(m, DEFAULT_APPEARANCE.pill);
  expect({ x: r.x, y: r.y }).toEqual(pillPosition(m));
  expect([r.width, r.height]).toEqual([PILL_WIDTH, PILL_HEIGHT]);
});

test("the six points sit inside the work area with the margin", () => {
  const top = 25 + PILL_MARGIN;
  const bottom = 25 + 875 - PILL_HEIGHT - PILL_MARGIN;
  const left = PILL_MARGIN;
  const right = 1440 - PILL_WIDTH - PILL_MARGIN;
  const center = (1440 - PILL_WIDTH) / 2;
  const at = (position: PillPref["position"]) => { const r = pillRect(m, pill({ position })); return [r.x, r.y]; };
  expect(at("top-right")).toEqual([right, top]);
  expect(at("top-center")).toEqual([center, top]);
  expect(at("top-left")).toEqual([left, top]);
  expect(at("bottom-right")).toEqual([right, bottom]);
  expect(at("bottom-center")).toEqual([center, bottom]);
  expect(at("bottom-left")).toEqual([left, bottom]);
});

test("a dragged place round-trips through fractions and never leaves the screen", () => {
  const custom = customFromPoint(m, "captions", 300, 400);
  const r = pillRect(m, pill({ position: "custom", custom }));
  expect(Math.abs(r.x - 300)).toBeLessThanOrEqual(2);
  expect(Math.abs(r.y - 400)).toBeLessThanOrEqual(2);
  // Dragged past the edge: clamped to the screen.
  const off = pillRect(m, pill({ position: "custom", custom: customFromPoint(m, "captions", 5000, -300) }));
  expect(off.x).toBe(1440 - PILL_WIDTH);
  expect(off.y).toBe(25);
});

test("the compact style is one text line shorter", () => {
  expect(pillSize("compact")).toEqual({ width: PILL_WIDTH, height: PILL_COMPACT_HEIGHT });
  expect(pillRect(m, pill({ style: "compact", position: "bottom-left" })).y).toBe(25 + 875 - PILL_COMPACT_HEIGHT - PILL_MARGIN);
});

test("a card goes under the pill only while the pill is in the top right", () => {
  expect(widgetTopFor(m, DEFAULT_APPEARANCE.pill)).toBe(25 + PILL_MARGIN + PILL_HEIGHT + 8);
  expect(widgetTopFor(m, pill({ position: "bottom-left" }))).toBeUndefined();
  expect(widgetTopFor(m, pill({ position: "top-left" }))).toBeUndefined();
});
