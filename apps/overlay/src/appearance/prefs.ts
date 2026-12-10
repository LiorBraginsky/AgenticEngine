/**
 * Appearance preferences (redesign v1 Appearance): window theme and the voice pill's place and
 * style. Stored by the Engine in settings.json `appearance` (daemon settings/schema.ts); the
 * overlay keeps a local copy so the pill can be placed without a round trip.
 *
 * Shared runtime state (gate 2): the Engine's settings (GET/PUT /settings), the settings window
 * (saves the whole object, then emits EV_APPEARANCE_PREF), and the main window (reads the local
 * copy when the pill appears, writes a dragged position back to the Engine).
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

export const DEFAULT_APPEARANCE: AppearancePref = {
  theme: "system",
  pill: { position: "top-right", custom: null, style: "captions" },
};

/** Emitted by the settings window after a save, payload: AppearancePref. */
export const EV_APPEARANCE_PREF = "appearance-pref";

const STORAGE_KEY = "engine.appearance";

function pick<T extends string>(allowed: readonly T[], v: unknown, fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function fraction(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

/** Lenient: anything unknown or missing takes the default, field by field. Never throws. */
export function parseAppearance(input: unknown): AppearancePref {
  const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const p = typeof o["pill"] === "object" && o["pill"] !== null ? (o["pill"] as Record<string, unknown>) : {};
  const c = typeof p["custom"] === "object" && p["custom"] !== null ? (p["custom"] as Record<string, unknown>) : null;
  const x = c ? fraction(c["x"]) : null;
  const y = c ? fraction(c["y"]) : null;
  const custom = x !== null && y !== null ? { x, y } : null;
  let position = pick(PILL_POSITIONS, p["position"], DEFAULT_APPEARANCE.pill.position);
  if (position === "custom" && custom === null) position = DEFAULT_APPEARANCE.pill.position;
  return {
    theme: pick(THEMES, o["theme"], DEFAULT_APPEARANCE.theme),
    pill: { position, custom, style: pick(PILL_STYLES, p["style"], DEFAULT_APPEARANCE.pill.style) },
  };
}

export function getAppearance(storage: Pick<Storage, "getItem">): AppearancePref {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    return raw === null ? DEFAULT_APPEARANCE : parseAppearance(JSON.parse(raw));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function setAppearance(storage: Pick<Storage, "setItem">, pref: AppearancePref): AppearancePref {
  const clean = parseAppearance(pref);
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* storage full or blocked: the next boot uses the Engine's copy */
  }
  return clean;
}
