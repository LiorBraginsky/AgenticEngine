/** Which records a turn writes: recalled once each, identical connector / tool calls folded, labels capped. */
import { expect, test } from "bun:test";
import { capped, turnRecords } from "./action-records.js";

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

test("capped drops bidi, zero-width, C1 and separator characters and collapses whitespace", () => {
  const hidden = ["\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069", "\u200e", "\u200f", "\u200b", "\u200c", "\u200d", "\ufeff", "\u0080", "\u0085", "\u009f", "\u2028", "\u2029", "\u0000", "\u007f"];
  for (const c of hidden) expect(capped(`ab${c}cd`, 40)).toBe("ab cd");
  expect(capped("\u202Eevil\u202C\u200B\u200Dname\u0085x\uFEFF", 40)).toBe("evil name x");
  expect(capped("  a \t\n\u00a0 b  ", 40)).toBe("a b");
  const [r] = turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "connector", place: "\u2067Bank\u2069\u200b", summary: "Searched\u2028now" } }]);
  expect([r!.place, r!.summary]).toEqual(["Bank", "Searched now"]);
  expect(turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "tool", place: "\u202e\u200b\ufeff", summary: "s" } }])).toEqual([]);
});

test("capped cuts on a code-point boundary within the bound, never leaving a lone surrogate", () => {
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  for (let n = 30; n <= 45; n++) {
    const out = capped(`${"a".repeat(n)}${"😀".repeat(10)}`, 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(lone.test(out)).toBe(false);
    expect(out.endsWith("…")).toBe(true);
  }
  expect(capped("😀".repeat(20), 40)).toBe("😀".repeat(20));
  expect(capped("😀".repeat(21), 40)).toBe(`${"😀".repeat(19)}…`);
});
