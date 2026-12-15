import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { baselineCounts, newLayoutValues, rewriteBaseline, rewriteBaselineValue, rewriteEslintConfig, rewriteLayout, rewriteTsconfig, type Json } from "./config-rewrite.js";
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
  test("every path goes through the mapping, R2 pairs through the domain renames, lists re-sorted", () => {
    const renames = new Map([
      ["bridge", "external-agents/bridge"],
      ["models", "models/models"],
      ["providers", "models/providers"],
      ["secrets", "secrets"],
    ]);
    const next = rewriteBaselineValue(mapper, BASELINE, renames);
    expect(next.R1).toEqual([
      "apps/daemon/scripts/a.ts -> apps/daemon/domains/models/providers/provider.ts",
      "apps/overlay/src/gallery.ts -> apps/daemon/domains/secrets/cloud-secrets.ts",
    ]);
    expect(next.R2).toEqual(["external-agents/bridge <-> secrets", "models/models <-> models/providers"]);
    expect((next.R4 as Record<string, Json>).fs).toEqual(["apps/daemon/src/index.ts", "scripts/smoke/daemon-smoke.ts"]);
    expect(next.R5).toEqual({ "apps/daemon/src/index.ts": 900 });
    expect(next.R7).toEqual(BASELINE.R7);
    expect(next.R8).toEqual(["apps/daemon/domains/agent/session.ts import()"]);
    expect(baselineCounts(next)).toEqual(baselineCounts(BASELINE));
  });

  test("the real baseline keeps its number of entries per rule", () => {
    const text = readFileSync(posix.join(ROOT, "packages/e2e/src/arch/baseline.json"), "utf8");
    const layout = readFileSync(posix.join(ROOT, "packages/e2e/src/arch/layout.ts"), "utf8");
    const out = rewriteBaseline(mapper, text, layout);
    expect(baselineCounts(JSON.parse(out.text) as Record<string, Json>)).toEqual(baselineCounts(JSON.parse(text) as Record<string, Json>));
  });

  test("a mapping that folds two entries into one is refused, not silently shrunk", () => {
    const folding: MapEntry[] = MAPPING.map((e) => (e.from.endsWith("/providers") ? { from: e.from, to: "apps/daemon/domains/models/models" } : e));
    const text = `${JSON.stringify({ ...BASELINE, R1: ["x.ts -> packages/daemon/src/models/a.ts", "x.ts -> packages/daemon/src/providers/a.ts"] }, null, 2)}\n`;
    expect(() => rewriteBaseline(createMapper(folding), text, LAYOUT)).toThrow(/R1 has 2 entries before and 1 after/);
  });
});

describe("layout.ts", () => {
  test("domains keep their identity as folders under the new root; parents and app-level folders become non-domains", () => {
    const files = ["apps/daemon/domains/agent/session.ts", "apps/daemon/domains/models/models/a.ts", "apps/daemon/domains/external-agents/bridge/b.ts"];
    expect(newLayoutValues(mapper, { daemonRoot: "packages/daemon/src", domains: ["bridge", "models", "providers", "secrets"], nonDomains: [] }, files)).toEqual({
      daemonRoot: "apps/daemon/domains",
      domains: ["external-agents/bridge", "models/models", "models/providers", "secrets"],
      nonDomains: ["agent", "external-agents", "models"],
    });
  });

  test("the file is rewritten in place: lists, the package path, nothing else", () => {
    const out = rewriteLayout(mapper, LAYOUT, ["apps/daemon/domains/agent/session.ts", "apps/daemon/domains/models/providers/p.ts"]);
    expect(out.text).toBe(`export const layout: Layout = {
  daemonRoot: "apps/daemon/domains",
  domains: [
    "external-agents/bridge",
    "models/models",
    "models/providers",
    "secrets",
  ],
  nonDomains: [
    "agent",
    "models",
  ],
  overlayApp: "apps/overlay",
  daemonPackage: "apps/daemon",
  contracts: ["packages/protocol", "packages/voice-wire"],
};
`);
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
