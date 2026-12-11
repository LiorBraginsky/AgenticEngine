/**
 * Drag a frameless window by its background.
 *
 * The window is moved with setPosition, already allowed for the main and widget windows, the same
 * way the voice pill is dragged (quick-voice-mount.ts), so no Tauri permission is widened.
 * A press on a control (buttons, fields, links, an app's iframe) or on answer text is left alone, and a press that
 * moves less than DRAG_SLOP stays a click.
 * DOM-only: the window is reached through `WindowMover`, so tests drive it without Tauri.
 */

export const DRAG_SLOP = 4;

/** Presses on these never start a drag (controls, and answer text, which stays selectable). */
export const NO_DRAG_SELECTOR =
  "button, a, input, select, textarea, label, iframe, pre, code, .text-reply-content, [contenteditable], [role='button'], [role='radio'], [role='slider'], [data-no-drag]";

export interface WindowMover {
  /** The window's top-left in logical pixels now (null: unknown, so no drag). */
  position(): Promise<{ x: number; y: number } | null>;
  /** Move the window's top-left (logical pixels). Called at most once per animation frame. */
  moveTo(x: number, y: number): void;
  /** The drag ended with the window moved; `x, y` is where it was left. */
  moved?(x: number, y: number): void;
}

interface Drag {
  id: number;
  sx: number;
  sy: number;
  /** The window's position when the drag passed the slop (fetched once, only for real drags). */
  origin?: Promise<{ x: number; y: number } | null>;
  at?: { x: number; y: number };
}

/** Make presses on `root`'s background drag the window. Returns a function that detaches it. */
export function makeWindowDraggable(root: HTMLElement, mover: WindowMover): () => void {
  let drag: Drag | null = null;
  let frame = 0;
  const ac = new AbortController();
  const on = { signal: ac.signal };

  root.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if ((e.target as Element | null)?.closest(NO_DRAG_SELECTOR)) return;
    drag = { id: e.pointerId, sx: e.screenX, sy: e.screenY };
    try { root.setPointerCapture(e.pointerId); } catch { /* not capturable: moves still arrive while over the window */ }
  }, on);
  root.addEventListener("pointermove", (e) => {
    const d = drag;
    if (d === null || e.pointerId !== d.id) return;
    // The button came up where this window could not see it (it was hidden mid-drag, or the
    // release went elsewhere): the drag is over, and a bare hover must not move the window.
    if ((e.buttons & 1) === 0) {
      end(e);
      return;
    }
    const dx = e.screenX - d.sx;
    const dy = e.screenY - d.sy;
    if (d.origin === undefined && Math.hypot(dx, dy) < DRAG_SLOP) return;
    e.preventDefault(); // a drag, not a text selection
    d.origin ??= mover.position().catch(() => null);
    void d.origin.then((p) => {
      if (p === null) return;
      // Recorded even after release: a quick flick can end before the origin is known.
      d.at = { x: Math.round(p.x + dx), y: Math.round(p.y + dy) };
      if (drag !== d || frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (drag === d && d.at !== undefined) mover.moveTo(d.at.x, d.at.y);
      });
    });
  }, on);
  const end = (e: PointerEvent): void => {
    const d = drag;
    if (d === null || e.pointerId !== d.id) return;
    drag = null;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    // The last move may still be waiting on the origin; put the window where it was left.
    void d.origin?.then(() => {
      if (d.at === undefined) return;
      mover.moveTo(d.at.x, d.at.y);
      mover.moved?.(d.at.x, d.at.y);
    });
  };
  root.addEventListener("pointerup", end, on);
  root.addEventListener("pointercancel", end, on);
  root.addEventListener("lostpointercapture", end, on);
  return () => {
    ac.abort();
    if (frame !== 0) cancelAnimationFrame(frame);
  };
}
