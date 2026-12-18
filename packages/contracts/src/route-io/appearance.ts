/**
 * Appearance in the Engine's settings (`settings.appearance`, daemon settings/schema.ts): window
 * theme and the voice pill's place and style. Pure wire types and their allowed values.
 */
export const THEMES = ["system", "light", "dark"] as const;
export const PILL_POSITIONS = ["top-right", "top-center", "top-left", "bottom-right", "bottom-center", "bottom-left", "custom"] as const;
export const PILL_STYLES = ["captions", "compact"] as const;

export type Theme = (typeof THEMES)[number];
export type PillPosition = (typeof PILL_POSITIONS)[number];
export type PillStyle = (typeof PILL_STYLES)[number];

export interface PillPref {
  position: PillPosition;
  /** Where the user dragged the pill: its top-left as fractions (0..1) of the work area. */
  custom: { x: number; y: number } | null;
  style: PillStyle;
}

export interface AppearancePref {
  theme: Theme;
  pill: PillPref;
}
