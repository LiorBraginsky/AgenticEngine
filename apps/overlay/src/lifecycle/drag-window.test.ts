import { afterAll, afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeWindowDraggable, type WindowMover } from "./drag-window.js";

const g = globalThis as unknown as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
const before = { requestAnimationFrame: g.requestAnimationFrame, cancelAnimationFrame: g.cancelAnimationFrame };
g.requestAnimationFrame ??= () => 1;
g.cancelAnimationFrame ??= () => {};
afterAll(() => {
  Object.assign(g, before);
});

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

function pointer(el: Element, type: string, screenX: number, screenY: number, buttons = type === "pointermove" ? 1 : 0): void {
  const w = (globalThis as unknown as { window: { MouseEvent: typeof MouseEvent } }).window;
  const e = new w.MouseEvent(type, { bubbles: true, button: 0, buttons, screenX, screenY });
  Object.defineProperty(e, "pointerId", { value: 1 });
  el.dispatchEvent(e);
}
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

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

test("a quick flick released before the window position arrives still moves the window", async () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  let resolve!: (p: { x: number; y: number }) => void;
  const moves: [number, number][] = [];
  detach = makeWindowDraggable(root, {
    position: () => new Promise((r) => { resolve = r; }),
    moveTo: (x, y) => { moves.push([x, y]); },
  });
  pointer(root, "pointerdown", 10, 10);
  pointer(root, "pointermove", 30, 10);
  pointer(root, "pointerup", 30, 10);
  resolve({ x: 100, y: 50 });
  await settle();
  expect(moves).toEqual([[120, 50]]);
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

test("a press on a control or on answer text never drags (text stays selectable)", async () => {
  const { root, button, moves } = setup();
  const text = document.createElement("div");
  text.className = "text-reply-content";
  text.textContent = "an answer to copy";
  root.appendChild(text);
  for (const el of [button, text]) {
    pointer(el, "pointerdown", 10, 10);
    pointer(el, "pointermove", 80, 80);
    pointer(el, "pointerup", 80, 80);
  }
  await settle();
  expect(moves).toEqual([]);
});

test("a window position that cannot be read ends the drag quietly", async () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const moves: unknown[] = [];
  detach = makeWindowDraggable(root, { position: () => Promise.reject(new Error("ipc")), moveTo: (x, y) => { moves.push([x, y]); } });
  pointer(root, "pointerdown", 10, 10);
  pointer(root, "pointermove", 60, 60);
  pointer(root, "pointerup", 60, 60);
  await settle();
  expect(moves).toEqual([]);
});

test("the widget window has no native shadow", () => {
  const conf = JSON.parse(readFileSync(join(import.meta.dir, "../../src-tauri/tauri.conf.json"), "utf8")) as {
    app: { windows: { label: string; shadow?: boolean }[] };
  };
  expect(conf.app.windows.find((w) => w.label === "widget")?.shadow).toBe(false);
});

test("a move with no button held ends the drag: a later hover does not move the window", async () => {
  const { root, moves, done } = setup();
  pointer(root, "pointerdown", 10, 10);
  pointer(root, "pointermove", 40, 30);
  await settle();
  pointer(root, "pointermove", 200, 200, 0);
  await settle();
  expect(done).toEqual([[130, 70]]);
  const count = moves.length;
  pointer(root, "pointermove", 300, 300, 0);
  await settle();
  expect(moves).toHaveLength(count);
  expect(done).toHaveLength(1);
});

test("a drag onto a monitor whose top edge is elsewhere does not throw the window back, though WebKit's screenY jumps there", async () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const moves: [number, number][] = [];
  const done: [number, number][] = [];
  let y = 300;
  detach = makeWindowDraggable(root, {
    position: () => Promise.resolve({ x: 100, y: 50 }),
    moveTo: (mx, my) => { moves.push([mx, my]); },
    moved: (mx, my) => { done.push([mx, my]); },
  }, () => () => Promise.resolve(y));
  pointer(root, "pointerdown", 500, 300);
  await settle();
  y = 310;
  pointer(root, "pointermove", 900, 310);
  await settle();
  y = 320;
  pointer(root, "pointermove", 1500, 320 + 420);
  await settle();
  pointer(root, "pointerup", 1500, 320 + 420);
  await settle();
  expect(done).toEqual([[1100, 70]]);
  expect(moves.every(([, my]) => my <= 70)).toBe(true);
});

test("an empty field marked for it drags the window; one with text in it, or not marked, does not", async () => {
  const { root, moves } = setup();
  const field = document.createElement("input");
  field.placeholder = "Ask";
  root.appendChild(field);
  const drag = async (): Promise<number> => {
    const before = moves.length;
    pointer(field, "pointerdown", 10, 10);
    pointer(field, "pointermove", 40, 30);
    await settle();
    pointer(field, "pointerup", 40, 30);
    await settle();
    return moves.length - before;
  };
  expect(await drag()).toBe(0);
  field.dataset["dragEmpty"] = "";
  expect(await drag()).toBeGreaterThan(0);
  field.value = "words";
  expect(await drag()).toBe(0);
});
