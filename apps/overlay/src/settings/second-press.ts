const SECOND_MS = 600;
const NEAR = 12;

export interface SecondPress {
  moved(): void;
  stop(): void;
}

export function ignoreSecondPress(box: HTMLElement): SecondPress {
  const listening = new AbortController();
  let movedAt = Number.NEGATIVE_INFINITY;
  let last: { x: number; y: number; target: EventTarget | null } | undefined;
  document.addEventListener("click", (e) => {
    if (e.detail === 0) return;
    const isNear = last !== undefined && Math.hypot(e.clientX - last.x, e.clientY - last.y) < NEAR;
    const isOfLabel = last?.target instanceof HTMLElement && last.target !== e.target && last.target.closest("label")?.control === e.target;
    if (isNear && !isOfLabel && Math.max(e.timeStamp, performance.now()) - movedAt < SECOND_MS && e.target instanceof Node && box.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    last = { x: e.clientX, y: e.clientY, target: e.target };
  }, { capture: true, signal: listening.signal });
  return {
    moved() { movedAt = performance.now(); },
    stop() { listening.abort(); },
  };
}
