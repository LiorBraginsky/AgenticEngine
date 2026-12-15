import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { assertFlatLayout, baselineCounts, rewriteBaseline, rewriteBaselineValue, rewriteBunLock, rewriteEslintConfig, rewriteLayout, rewriteTsconfig, type Json } from "./config-rewrite.js";
import { MAPPING, type MapEntry } from "./mapping.js";
import { createMapper } from "./paths.js";

const mapper = createMapper();
const ROOT = posix.resolve(import.meta.dir, "../..");

const LAYOUT = `export const layout: Layout = {
  daemonRoot: "packages/daemon/src",
  domains: [
    "bridge",
    "models",
    "providers",
    "secrets",
  ],
  nonDomains: [],
  overlayApp: "apps/overlay",
  daemonPackage: "packages/daemon",
  contracts: ["packages/protocol", "packages/voice-wire"],
};
`;

const BASELINE: Record<string, Json> = {
  R1: [
    "apps/overlay/src/gallery.ts -> packages/daemon/src/secrets/cloud-secrets.ts",
    "packages/daemon/scripts/a.ts -> packages/daemon/src/providers/provider.ts",
  ],
  R2: ["bridge <-> secrets", "models <-> providers"],
  R3: [],
  R4: { fs: ["packages/daemon/src/index.ts", "scripts/smoke/daemon-smoke.ts"], os: [], child_process: [], sqlite: [], process: [], bun: [] },
  R5: { "packages/daemon/src/index.ts": 900 },
  R6: { outside: [], lines: { "README.md": 48 } },
  R7: { rootTsconfig: 1, overlayTsconfig: 2, tests: 3 },
  R8: ["packages/daemon/src/session.ts import()"],
  R9: [],
  R10: [],
};

describe("baseline.json", () => {
  test("every path goes through the mapping, R2 domain names stay, lists re-sorted", () => {
    const next = rewriteBaselineValue(mapper, BASELINE);
    expect(next.R1).toEqual([
      "apps/daemon/scripts/a.ts -> apps/daemon/domains/providers/provider.ts",
      "apps/overlay/src/gallery.ts -> apps/daemon/domains/secrets/cloud-secrets.ts",
    ]);
    expect(next.R2).toEqual(["bridge <-> secrets", "models <-> providers"]);
    expect((next.R4 as Record<string, Json>).fs).toEqual(["apps/daemon/src/index.ts", "scripts/smoke/daemon-smoke.ts"]);
    expect(next.R5).toEqual({ "apps/daemon/src/index.ts": 900 });
    expect(next.R7).toEqual(BASELINE.R7);
    expect(next.R8).toEqual(["apps/daemon/src/session.ts import()"]);
    expect(baselineCounts(next)).toEqual(baselineCounts(BASELINE));
  });

  test("the real baseline keeps its number of entries per rule", () => {
    const text = readFileSync(posix.join(ROOT, "packages/e2e/src/arch/baseline.json"), "utf8");
    const out = rewriteBaseline(mapper, text);
    expect(baselineCounts(JSON.parse(out.text) as Record<string, Json>)).toEqual(baselineCounts(JSON.parse(text) as Record<string, Json>));
  });

  test("a mapping that folds two entries into one is refused, not silently shrunk", () => {
    const folding: MapEntry[] = MAPPING.map((e) => (e.from.endsWith("/providers") ? { from: e.from, to: "apps/daemon/domains/models" } : e));
    const text = `${JSON.stringify({ ...BASELINE, R1: ["x.ts -> packages/daemon/src/models/a.ts", "x.ts -> packages/daemon/src/providers/a.ts"] }, null, 2)}\n`;
    expect(() => rewriteBaseline(createMapper(folding), text)).toThrow(/R1 has 2 entries before and 1 after/);
  });
});

describe("layout.ts", () => {
  test("only daemonRoot and the package path change; domains and nonDomains keep their names, nothing is added", () => {
    const out = rewriteLayout(mapper, LAYOUT);
    expect(out.text).toBe(LAYOUT.replace(`daemonRoot: "packages/daemon/src"`, `daemonRoot: "apps/daemon/domains"`).replace(`daemonPackage: "packages/daemon"`, `daemonPackage: "apps/daemon"`));
  });

  test("the real layout.ts: the domain list is the same before and after", () => {
    const text = readFileSync(posix.join(ROOT, "packages/e2e/src/arch/layout.ts"), "utf8");
    const out = rewriteLayout(mapper, text).text;
    const block = (t: string, key: string): string => t.slice(t.indexOf(`${key}: [`), t.indexOf("]", t.indexOf(`${key}: [`)) + 1);
    expect(block(out, "domains")).toBe(block(text, "domains"));
    expect(block(out, "nonDomains")).toBe(block(text, "nonDomains"));
    expect(out).toContain(`daemonRoot: "apps/daemon/domains"`);
  });

  test("a mapping that groups or renames a domain folder is refused", () => {
    const grouping: MapEntry[] = MAPPING.map((e) => (e.from.endsWith("/src/bridge") ? { from: e.from, to: "apps/daemon/domains/external-agents/bridge" } : e));
    expect(() => assertFlatLayout(createMapper(grouping), "packages/daemon/src", ["bridge", "models"])).toThrow(/external-agents\/bridge, not apps\/daemon\/domains\/bridge/);
    expect(() => rewriteLayout(createMapper(grouping), LAYOUT)).toThrow(/adds no grouping/);
    expect(() => assertFlatLayout(mapper, "packages/daemon/src", ["bridge", "models"])).not.toThrow();
  });
});

describe("bun.lock", () => {
  test("the workspace path follows the move and the workspaces are re-sorted as bun install writes them", () => {
    const lock = [
      "{",
      '  "lockfileVersion": 1,',
      '  "workspaces": {',
      '    "": {',
      '      "name": "root",',
      "    },",
      '    "apps/overlay": {',
      '      "name": "@x/overlay",',
      "    },",
      '    "packages/daemon": {',
      '      "name": "@x/daemon",',
      '      "dependencies": {',
      '        "zod": "^3.23.0",',
      "      },",
      "    },",
      '    "packages/e2e": {',
      '      "name": "@x/e2e",',
      "    },",
      "  },",
      '  "packages": {',
      '    "@x/daemon": ["@x/daemon@workspace:packages/daemon"],',
      "  }",
      "}",
      "",
    ].join("\n");
    const out = rewriteBunLock(mapper, lock).text.split("\n");
    expect(out.slice(3, 19)).toEqual([
      '    "": {',
      '      "name": "root",',
      "    },",
      '    "apps/daemon": {',
      '      "name": "@x/daemon",',
      '      "dependencies": {',
      '        "zod": "^3.23.0",',
      "      },",
      "    },",
      '    "apps/overlay": {',
      '      "name": "@x/overlay",',
      "    },",
      '    "packages/e2e": {',
      '      "name": "@x/e2e",',
      "    },",
      "  },",
    ]);
    expect(out).toContain('    "@x/daemon": ["@x/daemon@workspace:apps/daemon"],');
    expect(out.length).toBe(lock.split("\n").length);
  });
});

describe("tsconfig and ESLint", () => {
  const files = ["packages/daemon/src/index.ts", "packages/daemon/src/memory/store.ts", "packages/daemon/scripts/s.ts", "packages/daemon/tsconfig.json", "packages/protocol/src/i.ts"];

  test("a package tsconfig gains the domains folder; its extends path still resolves", () => {
    const text = `{ "extends": "../../tsconfig.base.json", "include": ["src/**/*.ts", "scripts/**/*.ts"] }\n`;
    expect(rewriteTsconfig(mapper, "packages/daemon/tsconfig.json", text, files).text).toBe(
      `{ "extends": "../../tsconfig.base.json", "include": ["src/**/*.ts", "domains/**/*.ts", "scripts/**/*.ts"] }\n`,
    );
  });

  test("ESLint files/ignores lists and messages follow the move", () => {
    const text = `export default [{ files: ["packages/daemon/src/**/*.ts"], ignores: ["packages/daemon/src/memory/**"], message: "see packages/daemon/src/memory/" }];\n`;
    expect(rewriteEslintConfig(mapper, "eslint.config.js", text, files).text).toBe(
      `export default [{ files: ["apps/daemon/domains/**/*.ts", "apps/daemon/src/**/*.ts"], ignores: ["apps/daemon/domains/memory/**"], message: "see apps/daemon/domains/memory/" }];\n`,
    );
  });
});
