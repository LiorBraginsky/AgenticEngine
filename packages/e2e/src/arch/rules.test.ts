/**
 * Canary for the architecture checker: every rule runs on a small in-memory fixture graph with
 * one deliberate violation, so a rule that silently stops matching fails here.
 */
import { describe, expect, test } from "bun:test";
import { buildGraph, type Coverage, type Doc, type SourceText, type WorkspacePackage } from "./graph.js";
import type { Layout } from "./layout.js";
import {
  compare,
  r1Door,
  r2Cycle,
  r3AppBoundary,
  r4PlatformAccess,
  r5Size,
  r6Documents,
  r7Coverage,
  problems,
  summaryLine,
} from "./rules.js";

const fixtureLayout: Layout = {
  daemonRoot: "d/src",
  domains: ["a", "b"],
  overlayRoot: "o/src",
  contracts: ["c"],
  allowedDocs: ["README.md", "RULES.md"],
  allowedDocFolders: ["docs/adr"],
  allowedDocTrees: [".tools"],
  rulesDoc: "RULES.md",
  rulesDocMaxLines: 80,
  rootTsconfig: "tsconfig.json",
  overlayTsconfig: "o/tsconfig.json",
  testRoots: ["d", "o"],
};

const packages: WorkspacePackage[] = [{ name: "@w/contract", dir: "c", entry: "c/src/index.ts" }];

function graphOf(files: Record<string, string>, docs: Doc[] = [], coverage?: Coverage) {
  const sources: SourceText[] = Object.entries(files).map(([path, text]) => ({ path, text }));
  return buildGraph(sources, packages, docs, coverage);
}

const keys = (vs: { key: string }[]): string[] => vs.map((v) => v.key).sort();

describe("R1 door", () => {
  const graph = graphOf({
    "d/src/a/index.ts": `export * from "./inner.js";`,
    "d/src/a/inner.ts": `export const x = 1;`,
    "d/src/a/sibling.ts": `import { x } from "./inner.js"; export const y = x;`,
    "d/src/b/door.ts": `import { x } from "../a/index.js"; export const z = x;`,
    "d/src/b/bad.ts": `import { x } from "../a/inner.js"; export const z = x;`,
    "d/src/b/bad.test.ts": `import type { x } from "../a/inner.js";`,
    "d/src/app.ts": `const m = await import("./a/inner.js"); export default m;`,
  });

  test("an import past a domain's index.ts is a violation, from any file outside the domain", () => {
    const vs = r1Door(graph, fixtureLayout);
    expect(keys(vs)).toEqual([
      "d/src/app.ts -> d/src/a/inner.ts",
      "d/src/b/bad.test.ts -> d/src/a/inner.ts",
      "d/src/b/bad.ts -> d/src/a/inner.ts",
    ]);
    const msg = vs.find((v) => v.key === "d/src/b/bad.ts -> d/src/a/inner.ts")?.message ?? "";
    expect(msg).toContain("R1 door");
    expect(msg).toContain("d/src/b/bad.ts");
    expect(msg).toContain("d/src/a/index.ts");
  });
});

describe("R2 cycle", () => {
  test("two domains importing each other are reported once, with one edge each way", () => {
    const graph = graphOf({
      "d/src/a/index.ts": `import { b } from "../b/index.js"; export const a = b;`,
      "d/src/a/more.ts": `import { b } from "../b/index.js"; export const a2 = b;`,
      "d/src/b/index.ts": `import type { a } from "../a/index.js"; export const b = 1 as unknown as typeof a;`,
    });
    const vs = r2Cycle(graph, fixtureLayout);
    expect(keys(vs)).toEqual(["a <-> b"]);
    expect(vs[0]?.message).toContain("R2 cycle");
    expect(vs[0]?.message).toContain("d/src/a/index.ts -> d/src/b/index.ts");
    expect(vs[0]?.message).toContain("d/src/b/index.ts -> d/src/a/index.ts");
  });

  test("one direction only is not a cycle", () => {
    const graph = graphOf({
      "d/src/a/index.ts": `import { b } from "../b/index.js"; export const a = b;`,
      "d/src/b/index.ts": `export const b = 1;`,
    });
    expect(r2Cycle(graph, fixtureLayout)).toEqual([]);
  });
});

describe("R3 app boundary", () => {
  const graph = graphOf({
    "d/src/app.ts": `import { ui } from "../../o/src/ui.js"; export const app = ui;`,
    "o/src/ui.ts": `import { app } from "../../d/src/app.js"; export const ui = app;`,
    "o/src/ok.ts": `import { c } from "@w/contract"; export const ok = c;`,
    "c/src/index.ts": `export const c = 1;`,
  });

  test("a relative import between the overlay and daemon source is a violation, both ways", () => {
    const vs = r3AppBoundary(graph, fixtureLayout);
    expect(keys(vs)).toEqual(["d/src/app.ts -> o/src/ui.ts", "o/src/ui.ts -> d/src/app.ts"]);
    expect(vs[0]?.message).toContain("R3 app boundary");
  });
});

describe("R4 platform access", () => {
  const graph = graphOf({
    "x/fs.ts": `import { readFile } from "node:fs/promises"; export { readFile };`,
    "x/cp.ts": `import { spawn } from "node:child_process"; export { spawn };`,
    "x/os.ts": `import os from "node:os"; export const h = os.homedir();`,
    "x/db.ts": `import { Database } from "bun:sqlite"; export { Database };`,
    "x/spawn.ts": `export const p = Bun.spawnSync(["true"]);`,
    "x/benv.ts": `export const v = Bun.env.HOME;`,
    "x/penv.ts": `export const v = process.env["HOME"];`,
    "x/clean.ts": `import { join } from "node:path"; export const j = join("a", "b");`,
    "x/exempt.test.ts": `import { readFileSync } from "node:fs"; export const v = process.env.HOME ?? readFileSync;`,
  });

  test("each kind of platform access in a non-test file is a violation", () => {
    const vs = r4PlatformAccess(graph);
    expect(keys(vs)).toEqual([
      "Bun.env x/benv.ts",
      "Bun.spawn x/spawn.ts",
      "bun:sqlite x/db.ts",
      "node:child_process x/cp.ts",
      "node:fs x/fs.ts",
      "node:os x/os.ts",
      "process.env x/penv.ts",
    ]);
    expect(vs[0]?.message).toContain("R4 platform access");
  });
});

describe("R5 size", () => {
  const lines = (n: number): string => "export const a = 1;\n".repeat(n);
  const graph = graphOf({
    "x/big.ts": lines(601),
    "x/limit.ts": lines(600),
    "x/big.test.ts": lines(900),
  });

  test("a non-test source file over 600 lines is a violation", () => {
    const vs = r5Size(graph);
    expect(keys(vs)).toEqual(["x/big.ts"]);
    expect(vs[0]?.message).toContain("R5 size");
    expect(vs[0]?.message).toContain("601");
  });
});

describe("R6 documents", () => {
  const graph = graphOf({}, [
    { path: "RULES.md", lines: 81 },
    { path: "README.md", lines: 50 },
    { path: "docs/adr/0001-x.md", lines: 61 },
    { path: "docs/adr/0002-new.md", lines: 5 },
    { path: "docs/adr/sub/deep.md", lines: 5 },
    { path: ".tools/a/b/skill.md", lines: 5 },
    { path: "notes/plan.md", lines: 5 },
  ]);
  const lineBaseline = { "README.md": 40, "docs/adr/0001-x.md": 50, ".tools/a/b/skill.md": 5, "gone.md": 3 };

  test("unlisted docs, caps and stale line entries are violations", () => {
    const vs = r6Documents(graph, fixtureLayout, lineBaseline);
    expect(keys(vs)).toEqual([
      "cap RULES.md",
      "cap docs/adr/0001-x.md",
      "cap docs/adr/0002-new.md",
      "cap gone.md",
      "docs/adr/sub/deep.md",
      "notes/plan.md",
    ]);
    for (const v of vs) expect(v.message).toContain("R6 documents");
  });
});

describe("R7 coverage counter", () => {
  test("a count below its baseline is a violation, a higher count is not", () => {
    const base = { rootTsconfig: 10, overlayTsconfig: 10, tests: 10 };
    expect(keys(r7Coverage({ rootTsconfig: 9, overlayTsconfig: 11, tests: 10 }, base))).toEqual(["rootTsconfig"]);
    expect(r7Coverage({ rootTsconfig: 12, overlayTsconfig: 10, tests: 10 }, base)).toEqual([]);
    expect(r7Coverage({ rootTsconfig: 9, overlayTsconfig: 10, tests: 10 }, base)[0]?.message).toContain("R7 coverage counter");
  });
});

describe("baseline comparison", () => {
  test("a violation not in the baseline is new, a baseline entry that no longer violates is stale", () => {
    const vs = [
      { rule: "R5" as const, key: "x/old.ts", message: "old" },
      { rule: "R5" as const, key: "x/new.ts", message: "R5 size: x/new.ts is new" },
    ];
    const result = compare("R5", vs, ["x/gone.ts", "x/old.ts"]);
    expect(result.fresh.map((v) => v.key)).toEqual(["x/new.ts"]);
    expect(result.stale).toEqual(["x/gone.ts"]);
    expect(summaryLine(result)).toBe("R5 size: 2 baseline, 1 new");
  });
});

describe("stale messages", () => {
  test("a stale R4 entry names the file and its kind", () => {
    const result = compare("R4", [], ["node:fs x/gone.ts"]);
    expect(problems(result)).toEqual([
      'R4 platform access: stale baseline entry, delete it: "x/gone.ts" in R4["node:fs"] of baseline.json.',
    ]);
  });
});
