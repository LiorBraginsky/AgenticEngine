/**
 * Where the voice pill goes and how big it is (Appearance: position and style). Pure geometry in
 * logical px, so it is tested without Tauri. The pill is configured apart from the palette.
 */
import type { PillPref, PillStyle } from "../appearance/prefs.js";
import { PILL_HEIGHT, PILL_MARGIN, PILL_WIDTH, type MonitorLike } from "./quick-voice.js";

/** Compact style: the orb row (32) and one line of text (20) instead of two, same padding. */
export const PILL_COMPACT_HEIGHT = 86;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

function workArea(m: MonitorLike): Area {
  const sf = m.scaleFactor > 0 ? m.scaleFactor : 1;
  return {
    left: m.workArea.position.x / sf,
    top: m.workArea.position.y / sf,
    width: m.workArea.size.width / sf,
    height: m.workArea.size.height / sf,
  };
}

export function pillSize(style: PillStyle): { width: number; height: number } {
  return { width: PILL_WIDTH, height: style === "compact" ? PILL_COMPACT_HEIGHT : PILL_HEIGHT };
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** The pill's rectangle on this monitor. A custom place is kept fully on screen. */
export function pillRect(m: MonitorLike, pill: PillPref): Rect {
  return placeRect(m, pill, pillSize(pill.style));
}

/** A voice surface of this size at the place chosen in Appearance. A custom place is kept on screen. */
export function placeRect(m: MonitorLike, pill: PillPref, size: { width: number; height: number }): Rect {
  const a = workArea(m);
  const { width, height } = size;
  const left = a.left + PILL_MARGIN;
  const right = a.left + a.width - width - PILL_MARGIN;
  const center = a.left + (a.width - width) / 2;
  const top = a.top + PILL_MARGIN;
  const bottom = a.top + a.height - height - PILL_MARGIN;
  let x: number;
  let y: number;
  switch (pill.position) {
    case "top-left": [x, y] = [left, top]; break;
    case "top-center": [x, y] = [center, top]; break;
    case "bottom-right": [x, y] = [right, bottom]; break;
    case "bottom-center": [x, y] = [center, bottom]; break;
    case "bottom-left": [x, y] = [left, bottom]; break;
    case "custom": {
      const c = pill.custom ?? { x: 1, y: 0 };
      x = a.left + clamp01(c.x) * Math.max(0, a.width - width);
      y = a.top + clamp01(c.y) * Math.max(0, a.height - height);
      break;
    }
    default: [x, y] = [right, top];
  }
  return { x: Math.round(x), y: Math.round(y), width, height };
}

/** A dragged pill's top-left as fractions of where it can go on this monitor (inverse of pillRect). */
export function customFromPoint(m: MonitorLike, style: PillStyle, x: number, y: number): { x: number; y: number } {
  return customFromPointFor(m, pillSize(style), x, y);
}

/** The same for a voice surface of any size (inverse of placeRect). */
export function customFromPointFor(
  m: MonitorLike,
  size: { width: number; height: number },
  x: number,
  y: number,
): { x: number; y: number } {
  const a = workArea(m);
  const { width, height } = size;
  const fx = a.width > width ? (x - a.left) / (a.width - width) : 0;
  const fy = a.height > height ? (y - a.top) / (a.height - height) : 0;
  // Three decimals: enough on any screen, and a tidy settings file.
  return { x: Math.round(clamp01(fx) * 1000) / 1000, y: Math.round(clamp01(fy) * 1000) / 1000 };
}

/**
 * Where a widget card goes while the pill is up: under the pill when the pill sits in the top
 * right (where cards appear), else undefined (the card keeps its usual place).
 */
export function widgetTopFor(m: MonitorLike, pill: PillPref): number | undefined {
  return widgetTopUnder(m, pillRect(m, pill));
}

/** The same for a voice surface at this rectangle. */
export function widgetTopUnder(m: MonitorLike, r: Rect): number | undefined {
  const a = workArea(m);
  const inTopRight = r.y < a.top + a.height / 2 && r.x + r.width > a.left + a.width - 420;
  return inTopRight ? r.y + r.height + 8 : undefined;
}
