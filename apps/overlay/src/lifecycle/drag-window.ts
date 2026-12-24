import { pointerYReader } from "./active-monitor.js";
import { background } from "./background.js";

export const DRAG_SLOP = 4;

export const NO_DRAG_SELECTOR =
  "button, a, input, select, textarea, label, iframe, pre, code, .text-reply-content, [contenteditable], [role='button'], [role='radio'], [role='slider'], [data-no-drag]";

function draggableFrom(target: Element | null): boolean {
  if (target?.matches("input[data-drag-empty]") === true) return (target as HTMLInputElement).value === "";
  return !target?.closest(NO_DRAG_SELECTOR);
}

export interface WindowMover {
  position(): Promise<{ x: number; y: number } | null>;
  moveTo(x: number, y: number): void;
  moved?(x: number, y: number): void;
}

interface Drag {
  id: number;
  sx: number;
  sy: number;
  readY: () => Promise<number | null>;
  startY: Promise<number | null>;
  origin?: Promise<{ x: number; y: number } | null>;
  asked: number;
  placed: number;
  last?: Promise<void>;
  at?: { x: number; y: number };
}

export function makeWindowDraggable(root: HTMLElement, mover: WindowMover, pointerY = pointerYReader): () => void {
  let drag: Drag | null = null;
  let frame = 0;
  const ac = new AbortController();
  const on = { signal: ac.signal };

  root.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (!draggableFrom(e.target as Element | null)) return;
    const readY = pointerY();
    drag = { id: e.pointerId, sx: e.screenX, sy: e.screenY, readY, startY: readY(), asked: 0, placed: 0 };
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
    const nth = ++d.asked;
    d.last = Promise.all([d.origin, d.startY, d.readY()]).then(([p, from, to]) => {
      if (p === null || nth < d.placed) return;
      d.placed = nth;
      d.at = { x: Math.round(p.x + dx), y: Math.round(p.y + (from !== null && to !== null ? to - from : dy)) };
      if (drag !== d || frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (drag === d && d.at !== undefined) mover.moveTo(d.at.x, d.at.y);
      });
    });
    background(d.last, "lifecycle/drag-window");
  }, on);
  const end = (e: PointerEvent): void => {
    const d = drag;
    if (d === null || e.pointerId !== d.id) return;
    drag = null;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    background(d.last?.then(() => {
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
