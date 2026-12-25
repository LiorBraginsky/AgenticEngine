export const THEMES = ["system", "light", "dark"] as const;
export const PILL_POSITIONS = ["top-right", "top-center", "top-left", "bottom-right", "bottom-center", "bottom-left", "custom"] as const;
export const PILL_STYLES = ["captions", "compact"] as const;
export const WINDOW_KINDS = ["windows", "palette", "pill", "cards"] as const;
export const PANEL_KINDS = ["off", "glass", "solid"] as const;
export const MAX_COLOR_DOTS = 3;
export const MAX_HUE = 360;

export type Theme = (typeof THEMES)[number];
export type PillPosition = (typeof PILL_POSITIONS)[number];
export type PillStyle = (typeof PILL_STYLES)[number];
export type WindowKind = (typeof WINDOW_KINDS)[number];
export type PanelKind = (typeof PANEL_KINDS)[number];

export interface PillPref {
  position: PillPosition;
  custom: { x: number; y: number } | null;
  style: PillStyle;
}

export interface ColorDot {
  h: number;
  s: number;
}

export interface WindowFill {
  dots: ColorDot[];
  intensity: number;
  grain: number;
}

export interface PanelPref {
  kind: PanelKind | null;
  depth: number;
  dot: ColorDot;
}

export interface ColorPref {
  same: boolean;
  fills: Record<WindowKind, WindowFill>;
  panel: PanelPref;
}

export interface AppearancePref {
  theme: Theme;
  pill: PillPref;
  color: ColorPref;
}

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

export const isGrayDot = (dot: ColorDot): boolean => dot.s < 0.06;
export const accentTone = (dot: ColorDot, dark: boolean): Oklch => (dark ? { l: 0.82, c: 0.12 * dot.s, h: dot.h } : { l: 0.46, c: 0.13 * dot.s, h: dot.h });
export const fillFor = (color: ColorPref, kind: WindowKind): WindowFill => color.fills[color.same ? "windows" : kind];

const graphiteDot = (): ColorDot => ({ h: 255, s: 0 });
const graphiteFill = (): WindowFill => ({ dots: [graphiteDot()], intensity: 0.8, grain: 0.2 });

export function defaultColor(): ColorPref {
  return {
    same: true,
    fills: { windows: graphiteFill(), palette: graphiteFill(), pill: graphiteFill(), cards: graphiteFill() },
    panel: { kind: null, depth: 0.5, dot: graphiteDot() },
  };
}
