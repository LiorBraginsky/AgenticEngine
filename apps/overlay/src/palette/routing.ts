/**
 * Where a turn's answer shows: inline in the palette or in the widget card.
 *
 * A turn asked from the palette (`viaPalette`) answers inline while the palette is still on
 * screen. If it was hidden meanwhile (Esc, blur, hotkey), the answer goes to the widget card
 * so it is seen. MCP Apps and pickers always use the widget: they need its surface.
 */
import type { RenderMode } from "../widgets/dismiss-policy.js";

export type WidgetKind = Exclude<RenderMode, "confirmation"> | undefined;

export interface TurnRoute {
  /** The question was asked from the palette. */
  viaPalette: boolean;
  /** The palette is on screen now. */
  paletteVisible: boolean;
  /** What the widget window currently shows for this turn. */
  widgetKind: WidgetKind;
}

/** A text answer: inline in the palette, or (false) in the widget card. */
export function answerInline(r: TurnRoute): boolean {
  return r.viaPalette && r.paletteVisible && r.widgetKind !== "app";
}

/**
 * The end of a turn (done, error or no answer): true when the palette shows the outcome and
 * the widget needs nothing. False hands the outcome to the widget card.
 */
export function outcomeInline(r: TurnRoute & { answeredInline: boolean }): boolean {
  return r.viaPalette && r.widgetKind === undefined && (r.answeredInline || r.paletteVisible);
}

/**
 * A spoken turn while the quick-voice pill is on screen: the pill is the one surface (redesign
 * v1, variant B). Its captions show what was heard, what Engine does and the answer as it is
 * spoken, so the widget shows no thinking card and no answer card (they duplicated the pill and
 * stacked under it, live test 2026-12-11). Pickers and MCP Apps still need the widget's surface;
 * errors still get the widget's status card. Checked when each card would show, so a pill closed
 * mid-turn hands the answer back to the widget card.
 */
export function shownInPill(r: { spoken: boolean; pillVisible: boolean; widgetKind: WidgetKind }): boolean {
  return r.spoken && r.pillVisible && r.widgetKind !== "app" && r.widgetKind !== "picker";
}
