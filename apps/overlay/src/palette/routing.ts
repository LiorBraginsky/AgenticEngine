import type { RenderMode } from "../widgets/dismiss-policy.js";

export type WidgetKind = Exclude<RenderMode, "confirmation"> | undefined;

export interface TurnRoute {
  viaPalette: boolean;
  paletteVisible: boolean;
  widgetKind: WidgetKind;
}

export function answerInline(r: TurnRoute): boolean {
  return r.viaPalette && r.paletteVisible && r.widgetKind !== "app";
}

export function outcomeInline(r: TurnRoute & { answeredInline: boolean }): boolean {
  return r.viaPalette && r.widgetKind === undefined && (r.answeredInline || r.paletteVisible);
}

export function shownInPill(r: { spoken: boolean; pillVisible: boolean; widgetKind: WidgetKind }): boolean {
  return r.spoken && r.pillVisible && r.widgetKind !== "app" && r.widgetKind !== "picker";
}
