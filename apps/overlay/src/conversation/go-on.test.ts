import { expect, jest, test } from "bun:test";
import { allowsMore, showStop, stopRow, untilFree } from "./go-on.js";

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

test("Stop is shown at once when Engine goes on by itself, and in other turns only while it may control the Mac", async () => {
  const shown = async (sure: boolean, state: string): Promise<number> => {
    const into = document.createElement("div");
    const fetchFn = () => Promise.resolve(Response.json({ result: { content: [{ type: "text", text: state }] } }));
    await showStop(into, sure, () => Promise.resolve({ fetchFn, baseUrl: "http://127.0.0.1:1", token: "t" }), () => {});
    return into.querySelectorAll("button").length;
  };
  expect([await shown(true, "off"), await shown(false, "on"), await shown(false, "off")]).toEqual([1, 1, 0]);
});
