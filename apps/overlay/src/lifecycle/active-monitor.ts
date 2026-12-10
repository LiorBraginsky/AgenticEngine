/**
 * The monitor the user is working on: the one under the mouse pointer.
 *
 * Placement used to read currentMonitor(), the monitor the (hidden) window happens to be on, so
 * windows the user summons (palette, pill, cards, onboarding) always opened on the main monitor.
 *
 * Units (tao 0.38 on macOS): cursorPosition() is in points × the PRIMARY monitor's scale factor,
 * while each monitor's position and size are its points × ITS OWN scale factor. monitorFromPoint
 * compares raw points, so feeding it the cursor misses on Retina. So the match is done here in
 * points: the cursor ÷ the primary scale, each monitor ÷ its own scale. The same rule is in
 * lib.rs (center_on_pointer_monitor).
 *
 * cursorPosition, primaryMonitor and availableMonitors are in Tauri's core:window:default set.
 * Falls back to the window's own monitor, then null (callers keep their configured position).
 */
import { availableMonitors, currentMonitor, cursorPosition, primaryMonitor, type Monitor } from "@tauri-apps/api/window";

interface MonitorRect {
  scaleFactor: number;
  position: { x: number; y: number };
  size: { width: number; height: number };
}

/** The monitor holding the cursor, matched in points (see above); undefined if none does. Pure. */
export function monitorAtCursor<M extends MonitorRect>(cursor: { x: number; y: number }, primaryScale: number, monitors: readonly M[]): M | undefined {
  const ps = primaryScale > 0 ? primaryScale : 1;
  const cx = cursor.x / ps;
  const cy = cursor.y / ps;
  return monitors.find((m) => {
    const s = m.scaleFactor > 0 ? m.scaleFactor : 1;
    const x = m.position.x / s;
    const y = m.position.y / s;
    return cx >= x && cx < x + m.size.width / s && cy >= y && cy < y + m.size.height / s;
  });
}

export async function activeMonitor(): Promise<Monitor | null> {
  try {
    const [cursor, primary, all] = await Promise.all([cursorPosition(), primaryMonitor(), availableMonitors()]);
    const m = monitorAtCursor(cursor, primary?.scaleFactor ?? 1, all);
    if (m !== undefined) return m;
  } catch {
    // No pointer position or monitor list: fall back below.
  }
  try {
    return await currentMonitor();
  } catch {
    return null;
  }
}
