export const THEMES = ["system", "light", "dark"] as const;
export const PILL_POSITIONS = ["top-right", "top-center", "top-left", "bottom-right", "bottom-center", "bottom-left", "custom"] as const;
export const PILL_STYLES = ["captions", "compact"] as const;

export type Theme = (typeof THEMES)[number];
export type PillPosition = (typeof PILL_POSITIONS)[number];
export type PillStyle = (typeof PILL_STYLES)[number];

export interface PillPref {
  position: PillPosition;
  custom: { x: number; y: number } | null;
  style: PillStyle;
}

export interface AppearancePref {
  theme: Theme;
  pill: PillPref;
}
