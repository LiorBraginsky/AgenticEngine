import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeWindowDraggable, type WindowMover } from "./drag-window.js";

// The test DOM's window has animation frames; the module reads them as globals, as in a webview.
const g = globalThis as unknown as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0) as unknown as number;
g.cancelAnimationFrame ??= (id: number) => clearTimeout(id);

let detach: (() => void) | undefined;
afterEach(() => {
  detach?.();
  detach = undefined;
  document.body.replaceChildren();
});

function setup(): { root: HTMLElement; button: HTMLButtonElement; moves: [number, number][]; done: [number, number][] } {
  const root = document.createElement("div");
  const button = document.createElement("button");
  root.appendChild(button);
  document.body.appendChild(root);
  const moves: [number, number][] = [];
  const done: [number, number][] = [];
  const mover: WindowMover = {
    position: () => Promise.resolve({ x: 100, y: 50 }),
    moveTo: (x, y) => { moves.push([x, y]); },
    moved: (x, y) => { done.push([x, y]); },
  };
  detach = makeWindowDraggable(root, mover);
  return { root, button, moves, done };
}

// The test DOM has no PointerEvent: a MouseEvent with a pointerId carries what the code reads.
function pointer(el: Element, type: string, screenX: number, screenY: number): void {
  const w = (globalThis as unknown as { window: { MouseEvent: typeof MouseEvent } }).window;
  const e = new w.MouseEvent(type, { bubbles: true, button: 0, screenX, screenY });
  Object.defineProperty(e, "pointerId", { value: 1 });
  el.dispatchEvent(e);
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

// Live test 2026-12-10: the onboarding card and the answer cards could not be moved.
test("dragging the background moves the window by the pointer's travel and reports where it was left", async () => {
  const { root, moves, done } = setup();
  pointer(root, "pointerdown", 10, 10);
  pointer(root, "pointermove", 40, 30);
  await settle();
  pointer(root, "pointerup", 40, 30);
  await settle();
  expect(moves.at(-1)).toEqual([130, 70]);
  expect(done).toEqual([[130, 70]]);
});

test("a press that barely moves stays a click: the window does not move", async () => {
  const { root, moves, done } = setup();
  pointer(root, "pointerdown", 10, 10);
  pointer(root, "pointermove", 12, 11);
  pointer(root, "pointerup", 12, 11);
  await settle();
  expect(moves).toEqual([]);
  expect(done).toEqual([]);
});

test("a press on a control (button, link, field, app frame) never drags", async () => {
  const { button, moves } = setup();
  pointer(button, "pointerdown", 10, 10);
  pointer(button, "pointermove", 80, 80);
  pointer(button, "pointerup", 80, 80);
  await settle();
  expect(moves).toEqual([]);
});

// The ghost outline around the card (live test screenshots) is macOS's window shadow on a
// transparent window, computed once and never refreshed as the card resizes. The cards draw
// their own shadow in CSS, so the widget window has none.
test("the widget window has no native shadow", () => {
  const conf = JSON.parse(readFileSync(join(import.meta.dir, "../../src-tauri/tauri.conf.json"), "utf8")) as {
    app: { windows: { label: string; shadow?: boolean }[] };
  };
  expect(conf.app.windows.find((w) => w.label === "widget")?.shadow).toBe(false);
});
