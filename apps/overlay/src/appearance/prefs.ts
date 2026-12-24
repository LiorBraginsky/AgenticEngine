import {
  MAX_COLOR_DOTS,
  MAX_HUE,
  PANEL_KINDS,
  PILL_POSITIONS,
  PILL_STYLES,
  THEMES,
  defaultColor,
  type AppearancePref,
  type ColorDot,
  type ColorPref,
  type WindowFill,
} from "@agentic/contracts";

export { PILL_POSITIONS, PILL_STYLES, THEMES } from "@agentic/contracts";
export type { AppearancePref, PillPosition, PillPref, PillStyle, Theme } from "@agentic/contracts";

export const DEFAULT_APPEARANCE: AppearancePref = {
  theme: "system",
  pill: { position: "top-right", custom: null, style: "captions" },
  color: defaultColor(),
};

export const EV_APPEARANCE_PREF = "appearance-pref";

const STORAGE_KEY = "engine.appearance";

function pick<T extends string>(allowed: readonly T[], v: unknown, fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function within(v: unknown, max: number): number | null {
  return typeof v === "number" && v >= 0 && v <= max ? v : null;
}

const fraction = (v: unknown): number | null => within(v, 1);

function parseDot(v: unknown): ColorDot | null {
  const d = record(v);
  const h = within(d["h"], MAX_HUE);
  const s = fraction(d["s"]);
  return h !== null && s !== null ? { h, s } : null;
}

function parseDots(v: unknown): ColorDot[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_COLOR_DOTS) return null;
  const dots = v.map(parseDot).filter((d) => d !== null);
  return dots.length === v.length ? dots : null;
}

function parseFill(v: unknown, fallback: WindowFill): WindowFill {
  const f = record(v);
  return {
    dots: parseDots(f["dots"]) ?? fallback.dots,
    intensity: fraction(f["intensity"]) ?? fallback.intensity,
    grain: fraction(f["grain"]) ?? fallback.grain,
  };
}

export function parseChosenFill(v: unknown): WindowFill | undefined {
  return parseDots(record(v)["dots"]) === null ? undefined : parseFill(v, defaultColor().fills.windows);
}

export function withWindowsFill(appearance: AppearancePref, windows: WindowFill): AppearancePref {
  const { color } = appearance;
  return { ...appearance, color: { ...color, fills: { ...color.fills, windows } } };
}

function parseColor(v: unknown): ColorPref {
  const c = record(v);
  const fills = record(c["fills"]);
  const panel = record(c["panel"]);
  const base = defaultColor();
  return {
    same: typeof c["same"] === "boolean" ? c["same"] : base.same,
    fills: {
      windows: parseFill(fills["windows"], base.fills.windows),
      palette: parseFill(fills["palette"], base.fills.palette),
      pill: parseFill(fills["pill"], base.fills.pill),
      cards: parseFill(fills["cards"], base.fills.cards),
    },
    panel: {
      kind: PANEL_KINDS.find((k) => k === panel["kind"]) ?? base.panel.kind,
      depth: fraction(panel["depth"]) ?? base.panel.depth,
      dot: parseDot(panel["dot"]) ?? base.panel.dot,
    },
  };
}

export function parseAppearance(input: unknown): AppearancePref {
  const o = record(input);
  const p = record(o["pill"]);
  const c = typeof p["custom"] === "object" && p["custom"] !== null ? (p["custom"] as Record<string, unknown>) : null;
  const x = c ? fraction(c["x"]) : null;
  const y = c ? fraction(c["y"]) : null;
  const custom = x !== null && y !== null ? { x, y } : null;
  let position = pick(PILL_POSITIONS, p["position"], DEFAULT_APPEARANCE.pill.position);
  if (position === "custom" && custom === null) position = DEFAULT_APPEARANCE.pill.position;
  return {
    theme: pick(THEMES, o["theme"], DEFAULT_APPEARANCE.theme),
    pill: { position, custom, style: pick(PILL_STYLES, p["style"], DEFAULT_APPEARANCE.pill.style) },
    color: parseColor(o["color"]),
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
  }
  return clean;
}
