import { describe, expect, test } from "bun:test";
import { buildGraph, isDocPath, isGenerated, isScannedSource, isTestPath, type Coverage, type Doc, type SourceText, type WorkspacePackage } from "./graph.js";
import { layout, type Layout } from "./layout.js";
import {
  compare,
  r1Door,
  r2Cycle,
  r3AppBoundary,
  r4PlatformAccess,
  r5Growth,
  r5Size,
  r6Caps,
  r6Documents,
  r7Coverage,
  r7Warnings,
  r8ComputedImport,
  r9TestImport,
  r10Layout,
  r11DomainOrder,
  r12KernelDoor,
  problems,
  summaryLine,
} from "./rules.js";

const fixtureLayout: Layout = {
  daemonRoot: "d/src",
  domains: ["a", "b"],
  nonDomains: ["fixtures"],
  overlayApp: "o",
  daemonPackage: "d",
  contracts: ["c"],
  sourceRoots: ["d", "o", "c"],
  scanRootFiles: false,
  generatedDirs: ["node_modules", "dist", "src-tauri/target"],
  allowedDocs: ["README.md", "RULES.md"],
  allowedDocFolders: ["docs/adr"],
  allowedDocTrees: [".tools"],
  rulesDoc: "RULES.md",
  rulesDocMaxLines: 80,
  rootTsconfig: "tsconfig.json",
  overlayTsconfig: "o/tsconfig.json",
  testRoots: ["d", "o"],
};

const packages: WorkspacePackage[] = [
  { name: "@w/contract", dir: "c", entry: "c/src/index.ts" },
  { name: "@w/daemon", dir: "d", entry: null },
];

function graphOf(files: Record<string, string>, docs: Doc[] = [], coverage?: Coverage) {
  const sources: SourceText[] = Object.entries(files).map(([path, text]) => ({ path, text }));
  return buildGraph(sources, packages, { docs, coverage });
}

const keys = (vs: { key: string }[]): string[] => vs.map((v) => v.key).sort();
const targets = (graph: ReturnType<typeof graphOf>, path: string): (string | null)[] =>
  graph.files.get(path)?.imports.map((i) => i.target) ?? [];

describe("scanned set", () => {
  test("every source extension under the source roots is scanned, generated output and other roots are not", () => {
    const scanned = [
      "d/src/a.ts",
      "d/src/b.tsx",
      "d/src/c.mts",
      "d/src/d.cts",
      "o/src/e.js",
      "o/src/f.mjs",
      "o/src/g.cjs",
      "o/src/h.jsx",
      "c/src/types.d.ts",
    ];
    const skipped = [
      "d/node_modules/x/index.ts",
      "o/dist/main.js",
      "o/src-tauri/target/gen.js",
      "scripts/tool.ts",
      "d/src/readme.md",
      "d/src/data.json",
      "root.ts",
    ];
    expect(scanned.filter((p) => !isScannedSource(p, fixtureLayout))).toEqual([]);
    expect(skipped.filter((p) => isScannedSource(p, fixtureLayout))).toEqual([]);
  });

  test("the real layout scans packages, apps, scripts, test-setup and source files directly in the repo root", () => {
    const scanned = [
      "packages/voice-wire/src/main.ts",
      "apps/overlay/src/main.tsx",
      "scripts/smoke/daemon-smoke.ts",
      "test-setup/dom-preload.ts",
      "smoke.test.ts",
      "eslint.config.js",
    ];
    const skipped = ["scripts/live-test.sh", "scripts/dist/a.js", "scripts/node_modules/x/index.ts", "orchestration/tool.ts", "README.md", "package.json"];
    expect(scanned.filter((p) => !isScannedSource(p, layout))).toEqual([]);
    expect(skipped.filter((p) => isScannedSource(p, layout))).toEqual([]);
  });

  test("a test file is *.test.* with any source extension", () => {
    expect(["a.test.ts", "a.test.tsx", "a.test.mts", "a.realio.test.js", "a.test.cjs"].every(isTestPath)).toBe(true);
    expect(["a.ts", "a.tests.ts", "test.ts", "a.test-helpers.ts", "a.test.md"].some(isTestPath)).toBe(false);
  });
});

describe("import resolution", () => {
  const graph = graphOf({
    "c/src/index.ts": `export const c = 1;`,
    "c/src/sub.ts": `export const s = 1;`,
    "x/plain.ts": `export const p = 1;`,
    "x/m.mts": `export const a = 1;`,
    "x/c.cts": `export = 1;`,
    "x/t.tsx": `export const t = 1;`,
    "x/dir/index.ts": `export default 1;`,
    "x/real.mjs": `export const r = 1;`,
    "x/view.tsx": `export const v = 1;`,
    "x/typeonly.ts": `export type T = 1;`,
    "x/importer.ts": [
      `export * from "./plain";`,
      `export { a } from "./m.mjs";`,
      `import c = require("./c.cjs");`,
      `const t = require("./t.js");`,
      `import d from "./dir";`,
      `import { c as w } from "@w/contract";`,
      `import { s } from "@w/contract/src/sub.js";`,
      `import "./real.mjs";`,
      `import "node:path";`,
      `import v from "./view.jsx";`,
      `export type T = import("./typeonly.js").T;`,
      "const tpl = await import(`./plain.js`);",
      "const treq = require(`./m.mjs`);",
      `export const all = [c, t, d, w, s, v, tpl, treq];`,
    ].join("\n"),
  });

  test("every import form and specifier spelling resolves to the tracked file", () => {
    expect(targets(graph, "x/importer.ts")).toEqual([
      "x/plain.ts",
      "x/m.mts",
      "x/c.cts",
      "x/t.tsx",
      "x/dir/index.ts",
      "c/src/index.ts",
      "c/src/sub.ts",
      "x/real.mjs",
      null,
      "x/view.tsx",
      "x/typeonly.ts",
      "x/plain.ts",
      "x/m.mts",
    ]);
  });

  test("a no-substitution template literal argument is an edge and also a computed import (R8)", () => {
    expect(graph.files.get("x/importer.ts")?.computed).toEqual(["import()", "require()"]);
  });
});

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
    "d/scripts/tool.ts": `export { ui } from "../../o/src/ui.js";`,
    "o/src/ui.ts": `import { app } from "../../d/src/app.js"; export const ui = app;`,
    "o/zz.ts": `import { app } from "../d/src/app.js"; export const zz = app;`,
    "o/src/pkg.ts": `import { app } from "@w/daemon/src/app.js"; export const pkg = app;`,
    "o/src/ok.ts": `import { c } from "@w/contract"; export const ok = c;`,
    "c/src/index.ts": `export const c = 1;`,
  });

  test("any import between the overlay app and the daemon package is a violation, both ways, by any path", () => {
    const vs = r3AppBoundary(graph, fixtureLayout);
    expect(keys(vs)).toEqual([
      "d/scripts/tool.ts -> o/src/ui.ts",
      "d/src/app.ts -> o/src/ui.ts",
      "o/src/pkg.ts -> d/src/app.ts",
      "o/src/ui.ts -> d/src/app.ts",
      "o/zz.ts -> d/src/app.ts",
    ]);
    expect(vs[0]?.message).toContain("R3 app boundary");
  });
});

describe("R4 platform access", () => {
  const graph = graphOf({
    "x/fs.ts": `import { readFile } from "node:fs/promises"; export { readFile };`,
    "x/barefs.ts": `import * as fs from "fs"; export { fs };`,
    "x/fsp.ts": `export { readFile } from "fs/promises";`,
    "x/reqfs.ts": `const fs = require("node:fs"); export { fs };`,
    "x/dynfs.ts": `const fs = await import("fs"); export { fs };`,
    "x/eqfs.ts": `import fs = require("fs"); export { fs };`,
    "x/typefs.ts": `import type { Stats } from "node:fs"; export type S = Stats;`,
    "x/cp.ts": `import { spawn } from "child_process"; export { spawn };`,
    "x/os.ts": `import os from "node:os"; export const h = os.homedir();`,
    "x/db.ts": `import { Database } from "bun:sqlite"; export { Database };`,
    "x/ffi.ts": `import { dlopen } from "bun:ffi"; export { dlopen };`,
    "x/bunmod.ts": `import { spawn } from "bun"; export { spawn };`,
    "x/procmod.ts": `import { env } from "node:process"; export { env };`,
    "x/spawn.ts": `export const p = Bun.spawn(["true"]);`,
    "x/benv.ts": `export const v = Bun.env.HOME;`,
    "x/belem.ts": `export const v = Bun["env"];`,
    "x/penv.ts": `export const v = process.env["HOME"];`,
    "x/pdestructure.ts": `const { env } = process; export const v = env;`,
    "x/palias.ts": `const p = process; export const v = p.argv;`,
    "x/pshorthand.ts": `export const deps = { process };`,
    "x/gtprop.ts": `export const v = globalThis.process.env;`,
    "x/gtelem.ts": `export const v = globalThis["Bun"];`,
    "x/gtdestructure.ts": `const { Bun: b } = globalThis; export const v = b;`,
    "x/globalprop.ts": `export const v = global.process.env;`,
    "x/castprop.ts": `export const v = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;`,
    "x/castbun.ts": `const bun = (globalThis as { Bun?: { env: Record<string, string | undefined> } }).Bun; export const v = bun;`,
    "x/satisfies.ts": `export const v = (globalThis satisfies object).process.env;`,
    "x/angle.ts": `export const v = (<{ Bun: unknown }>globalThis!)["Bun"];`,
    "x/castdestructure.ts": `const { process: p } = (globalThis as { process: unknown }); export const v = p;`,
    "x/metaenv.ts": `export const v = import.meta.env.HOME;`,
    "x/metaenvelem.ts": `export const v = (import.meta as { env: unknown })["env"];`,
    "x/metaenvdestructure.ts": `const { env } = import.meta; export const v = env;`,
    "x/clean.ts": [
      `import { join } from "node:path";`,
      `const o = { process: 1, Bun: 2 };`,
      `interface I { process: string; Bun: number }`,
      `export const j: I = { process: join("a", "b"), Bun: o.process + o.Bun };`,
    ].join("\n"),
    "x/exempt.test.ts": `import { readFileSync } from "node:fs"; export const v = process.env.HOME ?? Bun.env.HOME ?? readFileSync;`,
  });

  test("each spelling of platform access in a non-test file is a violation, by kind", () => {
    const vs = r4PlatformAccess(graph);
    expect(keys(vs)).toEqual([
      "bun x/angle.ts",
      "bun x/belem.ts",
      "bun x/benv.ts",
      "bun x/bunmod.ts",
      "bun x/castbun.ts",
      "bun x/gtdestructure.ts",
      "bun x/gtelem.ts",
      "bun x/spawn.ts",
      "child_process x/cp.ts",
      "ffi x/ffi.ts",
      "fs x/barefs.ts",
      "fs x/dynfs.ts",
      "fs x/eqfs.ts",
      "fs x/fs.ts",
      "fs x/fsp.ts",
      "fs x/reqfs.ts",
      "fs x/typefs.ts",
      "os x/os.ts",
      "process x/castdestructure.ts",
      "process x/castprop.ts",
      "process x/globalprop.ts",
      "process x/gtprop.ts",
      "process x/metaenv.ts",
      "process x/metaenvdestructure.ts",
      "process x/metaenvelem.ts",
      "process x/palias.ts",
      "process x/pdestructure.ts",
      "process x/penv.ts",
      "process x/procmod.ts",
      "process x/pshorthand.ts",
      "process x/satisfies.ts",
      "sqlite x/db.ts",
    ]);
    expect(vs[0]?.message).toContain("R4 platform access");
  });
});

describe("R8 computed import", () => {
  const graph = graphOf({
    "x/dyn.ts": `const name = "a"; export const m = await import(name);`,
    "x/template.test.ts": "const D = \"x\"; export const m = await import(`${D}/index.js`);",
    "x/req.ts": `const n = "a"; export const m = require(n);`,
    "x/reqalias.ts": `const r = require; export const m = r("a");`,
    "x/modreq.ts": `export const m = module.require("a");`,
    "x/creq.ts": `import { createRequire } from "node:module"; export const r = createRequire(import.meta.url);`,
    "x/metareq.ts": `export const m = import.meta.require("a");`,
    "x/metaresolve.ts": `export const p = import.meta.resolve("a");`,
    "x/metaelem.ts": `export const p = import.meta["resolve"]("a");`,
    "x/metadestructure.ts": `const { resolve } = import.meta; export const p = resolve("a");`,
    "x/metacast.ts": `export const p = (import.meta as { resolve(s: string): string }).resolve("a");`,
    "x/builtin.ts": `export const fs = process.getBuiltinModule("fs");`,
    "x/ok.ts": [
      `import a from "./a.js";`,
      `const b = await import("./b.js");`,
      `const c = require("./c.js");`,
      `export const u = import.meta.url;`,
      `export default [a, b, c];`,
    ].join("\n"),
  });

  test("an import or require without a plain string literal, and each loader escape hatch, is a violation in any file", () => {
    const vs = r8ComputedImport(graph);
    expect(keys(vs)).toEqual([
      "x/builtin.ts process.getBuiltinModule",
      "x/creq.ts createRequire",
      "x/dyn.ts import()",
      "x/metacast.ts import.meta.resolve",
      "x/metadestructure.ts import.meta.resolve",
      "x/metaelem.ts import.meta.resolve",
      "x/metareq.ts import.meta.require",
      "x/metaresolve.ts import.meta.resolve",
      "x/modreq.ts module.require",
      "x/req.ts require()",
      "x/reqalias.ts require()",
      "x/template.test.ts import()",
    ]);
    expect(vs[0]?.message).toContain("R8 computed import");
    expect(vs[0]?.message).toContain("import it with a literal path so the architecture test can see it");
  });
});

describe("R5 size", () => {
  const lines = (n: number): string => "export const a = 1;\n".repeat(n);
  const graph = graphOf({
    "x/big.ts": lines(601),
    "x/grown.mts": lines(700),
    "x/limit.ts": lines(600),
    "x/big.test.ts": lines(900),
  });

  test("a non-test source file of any extension over 600 lines is a violation", () => {
    const vs = r5Size(graph);
    expect(keys(vs)).toEqual(["x/big.ts", "x/grown.mts"]);
    expect(vs[0]?.message).toContain("R5 size");
    expect(vs[0]?.message).toContain("601");
  });

  test("a baselined file growing by exactly one line is a violation", () => {
    const grown = r5Growth(graphOf({ "x/plusone.ts": lines(651) }), { "x/plusone.ts": 650 });
    expect(keys(grown)).toEqual(["grown x/plusone.ts"]);
    expect(r5Growth(graphOf({ "x/same.ts": lines(650) }), { "x/same.ts": 650 })).toEqual([]);
  });

  test("a baselined file may not grow past its recorded line count, whatever the baseline lists", () => {
    const lineBaseline = { "x/big.ts": 601, "x/grown.mts": 650 };
    const grown = r5Growth(graph, lineBaseline);
    expect(keys(grown)).toEqual(["grown x/grown.mts"]);
    expect(grown[0]?.message).toContain("R5 size");
    expect(grown[0]?.message).toContain("650");
    const result = compare("R5", r5Size(graph), Object.keys(lineBaseline), grown);
    expect(result.fresh.map((v) => v.key)).toEqual(["grown x/grown.mts"]);
    expect(summaryLine(result)).toBe("R5 size: 2 baseline, 1 new");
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
    { path: "notes/upper.MD", lines: 5 },
    { path: "notes/page.mdx", lines: 5 },
    { path: "notes/long.Markdown", lines: 5 },
  ]);
  const lineBaseline = { "README.md": 40, "docs/adr/0001-x.md": 50, ".tools/a/b/skill.md": 5, "gone.md": 3 };

  test("a document is .md, .mdx or .markdown in any letter case", () => {
    expect(["a.md", "a.MD", "b.mdx", "c.Markdown", "d/e.MARKDOWN"].every(isDocPath)).toBe(true);
    expect(["a.mdc", "a.md.ts", "readme", "a.txt"].some(isDocPath)).toBe(false);
  });

  test("an unlisted document is a violation", () => {
    const vs = r6Documents(graph, fixtureLayout);
    expect(keys(vs)).toEqual(["docs/adr/sub/deep.md", "notes/long.Markdown", "notes/page.mdx", "notes/plan.md", "notes/upper.MD"]);
    for (const v of vs) expect(v.message).toContain("R6 documents");
  });

  test("caps, missing and stale line entries are violations that no baseline entry can excuse", () => {
    const caps = r6Caps(graph, fixtureLayout, lineBaseline);
    expect(keys(caps)).toEqual(["cap RULES.md", "cap docs/adr/0001-x.md", "cap docs/adr/0002-new.md", "cap gone.md"]);
    for (const v of caps) expect(v.message).toContain("R6 documents");
    const excuses = [...keys(caps), ...keys(r6Documents(graph, fixtureLayout))];
    const result = compare("R6", r6Documents(graph, fixtureLayout), excuses, caps);
    expect(result.fresh.map((v) => v.key).sort()).toEqual(keys(caps));
  });
});

describe("R7 coverage counter", () => {
  const base = { rootTsconfig: 10, overlayTsconfig: 20, tests: 30 };

  test("each counter below its baseline is a violation on its own", () => {
    expect(keys(r7Coverage({ rootTsconfig: 9, overlayTsconfig: 20, tests: 30 }, base))).toEqual(["rootTsconfig"]);
    expect(keys(r7Coverage({ rootTsconfig: 10, overlayTsconfig: 19, tests: 30 }, base))).toEqual(["overlayTsconfig"]);
    expect(keys(r7Coverage({ rootTsconfig: 10, overlayTsconfig: 20, tests: 29 }, base))).toEqual(["tests"]);
    expect(r7Coverage({ rootTsconfig: 9, overlayTsconfig: 20, tests: 30 }, base)[0]?.message).toContain("R7 coverage counter");
  });

  test("growth of any size is no violation", () => {
    expect(r7Coverage({ rootTsconfig: 36, overlayTsconfig: 46, tests: 5000 }, base)).toEqual([]);
  });

  test("each counter more than 25 above its baseline warns on its own, up to 25 above does not", () => {
    expect(r7Warnings({ rootTsconfig: 35, overlayTsconfig: 45, tests: 55 }, base)).toEqual([]);
    const only = (coverage: typeof base) => {
      const warnings = r7Warnings(coverage, base);
      expect(warnings).toHaveLength(1);
      return warnings[0];
    };
    expect(only({ rootTsconfig: 36, overlayTsconfig: 20, tests: 30 })).toContain("root tsconfig include matches 36 files");
    expect(only({ rootTsconfig: 10, overlayTsconfig: 46, tests: 30 })).toContain("overlay tsconfig include matches 46 files");
    expect(only({ rootTsconfig: 10, overlayTsconfig: 20, tests: 56 })).toContain("raise the R7 baseline to 56");
  });

  test("a counter below its baseline is a violation while another one only warns", () => {
    const mixed = { rootTsconfig: 9, overlayTsconfig: 46, tests: 30 };
    expect(keys(r7Coverage(mixed, base))).toEqual(["rootTsconfig"]);
    expect(r7Warnings(mixed, base)).toHaveLength(1);
  });
});

describe("R9 test import", () => {
  const graph = graphOf({
    "x/helper.test.ts": `export const h = 1;`,
    "x/other.test.ts": `import { h } from "./helper.test.js"; export const o = h;`,
    "x/prod.ts": `export { h } from "./helper.test.js";`,
    "x/prod2.ts": `const m = await import("./helper.test"); export default m;`,
  });

  test("a non-test file importing a test file is a violation, a test importing a test is not", () => {
    const vs = r9TestImport(graph);
    expect(keys(vs)).toEqual(["x/prod.ts -> x/helper.test.ts", "x/prod2.ts -> x/helper.test.ts"]);
    expect(vs[0]?.message).toContain("R9 test import");
  });
});

describe("R10 layout", () => {
  test("an unlisted folder under the daemon domain root and a tracked symlink are violations", () => {
    const graph = buildGraph([], packages, {
      tracked: ["d/src/a/x.ts", "d/src/b/y.ts", "d/src/fixtures/z.json", "d/src/stray/deep/q.ts", "d/src/top.ts", "d/other/w.ts"],
      symlinks: ["o/src/link.ts", "notes/link"],
    });
    const vs = r10Layout(graph, fixtureLayout);
    expect(keys(vs)).toEqual(["folder d/src/stray", "symlink o/src/link.ts"]);
    for (const v of vs) expect(v.message).toContain("R10 layout");
  });
});

describe("R10 layout, app-level root", () => {
  test("a folder under the app root is a violation unless listed in appFolders", () => {
    const graph = buildGraph([], packages, {
      tracked: ["d/app/main.ts", "d/app/stray/x.ts", "d/app/ok/y.ts", "d/src/a/x.ts"],
      symlinks: [],
    });
    const withApp: Layout = { ...fixtureLayout, appRoot: "d/app", appFolders: ["ok"] };
    const vs = r10Layout(graph, withApp);
    expect(keys(vs)).toEqual(["folder d/app/stray"]);
    expect(vs[0]?.message).toContain("appFolders");
  });

  test("a folder directly under the daemon package is a violation unless listed in packageFolders", () => {
    const graph = buildGraph([], packages, {
      tracked: ["d/package.json", "d/src/a/x.ts", "d/lib/z.ts", "d/scripts/s.ts"],
      symlinks: [],
    });
    const withPkg: Layout = { ...fixtureLayout, daemonPackage: "d", packageFolders: ["src", "scripts"] };
    expect(keys(r10Layout(graph, withPkg))).toEqual(["folder d/lib"]);
  });

  test("the real layout guards apps/daemon/src and the folders of apps/daemon", () => {
    expect(layout.appRoot).toBe("apps/daemon/src");
    expect(layout.packageFolders).toEqual(["domains", "scripts", "src"]);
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
    const result = compare("R4", [], ["fs x/gone.ts"]);
    expect(problems(result)).toEqual([
      'R4 platform access: stale baseline entry, delete it: "x/gone.ts" in R4["fs"] of baseline.json.',
    ]);
  });
});

describe("R4 platform access, kernel", () => {
  const withKernel: Layout = { ...fixtureLayout, kernel: "k" };
  const access = `import { readFileSync } from "node:fs"; export const v = process.env.HOME ?? readFileSync;`;
  const graph = graphOf({
    "k/src/files.ts": access,
    "k/src/deep/spawn.ts": `export const p = Bun.spawn(["true"]);`,
    "k/src/files.test.ts": access,
    "d/src/a/x.ts": access,
    "d/src/app.ts": access,
    "c/src/x.ts": access,
    "kx/src/near.ts": access,
  });

  test("a kernel file reaching the platform is not a violation; the same access anywhere else still is", () => {
    const vs = r4PlatformAccess(graph, withKernel);
    expect(keys(vs)).toEqual([
      "fs c/src/x.ts",
      "fs d/src/a/x.ts",
      "fs d/src/app.ts",
      "fs kx/src/near.ts",
      "process c/src/x.ts",
      "process d/src/a/x.ts",
      "process d/src/app.ts",
      "process kx/src/near.ts",
    ]);
    expect(vs[0]?.message).toContain("R4 platform access");
    expect(vs[0]?.message).toContain("reach the platform through @agentic/kernel (k)");
  });

  test("a kernel test file is not counted, as no test file is", () => {
    expect(keys(r4PlatformAccess(graph, withKernel)).some((k) => k.includes("k/src/files.test.ts"))).toBe(false);
    expect(keys(r4PlatformAccess(graph)).some((k) => k.includes("k/src/files.test.ts"))).toBe(false);
  });

  test("without a kernel in the layout every non-test file counts", () => {
    expect(keys(r4PlatformAccess(graph, fixtureLayout))).toContain("fs k/src/files.ts");
    expect(keys(r4PlatformAccess(graph))).toContain("bun k/src/deep/spawn.ts");
  });

  test("the real layout exempts packages/kernel", () => {
    expect(layout.kernel).toBe("packages/kernel");
  });
});

describe("R11 domain order", () => {
  const ordered: Layout = { ...fixtureLayout, domains: ["a", "b", "c"], domainOrder: ["a", "b", "c"] };
  const graph = graphOf({
    "d/src/a/index.ts": `export const a = 1;`,
    "d/src/a/up.ts": `import { b } from "../b/index.js"; export const u = b;`,
    "d/src/a/uptype.ts": `import type { B } from "../b/types.js"; export type U = B;`,
    "d/src/a/updyn.ts": `const m = await import("../c/index.js"); export default m;`,
    "d/src/a/up.test.ts": `import { c } from "../c/index.js"; export const t = c;`,
    "d/src/a/same.ts": `import { a } from "./index.js"; export const s = a;`,
    "d/src/b/index.ts": `import { a } from "../a/index.js"; export const b = a;`,
    "d/src/b/types.ts": `export type B = number;`,
    "d/src/c/index.ts": `import type { B } from "../b/types.js"; import { a } from "../a/index.js"; export const c: B = a;`,
    "d/src/app.ts": `import { c } from "./c/index.js"; import { a } from "./a/index.js"; export const app = [a, c];`,
  });

  test("an import into a higher domain is a violation: value, type-only, dynamic, and from a test", () => {
    const vs = r11DomainOrder(graph, ordered);
    expect(keys(vs)).toEqual([
      "d/src/a/up.test.ts -> d/src/c/index.ts",
      "d/src/a/up.ts -> d/src/b/index.ts",
      "d/src/a/updyn.ts -> d/src/c/index.ts",
      "d/src/a/uptype.ts -> d/src/b/types.ts",
    ]);
    const msg = vs.find((v) => v.key === "d/src/a/up.ts -> d/src/b/index.ts")?.message ?? "";
    expect(msg).toContain("R11 domain order");
    expect(msg).toContain('higher domain "b"');
    expect(msg).toContain("depend downward only");
    expect(msg).toContain("pass it in from the composition root");
  });

  test("downward, same-domain and app-level imports are not violations", () => {
    const flagged = keys(r11DomainOrder(graph, ordered));
    for (const from of ["d/src/b/index.ts", "d/src/c/index.ts", "d/src/a/same.ts", "d/src/app.ts"]) {
      expect(flagged.filter((k) => k.startsWith(`${from} `))).toEqual([]);
    }
  });

  test("a domain missing from the order, listed or only on disk, is a violation that says to add it", () => {
    const partial: Layout = { ...ordered, domainOrder: ["a", "b"] };
    const onDisk = buildGraph([], packages, { tracked: ["d/src/a/x.ts", "d/src/c/y.ts", "d/src/fresh/z.ts", "d/src/fixtures/f.json", "d/src/top.ts"] });
    const vs = r11DomainOrder(onDisk, partial);
    expect(keys(vs)).toEqual(["unordered c", "unordered fresh"]);
    for (const v of vs) expect(v.message).toContain("add it to the order");
    expect(keys(r11DomainOrder(onDisk, { ...ordered, domainOrder: undefined }))).toEqual(["unordered a", "unordered b", "unordered c", "unordered fresh"]);
  });

  test("baselined violations are suppressed, a new one is not, a fixed one is stale", () => {
    const vs = r11DomainOrder(graph, ordered);
    const base = ["d/src/a/up.ts -> d/src/b/index.ts", "d/src/a/uptype.ts -> d/src/b/types.ts", "d/src/a/updyn.ts -> d/src/c/index.ts", "d/src/gone.ts -> d/src/b/index.ts"];
    const result = compare("R11", vs, base);
    expect(result.fresh.map((v) => v.key)).toEqual(["d/src/a/up.test.ts -> d/src/c/index.ts"]);
    expect(result.stale).toEqual(["d/src/gone.ts -> d/src/b/index.ts"]);
    expect(summaryLine(result)).toBe("R11 domain order: 4 baseline, 1 new");
    expect(problems(result)).toContain('R11 domain order: stale baseline entry, delete it: "d/src/gone.ts -> d/src/b/index.ts" in R11 of baseline.json.');
  });

  test("the real layout orders every domain, lowest first", () => {
    expect(layout.domainOrder).toEqual(["secrets", "models", "memory", "connectors", "settings", "providers", "screen", "voice", "bridge", "proactivity", "projects", "tasks", "rituals", "evals"]);
    expect([...(layout.domainOrder ?? [])].sort()).toEqual([...layout.domains].sort());
  });
});

describe("scanned set, generated output only where a build writes it", () => {
  test("a generated folder name directly in the repo root, a source root or a package folder is skipped", () => {
    const skipped = ["dist/a.js", "out/a.ts", "apps/out/a.ts", "apps/daemon/out/a.ts", "apps/overlay/dist/main.js", "apps/overlay/src-tauri/target/x.js", "packages/e2e/build/a.ts", "packages/kernel/node_modules/x/index.ts"];
    expect(skipped.filter((p) => !isGenerated(p, layout))).toEqual([]);
    expect(skipped.filter((p) => isScannedSource(p, layout))).toEqual([]);
  });

  test("a folder named like build output deeper in the tree is source, and scanned", () => {
    const scanned = [
      "apps/daemon/domains/projects/out/escape.ts",
      "apps/daemon/domains/out/x.ts",
      "apps/daemon/src/dist/x.ts",
      "packages/kernel/src/build/x.ts",
      "packages/e2e/src/node_modules/x.ts",
      "apps/overlay/src/src-tauri/target/x.ts",
    ];
    expect(scanned.filter((p) => isGenerated(p, layout))).toEqual([]);
    expect(scanned.filter((p) => !isScannedSource(p, layout))).toEqual([]);
  });

  test("a file in such a deep folder is held to the rules like any other", () => {
    const graph = graphOf({ "d/src/a/dist/x.ts": `import { readFileSync } from "node:fs"; export { readFileSync };` });
    expect(isScannedSource("d/src/a/dist/x.ts", fixtureLayout)).toBe(true);
    expect(keys(r4PlatformAccess(graph))).toEqual(["fs d/src/a/dist/x.ts"]);
  });
});

describe("R4 platform access, network and workers", () => {
  const graph = graphOf({
    "x/net.ts": `import { createServer } from "node:net"; export { createServer };`,
    "x/barenet.ts": `import * as net from "net"; export { net };`,
    "x/http.ts": `import { createServer } from "node:http"; export { createServer };`,
    "x/barehttp.ts": `export { request } from "http";`,
    "x/https.ts": `import https from "node:https"; export { https };`,
    "x/http2.ts": `const h2 = require("node:http2"); export { h2 };`,
    "x/dgram.ts": `const d = await import("dgram"); export { d };`,
    "x/tls.ts": `import tls = require("node:tls"); export { tls };`,
    "x/typetls.ts": `import type { TLSSocket } from "tls"; export type T = TLSSocket;`,
    "x/worker.ts": `import { Worker } from "node:worker_threads"; export { Worker };`,
    "x/bareworker.ts": `export { parentPort } from "worker_threads";`,
    "x/webworker.ts": `export const w = new Worker("./job.ts");`,
    "x/serve.ts": `export const s = Bun.serve({ port: 0, fetch: () => new Response("") });`,
    "x/listen.ts": `export const l = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });`,
    "x/connect.ts": `export const c = await Bun.connect({ hostname: "127.0.0.1", port: 1, socket: { data() {} } });`,
    "x/udp.ts": `export const u = await Bun.udpSocket({});`,
    "x/bunserve.ts": `import { serve } from "bun"; export const s = serve;`,
    "x/notnode.ts": `import x from "node:netx"; import y from "@w/http"; export const v = [x, y];`,
    "x/clean.ts": `const o = { Worker: 1, net: 2 }; export const v = o.Worker + o.net;`,
    "x/net.test.ts": `import { createServer } from "node:net"; export const s = [createServer, Bun.serve, new Worker("x")];`,
  });

  test("each network and worker module, with or without node:, and each Bun socket entry point is a violation", () => {
    expect(keys(r4PlatformAccess(graph))).toEqual([
      "bun x/bunserve.ts",
      "bun x/connect.ts",
      "bun x/listen.ts",
      "bun x/serve.ts",
      "bun x/udp.ts",
      "network x/barehttp.ts",
      "network x/barenet.ts",
      "network x/dgram.ts",
      "network x/http.ts",
      "network x/http2.ts",
      "network x/https.ts",
      "network x/net.ts",
      "network x/tls.ts",
      "network x/typetls.ts",
      "worker x/bareworker.ts",
      "worker x/webworker.ts",
      "worker x/worker.ts",
    ]);
  });

  test("the kernel may reach the network and start workers; the same file outside it may not", () => {
    const withKernel: Layout = { ...fixtureLayout, kernel: "k" };
    const access = `import { createServer } from "node:net"; import { Worker } from "node:worker_threads"; export const v = [createServer, Worker, Bun.listen];`;
    const vs = r4PlatformAccess(graphOf({ "k/src/socket.ts": access, "d/src/a/socket.ts": access }), withKernel);
    expect(keys(vs)).toEqual(["bun d/src/a/socket.ts", "network d/src/a/socket.ts", "worker d/src/a/socket.ts"]);
    expect(vs.find((v) => v.key === "network d/src/a/socket.ts")?.message).toContain("d/src/a/socket.ts uses network");
  });
});

describe("R12 kernel door", () => {
  const withKernel: Layout = { ...fixtureLayout, kernel: "k", kernelDoor: "k/src/index.ts" };
  const kernelPackages: WorkspacePackage[] = [...packages, { name: "@w/kernel", dir: "k", entry: "k/src/index.ts" }];
  const sources: SourceText[] = Object.entries({
    "k/src/index.ts": `export * from "./platform/files.js";`,
    "k/src/platform/files.ts": `import { token } from "../auth/token.js"; export const files = token;`,
    "k/src/auth/token.ts": `export const token = 1;`,
    "k/src/auth/token.test.ts": `import { files } from "../platform/files.js"; export const t = files;`,
    "k/test/helper.ts": `import { token } from "../src/auth/token.js"; export const h = token;`,
    "d/src/a/door.ts": `import { files } from "../../../k/src/index.js"; export const ok = files;`,
    "d/src/a/pkg.ts": `import { files } from "@w/kernel"; export const ok = files;`,
    "d/src/a/bad.ts": `import { files } from "../../../k/src/platform/files.js"; export const bad = files;`,
    "d/src/a/subpath.ts": `import { token } from "@w/kernel/src/auth/token.js"; export const bad = token;`,
    "d/src/a/bad.test.ts": `import type { token } from "../../../k/src/auth/token.js"; export type T = typeof token;`,
    "o/src/dyn.ts": `const m = await import("../../k/test/helper.js"); export default m;`,
    "c/src/x.ts": `import { token } from "../../k/src/auth/token.js"; export const c = token;`,
  }).map(([path, text]) => ({ path, text }));
  const graph = buildGraph(sources, kernelPackages);

  test("an import past the kernel entry is a violation, from any file outside the kernel, by any path", () => {
    const vs = r12KernelDoor(graph, withKernel);
    expect(keys(vs)).toEqual([
      "c/src/x.ts -> k/src/auth/token.ts",
      "d/src/a/bad.test.ts -> k/src/auth/token.ts",
      "d/src/a/bad.ts -> k/src/platform/files.ts",
      "d/src/a/subpath.ts -> k/src/auth/token.ts",
      "o/src/dyn.ts -> k/test/helper.ts",
    ]);
    const msg = vs.find((v) => v.key === "d/src/a/bad.ts -> k/src/platform/files.ts")?.message ?? "";
    expect(msg).toContain("R12 kernel door");
    expect(msg).toContain("d/src/a/bad.ts");
    expect(msg).toContain("k/src/index.ts");
  });

  test("the kernel entry, by path or by package name, and imports inside the kernel are not violations", () => {
    const flagged = keys(r12KernelDoor(graph, withKernel));
    for (const from of ["d/src/a/door.ts", "d/src/a/pkg.ts", "k/src/index.ts", "k/src/platform/files.ts", "k/src/auth/token.test.ts", "k/test/helper.ts"]) {
      expect(flagged.filter((k) => k.startsWith(`${from} `))).toEqual([]);
    }
  });

  test("without a kernel door in the layout nothing is reported", () => {
    expect(r12KernelDoor(graph, fixtureLayout)).toEqual([]);
    expect(r12KernelDoor(graph, { kernel: "k" })).toEqual([]);
  });

  test("the real layout names packages/kernel/src/index.ts as the kernel door", () => {
    expect(layout.kernel).toBe("packages/kernel");
    expect(layout.kernelDoor).toBe("packages/kernel/src/index.ts");
  });
});
