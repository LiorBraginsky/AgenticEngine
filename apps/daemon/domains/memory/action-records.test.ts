/** Which records a turn writes: recalled once each, identical connector / tool calls folded, labels capped. */
import { expect, test } from "bun:test";
import { capped, turnRecords } from "./action-records.js";

test("recalled ids once each, then the labelled calls in order; identical connector calls fold with a count", () => {
  const search = { kind: "connector" as const, place: "Notes", summary: "Used a read-only tool" };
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

test("place and summary are one capped line; an empty memory record is not written", () => {
  const [r] = turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "tool", place: `A\nB${"x".repeat(60)}`, summary: "y".repeat(200) } }]);
  expect(r!.place.length).toBe(40);
  expect(r!.place.startsWith("A B")).toBe(true);
  expect(r!.summary.length).toBe(120);
  expect(turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "forgot", place: " \u0007 ", summary: "s" } }])).toEqual([]);
  expect(turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "remembered", place: "Memory", summary: "\u200b" } }])).toEqual([]);
});

test("a connector or tool call with nothing visible left in its label still yields a record, under the app's words", () => {
  const invisible = "\u202e\u200b\u3164\u115f\u2800\u034f\u180e\ufeff\u2066\ue000";
  const out = turnRecords([], [
    { tool: "c", outcome: "done", label: { kind: "connector", place: invisible, summary: "Used a read-only tool" } },
    { tool: "e", outcome: "failed", label: { kind: "tool", place: " \u0007 ", summary: invisible } },
  ]);
  expect(out.map((r) => [r.kind, r.place, r.summary, r.outcome, r.count])).toEqual([
    ["connector", "A connector", "Used a read-only tool", "done", 1],
    ["tool", "Engine", "Used a tool", "failed", 1],
  ]);
});

test("capped drops bidi, zero-width, C1 and separator characters and collapses whitespace", () => {
  const hidden = ["\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069", "\u200e", "\u200f", "\u200b", "\u200c", "\u200d", "\ufeff", "\u0080", "\u0085", "\u009f", "\u2028", "\u2029", "\u0000", "\u007f"];
  for (const c of hidden) expect(capped(`ab${c}cd`, 40)).toBe("ab cd");
  expect(capped("\u202Eevil\u202C\u200B\u200Dname\u0085x\uFEFF", 40)).toBe("evil name x");
  expect(capped("  a \t\n\u00a0 b  ", 40)).toBe("a b");
  const [r] = turnRecords([], [{ tool: "t", outcome: "done", label: { kind: "connector", place: "\u2067Bank\u2069\u200b", summary: "Used a\u2028tool" } }]);
  expect([r!.place, r!.summary]).toEqual(["Bank", "Used a tool"]);
});

test("capped strips by Unicode property and the blank-looking letters; nothing visible left is empty", () => {
  // Format (Cf) beyond any hand list, private use (Co), unassigned (Cn), and the blank letters.
  const stripped = ["\u2061", "\u2064", "\u206a", "\u206f", "\u00ad", "\u061c", "\u{e0041}", "\u{1d173}", "\ue000", "\u{f0000}", "\u0378", "\u{10ffff}", "\u115f", "\u1160", "\u3164", "\uffa0", "\u2800", "\u034f", "\u180e"];
  for (const c of stripped) expect(capped(`ab${c}cd`, 40)).toBe("ab cd");
  for (const c of stripped) expect(capped(`${c}${c}`, 40)).toBe("");
  expect(capped("\u3164\u2800 \u115f", 40)).toBe("");
  expect(capped(" \u00a0\u2003 ", 40)).toBe("");
  // Anything visible stays: letters, digits, symbols, punctuation, any script.
  expect(capped("\u3164Bank\u2800", 40)).toBe("Bank");
  expect(capped("\u0411\u0430\u043d\u043a 7 $ !", 40)).toBe("\u0411\u0430\u043d\u043a 7 $ !");
  expect(capped("\u3164.", 40)).toBe(".");
  expect(capped("\u2800€", 40)).toBe("€");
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
