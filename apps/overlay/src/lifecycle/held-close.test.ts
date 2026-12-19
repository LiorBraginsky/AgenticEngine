import { test, expect } from "bun:test";
import { createHeldClose } from "./held-close.js";

/** A manual clock: timers fire only when the test advances it. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    set: (fn: () => void, ms: number): unknown => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (h: unknown): void => { timers.delete(h as number); },
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    pending: (): number => timers.size,
  };
}

function setup() {
  const t = fakeTimers();
  let asking = false;
  let hides = 0;
  const close = createHeldClose({ held: () => asking, recheckMs: 200, setTimer: t.set, clearTimer: t.clear });
  return {
    t, close,
    ask: (v: boolean) => { asking = v; },
    hides: () => hides,
    schedule: () => close.scheduleHide(1500, () => { hides += 1; }),
  };
}

test("with no question open the close happens after its delay, once", () => {
  const s = setup();
  s.schedule();
  s.t.advance(1499);
  expect(s.hides()).toBe(0);
  s.t.advance(1);
  expect(s.hides()).toBe(1);
  s.t.advance(10_000);
  expect(s.hides()).toBe(1);
  expect(s.t.pending()).toBe(0);
});

test("an open Forget question holds the close back", () => {
  const s = setup();
  s.ask(true);
  s.schedule();
  s.t.advance(10_000);
  expect(s.hides()).toBe(0);
  expect(s.close.holding()).toBe(true);
});

test("a question closed without the user (dropped, or closed by the daemon's answer) lets the held close happen, once", () => {
  const s = setup();
  s.ask(true);
  s.schedule();
  s.t.advance(3000);
  expect(s.hides()).toBe(0);
  s.ask(false); // e.g. Memory dropped its questions, or the daemon answered the confirm
  s.t.advance(200);
  expect(s.hides()).toBe(1);
  expect(s.close.holding()).toBe(false);
  s.t.advance(10_000);
  expect(s.hides()).toBe(1); // no double hide
  expect(s.t.pending()).toBe(0);
});

test("the user answering the question is activity: the close is cancelled and the palette stays open", () => {
  const s = setup();
  s.ask(true);
  s.schedule();
  s.t.advance(2000);
  // Confirm / Cancel / Esc: the click or key reaches main.ts's pointerdown / hostKey first.
  s.close.cancelPending();
  s.ask(false);
  s.t.advance(10_000);
  expect(s.hides()).toBe(0);
  expect(s.t.pending()).toBe(0);
});

test("the palette hidden by other means leaves nothing pending from a held close", () => {
  const s = setup();
  s.ask(true);
  s.schedule();
  s.t.advance(2000);
  s.close.paletteHidden();
  expect(s.t.pending()).toBe(0);
  s.ask(false); // hiding drops Memory's questions
  s.t.advance(10_000);
  expect(s.hides()).toBe(0);
});

test("hiding the palette does not drop a close still in its first delay (that close also puts the card away)", () => {
  const s = setup();
  s.schedule();
  s.close.paletteHidden();
  s.t.advance(1500);
  expect(s.hides()).toBe(1);
});

test("a new schedule replaces a held one: one hide, not two", () => {
  const s = setup();
  s.ask(true);
  s.schedule();
  s.t.advance(2000);
  s.schedule();
  s.ask(false);
  s.t.advance(10_000);
  expect(s.hides()).toBe(1);
});
