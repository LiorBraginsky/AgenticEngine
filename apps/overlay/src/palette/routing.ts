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
