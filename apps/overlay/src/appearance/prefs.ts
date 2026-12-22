import { PILL_POSITIONS, PILL_STYLES, THEMES, type AppearancePref } from "@agentic/contracts";

export { PILL_POSITIONS, PILL_STYLES, THEMES } from "@agentic/contracts";
export type { AppearancePref, PillPosition, PillPref, PillStyle, Theme } from "@agentic/contracts";

export const DEFAULT_APPEARANCE: AppearancePref = {
  theme: "system",
  pill: { position: "top-right", custom: null, style: "captions" },
};

export const EV_APPEARANCE_PREF = "appearance-pref";

const STORAGE_KEY = "engine.appearance";

function pick<T extends string>(allowed: readonly T[], v: unknown, fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function fraction(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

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
  }
  return clean;
}
