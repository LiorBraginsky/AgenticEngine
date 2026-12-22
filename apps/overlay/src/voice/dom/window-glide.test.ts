import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { GLIDE_MS } from "../companion.js";
import { glideWindow, type Point } from "../window-glide.js";

const g = globalThis as unknown as Record<string, unknown>;
let savedFrame: unknown;

beforeEach(() => {
  savedFrame = g["requestAnimationFrame"];
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  g["requestAnimationFrame"] = savedFrame;
});

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("a window that stops drawing halfway still arrives, and its caller goes on", async () => {
  let drawn = 0;
  g["requestAnimationFrame"] = (frame: (now: number) => void): number => {
    drawn += 1;
    if (drawn === 1) queueMicrotask(() => frame(performance.now()));
    return drawn;
  };
  const target = { x: 300, y: 200 };
  const moves: Point[] = [];
  let arrived = false;
  const glide = glideWindow({ x: 0, y: 0 }, target, (p) => {
    moves.push(p);
    return Promise.resolve();
  }).then(() => { arrived = true; });
  await flush();
  expect(drawn).toBe(2);
  expect(arrived).toBe(false);
  expect(moves).not.toContainEqual(target);
  jest.advanceTimersByTime(GLIDE_MS * 2);
  await flush();
  expect(arrived).toBe(true);
  expect(moves.at(-1)).toEqual(target);
  await glide;
});
