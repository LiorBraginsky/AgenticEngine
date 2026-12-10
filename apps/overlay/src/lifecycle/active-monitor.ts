/**
 * The monitor the user is working on: the one under the mouse pointer.
 *
 * Live test 2026-12-10: windows opened on the main monitor only, because placement read
 * currentMonitor(), which is the monitor the (hidden) window happens to be on. Windows the user
 * summons (palette, pill, cards, onboarding) go to the monitor with the pointer instead.
 *
 * cursorPosition and monitorFromPoint are in Tauri's core:window:default set (no new permission).
 * Falls back to the window's own monitor, then null (callers keep their configured position).
 */
import { currentMonitor, cursorPosition, monitorFromPoint, type Monitor } from "@tauri-apps/api/window";

export async function activeMonitor(): Promise<Monitor | null> {
  try {
    const p = await cursorPosition();
    const m = await monitorFromPoint(p.x, p.y);
    if (m !== null) return m;
  } catch {
    // No pointer position (or no monitor holds it): fall back below.
  }
  try {
    return await currentMonitor();
  } catch {
    return null;
  }
}
