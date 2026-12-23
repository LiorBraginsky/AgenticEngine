import { background } from "./background.js";

export const DRAG_SLOP = 4;

export const NO_DRAG_SELECTOR =
  "button, a, input, select, textarea, label, iframe, pre, code, .text-reply-content, [contenteditable], [role='button'], [role='radio'], [role='slider'], [data-no-drag]";

export interface WindowMover {
  position(): Promise<{ x: number; y: number } | null>;
  moveTo(x: number, y: number): void;
  moved?(x: number, y: number): void;
}

interface Drag {
  id: number;
  sx: number;
  sy: number;
  origin?: Promise<{ x: number; y: number } | null>;
  at?: { x: number; y: number };
}

export function makeWindowDraggable(root: HTMLElement, mover: WindowMover): () => void {
  let drag: Drag | null = null;
  let frame = 0;
  const ac = new AbortController();
  const on = { signal: ac.signal };

  root.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if ((e.target as Element | null)?.closest(NO_DRAG_SELECTOR)) return;
    drag = { id: e.pointerId, sx: e.screenX, sy: e.screenY };
    try { root.setPointerCapture(e.pointerId); } catch {}
  }, on);
  root.addEventListener("pointermove", (e) => {
    const d = drag;
    if (d === null || e.pointerId !== d.id) return;
    if ((e.buttons & 1) === 0) {
      end(e);
      return;
    }
    const dx = e.screenX - d.sx;
    const dy = e.screenY - d.sy;
    if (d.origin === undefined && Math.hypot(dx, dy) < DRAG_SLOP) return;
    e.preventDefault();
    d.origin ??= mover.position().catch(() => null);
    background(d.origin.then((p) => {
      if (p === null) return;
      d.at = { x: Math.round(p.x + dx), y: Math.round(p.y + dy) };
      if (drag !== d || frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (drag === d && d.at !== undefined) mover.moveTo(d.at.x, d.at.y);
      });
    }), "lifecycle/drag-window");
  }, on);
  const end = (e: PointerEvent): void => {
    const d = drag;
    if (d === null || e.pointerId !== d.id) return;
    drag = null;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    background(d.origin?.then(() => {
      if (d.at === undefined) return;
      mover.moveTo(d.at.x, d.at.y);
      mover.moved?.(d.at.x, d.at.y);
    }), "lifecycle/drag-window");
  };
  root.addEventListener("pointerup", end, on);
  root.addEventListener("pointercancel", end, on);
  root.addEventListener("lostpointercapture", end, on);
  return () => {
    ac.abort();
    if (frame !== 0) cancelAnimationFrame(frame);
  };
}
