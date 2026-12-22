import { availableMonitors, currentMonitor, cursorPosition, primaryMonitor, type Monitor } from "@tauri-apps/api/window";

interface MonitorRect {
  scaleFactor: number;
  position: { x: number; y: number };
  size: { width: number; height: number };
}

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
  }
  try {
    return await currentMonitor();
  } catch {
    return null;
  }
}
