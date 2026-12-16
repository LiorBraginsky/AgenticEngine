/** R3's package direction and R4's kernel exemption, on fixture graphs. */
import { describe, expect, test } from "bun:test";
import { buildGraph, type SourceText, type WorkspacePackage } from "./graph.js";
import { layout, type Layout } from "./layout.js";
import { r3AppBoundary, r4PlatformAccess } from "./rules.js";

const fixtureLayout: Layout = {
  ...layout,
  daemonRoot: "d/src",
  domains: ["a"],
  overlayApp: "o",
  daemonPackage: "d",
  contracts: ["c", "w"],
  kernel: "k",
  sourceRoots: ["d", "o", "c", "w", "k"],
};

const packages: WorkspacePackage[] = [
  { name: "@w/contract", dir: "c", entry: "c/src/index.ts" },
  { name: "@w/wire", dir: "w", entry: "w/src/index.ts" },
  { name: "@w/kernel", dir: "k", entry: "k/src/index.ts" },
];

const graphOf = (files: Record<string, string>) =>
  buildGraph(Object.entries(files).map(([path, text]): SourceText => ({ path, text })), packages);
const keys = (vs: { key: string }[]): string[] => vs.map((v) => v.key).sort();

describe("R3 package direction", () => {
  const graph = graphOf({
    "c/src/index.ts": `export * from "./table.js";`,
    "c/src/table.ts": `export const t = 1;`,
    "c/src/bad.ts": `import { w } from "@w/wire"; export const b = w;`,
    "w/src/index.ts": `import { a } from "../../d/src/a/index.js"; export const w = a;`,
    "k/src/index.ts": `import { t } from "@w/contract"; import { r } from "./router.js"; export const k = t + r;`,
    "k/src/router.ts": `export const r = 1;`,
    "k/src/bad.ts": `import { a } from "../../d/src/a/index.js"; export const b = a;`,
    "d/src/a/index.ts": `import { k } from "@w/kernel"; export const a = k;`,
  });

  test("a contracts package imports nothing outside itself; the kernel imports only itself and contracts", () => {
    expect(keys(r3AppBoundary(graph, fixtureLayout))).toEqual([
      "c/src/bad.ts -> w/src/index.ts",
      "k/src/bad.ts -> d/src/a/index.ts",
      "w/src/index.ts -> d/src/a/index.ts",
    ]);
  });

  test("without a kernel in the layout only the contracts rule applies", () => {
    const noKernel: Layout = { ...fixtureLayout, kernel: undefined };
    expect(keys(r3AppBoundary(graph, noKernel))).toEqual(["c/src/bad.ts -> w/src/index.ts", "w/src/index.ts -> d/src/a/index.ts"]);
  });

  test("the real layout names the kernel and the contracts packages", () => {
    expect(layout.kernel).toBe("packages/kernel");
    expect(layout.contracts).toContain("packages/contracts");
  });
});

describe("R4 kernel exemption", () => {
  const graph = graphOf({
    "k/src/files.ts": `import { readFileSync } from "node:fs"; export const f = readFileSync;`,
    "d/src/a/files.ts": `import { readFileSync } from "node:fs"; export const f = readFileSync;`,
  });

  test("platform access in the kernel is not counted; elsewhere it is", () => {
    expect(keys(r4PlatformAccess(graph, fixtureLayout))).toEqual(["fs d/src/a/files.ts"]);
    expect(keys(r4PlatformAccess(graph, {}))).toEqual(["fs d/src/a/files.ts", "fs k/src/files.ts"]);
  });
});
