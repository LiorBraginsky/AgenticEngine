/** The action-record retention: a prune at start, then one a day on an injected timer; a failing prune never stops the next. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { Database } from "@agentic/kernel";
import { ACTION_RECORD_PRUNE_EVERY_MS, startActionRecordRetention } from "./action-records.js";

interface FakeTimer {
  fn?: () => void;
  ms?: number;
  cancelled: boolean;
  every: (fn: () => void, ms: number) => () => void;
}

function fakeTimer(): FakeTimer {
  const t: FakeTimer = {
    cancelled: false,
    every: (fn, ms) => {
      t.fn = fn;
      t.ms = ms;
      return () => {
        t.cancelled = true;
      };
    },
  };
  return t;
}

class SecretBearingError extends Error {
  override name = "SecretBearingError";
}

/** A store whose prune throws on the calls named in `failOn` (1-based) and counts the rest. */
function store(failOn: readonly number[]): { calls: number; pruned: number[]; rawDb: () => Database } {
  const s = {
    calls: 0,
    pruned: [] as number[],
    rawDb: (): Database =>
      ({
        query: () => ({
          run: (cutoff: number) => {
            s.calls++;
            if (failOn.includes(s.calls)) throw new SecretBearingError("disk says: private text");
            s.pruned.push(cutoff);
            return { changes: 0 };
          },
        }),
      }) as unknown as Database, // a stand-in with only the one call the prune makes
  };
  return s;
}

let errors: ReturnType<typeof spyOn>;
beforeEach(() => {
  errors = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errors.mockRestore());

test("prunes at start, then on each daily tick with the clock's time", () => {
  const timer = fakeTimer();
  const s = store([]);
  let now = 1_000_000_000_000;
  startActionRecordRetention({ store: s, now: () => now, every: timer.every });
  expect(s.calls).toBe(1);
  expect(timer.ms).toBe(ACTION_RECORD_PRUNE_EVERY_MS);
  expect(ACTION_RECORD_PRUNE_EVERY_MS).toBe(24 * 60 * 60 * 1000);
  now += ACTION_RECORD_PRUNE_EVERY_MS;
  timer.fn!();
  expect(s.calls).toBe(2);
  expect(s.pruned[1]! - s.pruned[0]!).toBe(ACTION_RECORD_PRUNE_EVERY_MS);
});

test("a throwing prune is logged by error class only, and the next tick still prunes", () => {
  const timer = fakeTimer();
  const s = store([1, 2]);
  startActionRecordRetention({ store: s, now: () => 5, every: timer.every });
  timer.fn!();
  timer.fn!();
  expect(s.calls).toBe(3);
  expect(s.pruned).toEqual([5 - 90 * 24 * 60 * 60 * 1000]);
  expect(errors.mock.calls).toEqual([
    ["[memory] action-record prune failed:", "SecretBearingError"],
    ["[memory] action-record prune failed:", "SecretBearingError"],
  ]);
});

test("the stop function cancels the timer", () => {
  const timer = fakeTimer();
  const stop = startActionRecordRetention({ store: store([]), now: () => 0, every: timer.every });
  expect(timer.cancelled).toBe(false);
  stop();
  expect(timer.cancelled).toBe(true);
});
