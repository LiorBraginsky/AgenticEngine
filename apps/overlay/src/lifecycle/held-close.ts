/**
 * The close after a typed "close" (close-on-request.ts) that waits out an open question.
 * While a destructive question is on screen (Memory's Forget), the close is held back, not
 * dropped: it happens once the question is gone, unless the user was active meanwhile.
 *
 * Rule, the same as for the plain pending close: any key or click the user makes cancels it
 * (main.ts calls `cancelPending`). Answering the question (Confirm, Cancel, Esc) is such
 * activity, so the palette then stays open on purpose. A question closed without the user
 * (Memory dropped it, the daemon went away) lets the held close happen.
 * Hiding the palette by other means ends a held close: the window is already gone.
 * DOM-free, no Tauri: the timers are injected.
 */

/** How often a held close looks again whether the question is gone. */
export const HELD_CLOSE_RECHECK_MS = 200;

export interface HeldCloseDeps {
  /** A question the user must answer is on screen: the close waits. */
  held(): boolean;
  recheckMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface HeldClose {
  /** At most one close is pending: scheduling replaces the one before. */
  scheduleHide(ms: number, onHide: () => void): void;
  /** The user did something, or a new turn started: nothing hides. */
  cancelPending(): void;
  /** The palette was hidden by other means: a close held back by a question is dropped. */
  paletteHidden(): void;
  /** A close is waiting for a question to close. */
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
