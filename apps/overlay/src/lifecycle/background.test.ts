import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { background, noteBackgroundFailures } from "./background.js";

let notes = 0;
let warn: ReturnType<typeof spyOn<Console, "warn">>;

beforeEach(() => {
  notes = 0;
  noteBackgroundFailures(() => { notes += 1; });
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  noteBackgroundFailures(() => {});
  warn.mockRestore();
});

const fail = async (err: unknown, area: string): Promise<void> => {
  const work = Promise.reject(err);
  background(work, area);
  await work.catch(() => {});
};

test("a failure is named by its area and kind, never by its text", async () => {
  await fail(new TypeError("remember that the code is 4711"), "memory");
  await fail("remember that the code is 4711", "main");
  expect(warn.mock.calls).toEqual([
    ["[memory] background work failed: TypeError"],
    ["[main] background work failed: not an Error"],
  ]);
  expect(notes).toBe(2);
});

test("an area that keeps failing is noted once", async () => {
  await fail(new Error("a"), "poller");
  await fail(new Error("b"), "poller");
  expect(warn).toHaveBeenCalledTimes(2);
  expect(notes).toBe(1);
});

test("work that succeeds, or that never started, leaves no trace", async () => {
  const work = Promise.resolve("done");
  background(work, "main");
  background(undefined, "main");
  await work;
  expect(warn).not.toHaveBeenCalled();
  expect(notes).toBe(0);
});
