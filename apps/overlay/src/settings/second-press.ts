const SECOND_MS = 600;
const NEAR = 12;

export interface SecondPress {
  moved(): void;
  stop(): void;
}

export function ignoreSecondPress(box: HTMLElement): SecondPress {
  const listening = new AbortController();
  let movedAt = Number.NEGATIVE_INFINITY;
  let last: { x: number; y: number } | undefined;
  document.addEventListener("click", (e) => {
    if (e.detail === 0) return;
    const isNear = last !== undefined && Math.hypot(e.clientX - last.x, e.clientY - last.y) < NEAR;
    if (isNear && e.timeStamp - movedAt < SECOND_MS && e.target instanceof Node && box.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    last = { x: e.clientX, y: e.clientY };
  }, { capture: true, signal: listening.signal });
  return {
    moved() { movedAt = performance.now(); },
    stop() { listening.abort(); },
  };
}
