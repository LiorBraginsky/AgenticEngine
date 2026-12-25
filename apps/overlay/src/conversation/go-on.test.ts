import { expect, jest, test } from "bun:test";
import { allowsMore, stopRow, untilFree } from "./go-on.js";

test("Engine goes on after every answer to the card except Deny", () => {
  expect(["approve", "approve_always", "deny"].map(allowsMore)).toEqual([true, true, false]);
});

test("going on waits until the turn that runs now has ended, but not forever", async () => {
  let turns = 3;
  expect(await untilFree(() => --turns > 0)).toBe(true);
  expect(await untilFree(() => true, 0)).toBe(false);
});

test("Stop is pressed once", () => {
  const stop = jest.fn();
  const button = stopRow(stop).querySelector("button")!;
  button.click();
  button.click();
  expect(stop).toHaveBeenCalledTimes(1);
});
