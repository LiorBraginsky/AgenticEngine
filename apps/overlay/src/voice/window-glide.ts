import { GLIDE_MS, glidePoint } from "./companion.js";

export interface Point {
  x: number;
  y: number;
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export async function glideWindow(a: Point, b: Point, moveTo: (p: Point) => Promise<void>): Promise<void> {
  const still = (a.x === b.x && a.y === b.y) || typeof requestAnimationFrame !== "function" || reducedMotion();
  if (still) return moveTo(b);
  const t0 = performance.now();
  await new Promise<void>((done) => {
    // A window that stops drawing (hidden, asleep) must not hold its caller: the timer ends it.
    const guard = setTimeout(done, GLIDE_MS + 250);
    const frame = (now: number): void => {
      const t = (now - t0) / GLIDE_MS;
      if (t >= 1) {
        clearTimeout(guard);
        done();
        return;
      }
      void moveTo(glidePoint(a, b, t)).catch(() => {});
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return moveTo(b);
}
