import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { baselineGrowth, commentPolicyGrowth, commentPolicyProblems, platformKindsIn, ruleIdsIn } from "./baseline-guard.js";
import { PLATFORM_KINDS } from "./graph.js";
import { RULE_NAMES, type Baseline } from "./rules.js";

function fixture(): Baseline {
  return {
    R1: ["a.ts -> b/x.ts", "c.ts -> b/y.ts"],
    R2: [],
    R3: ["o/p.ts -> d/q.ts"],
    R4: { fs: ["s/one.ts"], os: [], child_process: [], sqlite: [], process: ["s/one.ts", "s/two.ts"], bun: [], network: [], worker: [], ffi: [] },
    R5: { "big.ts": 700 },
    R6: { outside: ["notes.md"], lines: { "README.md": 40 } },
    R7: { rootTsconfig: 10, overlayTsconfig: 5, tests: 20 },
    R8: [],
    R9: [],
    R10: [],
    R11: [],
    R12: [],
    R13: [],
    R14: [],
    R15: [],
    R18: { "o/a.css colour": 3, "o/b.ts element": 1 },
    R19: [],
  };
}

describe("commentPolicyGrowth", () => {
  const entry = (file: string, text: string) => ({ file, text, why: "approved" as const });
  const base = { allowed: [entry("a.yml", "# stable"), entry("b.ts", "// kept")], programText: ["glsl.ts"] };

  test("the same policy, a shorter one and a moved file pass", () => {
    expect(commentPolicyGrowth(base, base)).toEqual([]);
    expect(commentPolicyGrowth(base, { allowed: [entry("a.yml", "# stable")], programText: [] })).toEqual([]);
    expect(commentPolicyGrowth(base, { allowed: [entry("a.yml", "# stable"), entry("moved/b.ts", "// kept")], programText: ["moved/glsl.ts"] })).toEqual([]);
  });

  test("one more allowed comment fails, and the message names the file and the comment", () => {
    const found = commentPolicyGrowth(base, { ...base, allowed: [...base.allowed, entry("c.ts", "// new prose")] });
    expect(found).toEqual([expect.stringContaining('allowed has a new comment for c.ts: "// new prose"; delete the comment instead')]);
  });

  test("a new comment in place of a deleted one fails", () => {
    expect(commentPolicyGrowth(base, { ...base, allowed: [entry("a.yml", "# stable"), entry("b.ts", "// other")] })).toHaveLength(1);
  });

  test("the same comment allowed once more fails", () => {
    expect(commentPolicyGrowth(base, { ...base, allowed: [...base.allowed, entry("d.yml", "# stable")] })).toEqual([expect.stringContaining("d.yml")]);
  });

  test("one more file exempt as program text fails", () => {
    expect(commentPolicyGrowth(base, { ...base, programText: ["glsl.ts", "x.ts"] })).toEqual([expect.stringContaining("new: x.ts")]);
  });
});

describe("commentPolicyProblems", () => {
  const entry = { file: "a.yml", text: "# stable", why: "approved" as const };
  const base = { directive: "^// eslint-disable$", link: "^// https://", programText: ["glsl.ts"], allowed: [entry] };

  test("the same policy passes", () => {
    expect(commentPolicyProblems(base, structuredClone(base))).toEqual([]);
  });

  test.each(["directive", "link"] as const)("a wider, a narrower and an emptied %s fail, and the message names it", (key) => {
    for (const pattern of [`${base[key]}|TODO`, `${base[key]}x`, ""]) {
      expect(commentPolicyProblems(base, { ...base, [key]: pattern })).toEqual([expect.stringContaining(`${key} differs from the base branch`)]);
    }
  });

  test("a new allowed comment is still reported next to a changed pattern", () => {
    const next = { ...base, link: ".", allowed: [entry, { ...entry, text: "# new" }] };
    expect(commentPolicyProblems(base, next)).toEqual([expect.stringContaining("link differs"), expect.stringContaining("allowed has a new comment for a.yml")]);
  });
});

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

describe("baselineGrowth, a rule new in this change", () => {
  const withoutR11 = (): Record<string, unknown> => {
    const base: Record<string, unknown> = { ...fixture() };
    delete base.R11;
    return base;
  };

  test("a rule the base does not have may bring its first baseline section once", () => {
    const next = fixture();
    next.R11 = ["d/a/x.ts -> d/b/y.ts", "d/a/z.ts -> d/b/y.ts"];
    expect(baselineGrowth(withoutR11(), next, new Set(["R11"]))).toEqual([]);
  });

  test("the same first section fails when the base already knows the rule", () => {
    const next = fixture();
    next.R11 = ["d/a/x.ts -> d/b/y.ts"];
    expect(baselineGrowth(withoutR11(), next)).toEqual([expect.stringContaining("R11 is new, with 1 entries")]);
  });

  test("once the section is on the base, growth fails even for a rule marked new", () => {
    const base = fixture();
    base.R11 = ["d/a/x.ts -> d/b/y.ts"];
    const next = fixture();
    next.R11 = ["d/a/x.ts -> d/b/y.ts", "d/a/z.ts -> d/b/y.ts"];
    expect(baselineGrowth(base, next, new Set(["R11"]))).toEqual([expect.stringContaining("R11 has 2 entries, 1 on the base branch")]);
  });

  test("a rule marked new excuses only its own section", () => {
    const next = fixture();
    next.R11 = ["d/a/x.ts -> d/b/y.ts"];
    next.R1 = [...next.R1, "e.ts -> b/w.ts"];
    expect(baselineGrowth(withoutR11(), next, new Set(["R11"]))).toEqual([expect.stringContaining("R1 has 3 entries, 2 on the base branch")]);
  });

  test("a new rule's first section fails beside a section that lost entries", () => {
    const next = fixture();
    const moved = next.R1;
    next.R1 = [];
    next.R11 = [...moved, "d/a/x.ts -> d/b/y.ts"];
    expect(baselineGrowth(withoutR11(), next, new Set(["R11"]))).toEqual([expect.stringContaining("R1 has 0 entries, 2 on the base branch, in a change that also adds R11")]);
  });

  test("an empty new section does not stop other sections from shrinking", () => {
    const next = fixture();
    next.R1 = [];
    expect(baselineGrowth(withoutR11(), next, new Set(["R11"]))).toEqual([]);
  });

  test("the rule ids are read from the text of rules.ts", () => {
    const text = readFileSync(posix.join(import.meta.dir, "rules.ts"), "utf8");
    expect([...ruleIdsIn(text)].sort()).toEqual(Object.keys(RULE_NAMES).sort());
    const older = text.replace(/\n\s*R11: "[^"]*",/, "");
    expect(ruleIdsIn(older).has("R11")).toBe(false);
    expect(ruleIdsIn(older).has("R10")).toBe(true);
    expect(ruleIdsIn("")).toEqual(new Set());
  });
});

describe("baselineGrowth, places outside the design system", () => {
  const grown = (R18: Record<string, number>): string[] => baselineGrowth(fixture(), { ...fixture(), R18 });

  test("fewer places, and a cleaned file, pass", () => {
    expect(grown({ "o/a.css colour": 1 })).toStrictEqual([]);
  });

  test("a file split in two passes, because each kind keeps its total", () => {
    expect(grown({ "o/a.css colour": 1, "o/a2.css colour": 2, "o/b.ts element": 1 })).toStrictEqual([]);
  });

  test.each([
    ["one more in an old file", { "o/a.css colour": 4, "o/b.ts element": 1 }, 'R18 has 4 "colour" finding(s) in all files, 3 on the base branch'],
    ["a first one in a new file", { "o/a.css colour": 3, "o/b.ts element": 1, "o/new.css colour": 1 }, 'R18 has 4 "colour"'],
    ["a kind swapped for another", { "o/a.css colour": 2, "o/b.ts element": 2 }, 'R18 has 2 "element"'],
    ["a kind the base does not have", { "o/a.css text size": 3, "o/b.ts element": 1 }, 'R18 has 3 "text size" finding(s) in all files, 0 on'],
  ])("%s fails", (_name, next, message) => {
    expect(grown(next)).toStrictEqual([expect.stringContaining(message)]);
  });
});

describe("baselineGrowth, an R4 kind new in this change", () => {
  const withoutNetwork = (): Record<string, unknown> => {
    const kinds: Partial<Baseline["R4"]> = { ...fixture().R4 };
    delete kinds.network;
    return { ...fixture(), R4: kinds };
  };
  const newKind = new Set(["R4.network"]);

  test("a kind the base's code does not name may bring its first entries", () => {
    const next = fixture();
    next.R4.network = ["s/proxy.ts", "s/server.ts"];
    expect(baselineGrowth(withoutNetwork(), next, new Set(), newKind)).toEqual([]);
  });

  test("the same first entries fail when the base's code already names the kind", () => {
    const next = fixture();
    next.R4.network = ["s/proxy.ts"];
    expect(baselineGrowth(withoutNetwork(), next)).toEqual([expect.stringContaining("R4.network is new, with 1 entries")]);
  });

  test("once the kind is on the base, growth fails even for a kind marked new", () => {
    const base = fixture();
    base.R4.network = ["s/proxy.ts"];
    const next = fixture();
    next.R4.network = ["s/proxy.ts", "s/server.ts"];
    expect(baselineGrowth(base, next, new Set(), newKind)).toEqual([expect.stringContaining("R4.network has 2 entries, 1 on the base branch")]);
  });

  test("a kind marked new excuses only its own key", () => {
    const next = fixture();
    next.R4.network = ["s/proxy.ts"];
    next.R4.fs = [...next.R4.fs, "s/three.ts"];
    expect(baselineGrowth(withoutNetwork(), next, new Set(), newKind)).toEqual([expect.stringContaining("R4.fs has 2 entries, 1 on the base branch")]);
  });

  test("a new kind's first entries fail beside a key of the same section that lost entries", () => {
    const next = fixture();
    next.R4.process = ["s/two.ts"];
    next.R4.network = ["s/one.ts", "s/proxy.ts"];
    expect(baselineGrowth(withoutNetwork(), next, new Set(), newKind)).toEqual([
      expect.stringContaining("R4.process has 1 entries, 2 on the base branch, in a change that also adds R4.network"),
    ]);
  });

  test("a new kind's first entries fail beside another section that lost entries", () => {
    const next = fixture();
    next.R1 = ["a.ts -> b/x.ts"];
    next.R4.network = ["c.ts"];
    expect(baselineGrowth(withoutNetwork(), next, new Set(), newKind)).toEqual([
      expect.stringContaining("R1 has 1 entries, 2 on the base branch, in a change that also adds R4.network"),
    ]);
  });

  test("an empty new kind does not stop other keys from shrinking", () => {
    const next = fixture();
    next.R4.process = [];
    expect(baselineGrowth(withoutNetwork(), next, new Set(), newKind)).toEqual([]);
  });

  test("the kinds are read from the text of graph.ts", () => {
    const text = readFileSync(posix.join(import.meta.dir, "graph.ts"), "utf8");
    expect([...platformKindsIn(text)].sort()).toEqual([...PLATFORM_KINDS].sort());
    const older = text.replace(', "network", "worker"]', "]");
    expect(platformKindsIn(older).has("network")).toBe(false);
    expect(platformKindsIn(older).has("bun")).toBe(true);
    expect(platformKindsIn("")).toEqual(new Set());
  });
});
