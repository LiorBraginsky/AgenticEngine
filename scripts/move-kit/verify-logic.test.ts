import { describe, expect, test } from "bun:test";
import { compareConfig, compareSource, pathOnlyChange } from "./verify-logic.js";

describe("verify-pure's path rule", () => {
  test("path words may change when they keep their last segment; anything else may not", () => {
    expect(pathOnlyChange(`"../index.js"`, `"../../src/index.js"`)).toBeNull();
    expect(pathOnlyChange("bun run --cwd packages/daemon x && bun packages/daemon/scripts/a.ts", "bun run --cwd apps/daemon x && bun apps/daemon/scripts/a.ts")).toBeNull();
    expect(pathOnlyChange(`"memory"`, `"../domains/memory"`)).toBeNull();
    expect(pathOnlyChange(`"dev"`, `"start"`)).toContain("non-path word");
    expect(pathOnlyChange(`"../a.js"`, `"../b.js"`)).toContain("last segment");
    expect(pathOnlyChange("x y", "x  y")).toContain("separator");
  });

  test("a code file: specifier and comment changes pass, an operator or identifier change does not", () => {
    const before = `import { a } from "../a.js"; // packages/daemon/src/a.ts\nexport const b = a + 1;\n`;
    expect(compareSource("x.ts", before, `import { a } from "../../src/a.js"; // apps/daemon/src/a.ts\nexport const b = a + 1;\n`)).toEqual([]);
    expect(compareSource("x.ts", before, `import { a } from "../a.js"; // packages/daemon/src/a.ts\nexport const b = a - 1;\n`)[0]).toContain("token kind changed");
    expect(compareSource("x.ts", before, `import { a } from "../a.js"; // packages/daemon/src/a.ts\nexport const c = a + 1;\n`)[0]).toContain("code changed");
  });
});

describe("verify-pure on a folder kept in segments", () => {
  test("segments may change when the joined path keeps its last segment", () => {
    const before = `const D = ["..", "..", "packages", "daemon", "src"].join("/");\n`;
    expect(compareSource("x.ts", before, `const D = ["..", "..", "apps", "daemon", "src"].join("/");\n`)).toEqual([]);
    expect(compareSource("x.ts", before, `const D = ["..", "..", "apps", "daemon", "lib"].join("/");\n`).join("\n")).toContain("last segment");
  });
});

describe("verify-pure's config rule", () => {
  test("a string list may grow, shrink or change; code tokens and single strings follow the path rule", () => {
    const before = `export default [{ files: ["packages/daemon/src/**/*.ts"], message: "see packages/daemon/src/x" }];\n`;
    expect(compareConfig("eslint.config.js", before, `export default [{ files: ["apps/daemon/src/**/*.ts", "apps/daemon/domains/**/*.ts"], message: "see apps/daemon/src/x" }];\n`)).toEqual([]);
    expect(compareConfig("eslint.config.js", before, `export default [{ files: [], message: "see apps/daemon/src/x" }];\n`)).toEqual([]);
    expect(compareConfig("eslint.config.js", before, `export default [{ files: ["apps/daemon/src/**/*.ts"], message: "see nothing" }];\n`)[0]).toContain("last segment");
    expect(compareConfig("eslint.config.js", before, `export default [{ rules: ["apps/daemon/src/**/*.ts"], message: "see apps/daemon/src/x" }];\n`)[0]).toContain("changed");
  });
});
