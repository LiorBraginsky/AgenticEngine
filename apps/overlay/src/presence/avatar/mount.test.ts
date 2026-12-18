/** mountAvatar gives up cleanly where it cannot draw, so the host keeps its fallback. */
import { expect, test } from "bun:test";
import { mountAvatar } from "./index.js";

const canvasWith = (ctx: unknown): HTMLCanvasElement =>
  ({ getContext: () => ctx }) as unknown as HTMLCanvasElement;

test("returns null when the canvas has no 2D context", () => {
  expect(mountAvatar(canvasWith(null))).toBeNull();
});

test("returns null when WebGL is unavailable, without calling back", () => {
  let called = 0;
  const handle = mountAvatar(canvasWith({}), {
    onFirstDraw: () => { called++; },
    onStop: () => { called++; },
  });
  expect(handle).toBeNull();
  expect(called).toBe(0);
});
