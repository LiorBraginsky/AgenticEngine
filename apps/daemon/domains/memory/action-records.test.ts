/** Which records a turn writes: recalled once each, identical connector / tool calls folded, labels capped. */
import { expect, test } from "bun:test";
import { turnRecords } from "./action-records.js";

test("recalled ids once each, then the labelled calls in order; identical connector calls fold with a count", () => {
  const search = { kind: "connector" as const, place: "Notes", summary: "Searched" };
  expect(
    turnRecords(["a", "a", "b"], [
      { tool: "s", outcome: "done", label: search },
      { tool: "x", outcome: "failed" },
      { tool: "s", outcome: "done", label: search },
      { tool: "s", outcome: "failed", label: search },
      { tool: "f", outcome: "done", label: { kind: "forgot", place: "Memory", summary: "Forgot a fact" } },
      { tool: "f", outcome: "done", label: { kind: "forgot", place: "Memory", summary: "Forgot a fact" } },
    ]).map((r) => [r.kind, r.outcome, r.link, r.count]),
  ).toEqual([
    ["recalled", "done", "a", 1],
    ["recalled", "done", "b", 1],
    ["connector", "done", undefined, 2],
    ["connector", "failed", undefined, 1],
    ["forgot", "done", undefined, 1],
    ["forgot", "done", undefined, 1],
  ]);
});

test("place and summary are one capped line; an empty one is not written", () => {
  const [r] = turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "tool", place: `A\nB${"x".repeat(60)}`, summary: "y".repeat(200) } }]);
  expect(r!.place.length).toBe(40);
  expect(r!.place.startsWith("A B")).toBe(true);
  expect(r!.summary.length).toBe(120);
  expect(turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "tool", place: " \u0007 ", summary: "s" } }])).toEqual([]);
});
