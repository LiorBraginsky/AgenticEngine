import { describe, expect, test } from "bun:test";
import { baselineGrowth } from "./baseline-guard.js";
import type { Baseline } from "./rules.js";

function fixture(): Baseline {
  return {
    R1: ["a.ts -> b/x.ts", "c.ts -> b/y.ts"],
    R2: [],
    R3: ["o/p.ts -> d/q.ts"],
    R4: { fs: ["s/one.ts"], os: [], child_process: [], sqlite: [], process: ["s/one.ts", "s/two.ts"], bun: [] },
    R5: { "big.ts": 700 },
    R6: { outside: ["notes.md"], lines: { "README.md": 40 } },
    R7: { rootTsconfig: 10, overlayTsconfig: 5, tests: 20 },
    R8: [],
    R9: [],
    R10: [],
  };
}

describe("baselineGrowth", () => {
  test("an equal baseline passes", () => {
    expect(baselineGrowth(fixture(), fixture())).toEqual([]);
  });

  test("re-pathed entries with the same counts pass", () => {
    const next = fixture();
    next.R1 = ["a.ts -> z/x.ts", "c.ts -> z/y.ts"];
    next.R4.process = ["t/one.ts", "t/two.ts"];
    next.R5 = { "moved/big.ts": 700 };
    next.R6.lines = { "docs/README.md": 40 };
    expect(baselineGrowth(fixture(), next)).toEqual([]);
  });

  test("a re-pathed cap with a raised value fails", () => {
    const next = fixture();
    next.R5 = { "moved/big.ts": 701 };
    const found = baselineGrowth(fixture(), next);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("R5: a cap was raised");
  });

  test("a re-pathed line cap with a raised value fails", () => {
    const next = fixture();
    next.R6.lines = { "docs/README.md": 41 };
    const found = baselineGrowth(fixture(), next);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("R6.lines: a cap was raised");
  });

  test("a shrinking baseline passes", () => {
    const next = fixture();
    next.R1 = ["a.ts -> b/x.ts"];
    next.R4.fs = [];
    next.R5 = { "big.ts": 650 };
    next.R6 = { outside: [], lines: {} };
    next.R7 = { rootTsconfig: 12, overlayTsconfig: 5, tests: 21 };
    expect(baselineGrowth(fixture(), next)).toEqual([]);
  });

  test("one more R1 entry fails", () => {
    const next = fixture();
    next.R1 = [...next.R1, "e.ts -> b/w.ts"];
    const found = baselineGrowth(fixture(), next);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("R1 has 3 entries, 2 on the base branch");
  });

  test("an R4 kind missing on the base, now with entries, fails", () => {
    const olderKinds: Partial<Baseline["R4"]> = { ...fixture().R4 };
    delete olderKinds.bun;
    const base = { ...fixture(), R4: olderKinds };
    const next = fixture();
    next.R4.bun = ["s/three.ts"];
    const found = baselineGrowth(base, next);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("R4.bun is new, with 1 entries");
  });

  test("a whole rule section missing on the base, now with entries, fails", () => {
    const base: Record<string, unknown> = { ...fixture() };
    delete base.R10;
    const next = fixture();
    next.R10 = ["folder d/src/new"];
    expect(baselineGrowth(base, next)).toEqual([expect.stringContaining("R10 is new, with 1 entries")]);
  });

  test("a raised R5 cap fails", () => {
    const next = fixture();
    next.R5 = { "big.ts": 701 };
    expect(baselineGrowth(fixture(), next)).toEqual([expect.stringContaining('R5["big.ts"] is 701, above 700')]);
  });

  test("an extra R5 key fails", () => {
    const next = fixture();
    next.R5 = { "big.ts": 700, "other.ts": 610 };
    expect(baselineGrowth(fixture(), next)).toEqual([expect.stringContaining("R5 has 2 entries, 1 on the base branch")]);
  });

  test("a new R6.lines key fails", () => {
    const next = fixture();
    next.R6.lines = { "README.md": 40, "GOTCHAS.md": 30 };
    expect(baselineGrowth(fixture(), next)).toEqual([expect.stringContaining("R6.lines has 2 entries, 1 on the base branch")]);
  });

  test("a raised R6.lines value fails", () => {
    const next = fixture();
    next.R6.lines = { "README.md": 41 };
    expect(baselineGrowth(fixture(), next)).toEqual([expect.stringContaining('R6.lines["README.md"] is 41, above 40')]);
  });

  test("a lowered R7 floor fails", () => {
    const next = fixture();
    next.R7 = { rootTsconfig: 10, overlayTsconfig: 5, tests: 19 };
    expect(baselineGrowth(fixture(), next)).toEqual([expect.stringContaining("R7.tests is 19, below its floor 20")]);
  });
});
