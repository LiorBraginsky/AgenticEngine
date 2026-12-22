export const HELD_CLOSE_RECHECK_MS = 200;

export interface HeldCloseDeps {
  held(): boolean;
  recheckMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface HeldClose {
  scheduleHide(ms: number, onHide: () => void): void;
  cancelPending(): void;
  paletteHidden(): void;
  holding(): boolean;
}

export function createHeldClose(deps: HeldCloseDeps): HeldClose {
  const recheckMs = deps.recheckMs ?? HELD_CLOSE_RECHECK_MS;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown): void => clearTimeout(h as ReturnType<typeof setTimeout>));
  let handle: unknown;
  let holding = false;

  function cancelPending(): void {
    if (handle !== undefined) clearTimer(handle);
    handle = undefined;
    holding = false;
  }

  function attempt(onHide: () => void): void {
    handle = undefined;
    if (deps.held()) {
      holding = true;
      handle = setTimer(() => attempt(onHide), recheckMs);
      return;
    }
    holding = false;
    onHide();
  }

  return {
    scheduleHide(ms, onHide): void {
      cancelPending();
      handle = setTimer(() => attempt(onHide), ms);
    },
    cancelPending,
    paletteHidden(): void {
      if (holding) cancelPending();
    },
    holding: () => holding,
  };
}
