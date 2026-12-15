/**
 * The kit end to end on a small throwaway repo with one file per mapping entry: move.ts makes the
 * two commits, verify-pure.ts accepts them, and rejects a commit that changes anything beyond the
 * kit's own rewrite (the reviewer's eight attacks among them).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MAPPING } from "./mapping.js";
import { oldPathOf } from "./move.js";
import { mappingProblems } from "./plan.js";

const KIT = import.meta.dir;
const REAL_ROOT = join(KIT, "../..");
let repo = "";

function run(cmd: string[], cwd = repo): { code: number; out: string } {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? 1, out: p.stdout.toString() + p.stderr.toString() };
}

function git(...args: string[]): string {
  const r = run(["git", "-c", "user.name=kit", "-c", "user.email=kit@example.invalid", "-c", "commit.gpgsign=false", ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.out}`);
  return r.out.trim();
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function kit(script: string, ...args: string[]): { code: number; out: string } {
  return run([process.execPath, join(KIT, script), ...args]);
}

const LAYOUT = `export const layout = {
  daemonRoot: "packages/daemon/src",
  domains: [
    "memory",
    "models",
    "providers",
  ],
  nonDomains: [],
  daemonPackage: "packages/daemon",
  sourceRoots: ["packages", "apps", "scripts"],
};
`;

const ESLINT = `export default [
  { files: ["packages/daemon/src/**/*.ts"], rules: { "no-console": "error" } },
];
`;

const LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "seed",
    },
    "apps/overlay": {
      "name": "@seed/overlay",
    },
    "packages/daemon": {
      "name": "@seed/daemon",
    },
    "packages/protocol": {
      "name": "@seed/protocol",
    },
  },
  "packages": {
    "@seed/daemon": ["@seed/daemon@workspace:packages/daemon"],

    "zod": ["zod@3.25.76", "", {}, "sha512-AAAAAAAAAAAAAAAAAAAAAA=="],
  }
}
`;

/** One file per mapping entry, a few files outside the package, and the arch layout and baseline. */
function seed(): void {
  for (const e of MAPPING) {
    if (/\.(json|ts)$/.test(e.from)) write(e.from, e.from.endsWith(".json") ? `{ "name": "x" }\n` : `export const n = 1;\n`);
    else write(`${e.from}/index.ts`, `export const n = 1;\n`);
  }
  write("packages/daemon/src/index.ts", `import { n } from "./memory/index.js";\nimport { t } from "./turn-trace.js";\nexport const all = n + t;\n`);
  write("packages/daemon/src/turn-trace.ts", `export const t = 1;\n`);
  write("packages/daemon/src/voice/index.ts", `import { t } from "../turn-trace.js";\nimport { n } from "../memory/index.js";\n// see packages/daemon/src/memory/index.ts\nexport const v = t + n;\n`);
  write("packages/daemon/src/connectors/catalog.ts", `export const url = "https://example.invalid/mcp";\n`);
  write("packages/daemon/scripts/index.ts", `const m = await import("../src/memory/index.js");\nexport const s = m.n;\n`);
  write("apps/overlay/src/x.ts", `import { n } from "../../../packages/daemon/src/memory/index.js";\nexport const cmd = "bun run --cwd packages/daemon dev" + n;\n`);
  write("packages/protocol/src/index.ts", `export const p = 1;\n`);
  write("scripts/move-kit/data.ts", `export const from = "packages/daemon";\n`);
  write("package.json", `{ "workspaces": ["packages/*", "apps/*"], "scripts": { "a": "bun run packages/daemon/scripts/index.ts" } }\n`);
  write("packages/e2e/src/arch/layout.ts", LAYOUT);
  write("eslint.config.js", ESLINT);
  write("tsconfig.json", `{ "include": ["packages/*/src/**/*.ts", "apps/overlay/src/**/*.ts"] }\n`);
  write("bun.lock", LOCK);
  write("README.md", "Run packages/daemon by hand.\n");
  const baseline = { R1: ["apps/overlay/src/x.ts -> packages/daemon/src/memory/index.ts"], R2: ["memory <-> providers"], R4: { fs: ["packages/daemon/src/index.ts"] }, R5: {}, R7: { tests: 1 } };
  write("packages/e2e/src/arch/baseline.json", `${JSON.stringify(baseline, null, 2)}\n`);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "move-kit-"));
  git("init", "-q");
  seed();
  git("add", "-A");
  git("commit", "-q", "-m", "base");
});

afterAll(() => {
  if (repo !== "") rmSync(repo, { recursive: true, force: true });
});

describe("the mapping on the real tree", () => {
  test("every tracked file of the package maps to exactly one target, no two to the same, no entry unused", () => {
    const tracked = run(["git", "ls-files", "-z"], REAL_ROOT).out.split("\0").filter((p) => p !== "");
    // Before the move the tree has packages/daemon; after it, map the moved files back first.
    const oldFiles = tracked.map((f) => oldPathOf(f));
    expect(mappingProblems(oldFiles)).toEqual([]);
  });
});

describe("move.ts and verify-pure.ts", () => {
  let renameCommit = "";
  let honest = "";

  test("--dry-run prints the plan and changes nothing", () => {
    const r = kit("move.ts", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`== renames (${MAPPING.length} git mv)`);
    expect(git("status", "--porcelain")).toBe("");
  });

  test("the two steps make a renames-only commit and a paths-only commit that verify-pure accepts", () => {
    expect(kit("move.ts", "--step=rename").code).toBe(0);
    git("commit", "-q", "-m", "renames");
    renameCommit = git("rev-parse", "HEAD");
    const r = kit("move.ts", "--step=rewrite");
    expect(r.code).toBe(0);
    expect(r.out).toContain("-- packages/e2e/src/arch/layout.ts");
    expect(r.out).toContain("== leftover scan: 0 in code or config files");
    expect(r.out).toContain("== leftover scan: 1 in docs and Rust comments, left for a later fix PR\n  README.md:1: Run packages/daemon by hand.");
    git("commit", "-q", "-am", "paths");
    honest = git("rev-parse", "HEAD");
    expect(readFileSync(join(repo, "scripts/move-kit/data.ts"), "utf8")).toBe(`export const from = "packages/daemon";\n`);
    expect(readFileSync(join(repo, "apps/daemon/src/index.ts"), "utf8")).toBe(
      `import { n } from "../domains/memory/index.js";\nimport { t } from "./turn-trace.js";\nexport const all = n + t;\n`,
    );
    expect(readFileSync(join(repo, "apps/overlay/src/x.ts"), "utf8")).toBe(
      `import { n } from "../../daemon/domains/memory/index.js";\nexport const cmd = "bun run --cwd apps/daemon dev" + n;\n`,
    );
    expect(readFileSync(join(repo, "apps/daemon/domains/voice/index.ts"), "utf8")).toContain(`import { t } from "../../src/turn-trace.js";\nimport { n } from "../memory/index.js";\n`);
    expect(readFileSync(join(repo, "packages/e2e/src/arch/layout.ts"), "utf8")).toBe(
      LAYOUT.replace(`daemonRoot: "packages/daemon/src"`, `daemonRoot: "apps/daemon/domains"`).replace(`daemonPackage: "packages/daemon"`, `daemonPackage: "apps/daemon"`),
    );
    const v = kit("verify-pure.ts", renameCommit, "HEAD");
    expect(v.out).toContain("\nPURE");
    expect(v.code).toBe(0);
  });

  /** Commit 2 as the kit makes it, plus one more edit: verify-pure must say NOT PURE. */
  function attack(name: string, path: string, from: string, to: string): { code: number; out: string } {
    git("checkout", "-q", "-b", `attack-${name}`, honest);
    const before = readFileSync(join(repo, path), "utf8");
    const after = before.replace(from, to);
    expect(after).not.toBe(before);
    write(path, after);
    git("commit", "-q", "--amend", "-am", `paths and ${name}`);
    return kit("verify-pure.ts", renameCommit, "HEAD");
  }

  const attacks: [string, string, string, string][] = [
    ["an ESLint rule turned off", "eslint.config.js", `"no-console": "error"`, `"no-console": "off"`],
    ["an ESLint ignores list", "eslint.config.js", `{ files: [`, `{ ignores: ["apps/**"], files: [`],
    ["layout.ts sourceRoots narrowed", "packages/e2e/src/arch/layout.ts", `sourceRoots: ["packages", "apps", "scripts"]`, `sourceRoots: ["scripts"]`],
    ["a domain moved to nonDomains", "packages/e2e/src/arch/layout.ts", `    "memory",\n    "models",\n    "providers",\n  ],\n  nonDomains: [],`, `    "models",\n    "providers",\n  ],\n  nonDomains: ["memory"],`],
    ["a bun.lock integrity hash", "bun.lock", "sha512-AAAAAAAAAAAAAAAAAAAAAA==", "sha512-BBBBBBBBBBBBBBBBBBBBBB=="],
    ["a narrowed tsconfig include", "tsconfig.json", `"apps/overlay/src/**/*.ts"`, `"apps/overlay/src/*.ts"`],
    ["a changed URL in connectors/catalog.ts", "apps/daemon/domains/connectors/catalog.ts", "https://example.invalid/mcp", "https://attacker.invalid/mcp"],
    ["an import re-pointed to another domain", "apps/daemon/domains/voice/index.ts", `from "../memory/index.js"`, `from "../models/index.js"`],
  ];
  for (const [name, path, from, to] of attacks) {
    test(`NOT PURE: ${name}`, () => {
      const v = attack(name.replace(/\W+/g, "-"), path, from, to);
      expect(v.code).toBe(1);
      expect(v.out).toContain("NOT PURE");
      expect(v.out).toMatch(new RegExp(`\\n  ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: .*; first difference at line \\d+: kit `));
    });
  }

  test("a second commit that also changes logic is rejected", () => {
    git("checkout", "-q", "-b", "logic", honest);
    write("apps/daemon/domains/voice/index.ts", readFileSync(join(repo, "apps/daemon/domains/voice/index.ts"), "utf8").replace("export const v = t + n;", "export const v = t + n + 1;"));
    git("commit", "-q", "--amend", "-am", "paths and logic");
    const v = kit("verify-pure.ts", renameCommit, "HEAD");
    expect(v.code).toBe(1);
    expect(v.out).toContain(`apps/daemon/domains/voice/index.ts: commit 2 differs from the kit's rewrite; first difference at line 4: kit "export const v = t + n;", commit "export const v = t + n + 1;"`);
  });

  test("a changed string that is not a path, and an added baseline entry, are rejected", () => {
    git("checkout", "-q", "-b", "strings", renameCommit);
    expect(kit("move.ts", "--step=rewrite").code).toBe(0);
    write("apps/overlay/src/x.ts", readFileSync(join(repo, "apps/overlay/src/x.ts"), "utf8").replace(" dev", " start"));
    const baseline = JSON.parse(readFileSync(join(repo, "packages/e2e/src/arch/baseline.json"), "utf8")) as { R1: string[] };
    baseline.R1.push("z.ts -> apps/daemon/domains/memory/index.ts");
    write("packages/e2e/src/arch/baseline.json", `${JSON.stringify(baseline, null, 2)}\n`);
    git("commit", "-q", "-am", "paths and more");
    const v = kit("verify-pure.ts", renameCommit, "HEAD");
    expect(v.code).toBe(1);
    expect(v.out).toContain(`apps/overlay/src/x.ts: commit 2 differs from the kit's rewrite; first difference at line 2`);
    expect(v.out).toContain("R1 has 1 entries before and 2 after");
  });

  test("a first commit that edits a file while renaming it is rejected", () => {
    git("checkout", "-q", "-b", "dirty-rename", `${renameCommit}^`);
    expect(kit("move.ts", "--step=rename").code).toBe(0);
    write("apps/daemon/src/turn-trace.ts", "export const t = 2;\n");
    git("commit", "-q", "-am", "renames and an edit");
    const first = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "nothing");
    const v = kit("verify-pure.ts", first, "HEAD");
    expect(v.code).toBe(1);
    expect(v.out).toContain("apps/daemon/src/turn-trace.ts is not an exact rename");
  });

  test("a code file that still names the old location after the rewrite makes move.ts exit 1", () => {
    git("checkout", "-q", "-b", "leftover", `${renameCommit}^`);
    write("apps/overlay/src/left.ts", `import { join } from "node:path";\nexport const p = (root: string): string => join(root, "packages", "daemon");\n`);
    git("add", "-A");
    git("commit", "-q", "-m", "a file the kit cannot re-point");
    expect(kit("move.ts", "--step=rename").code).toBe(0);
    git("commit", "-q", "-m", "renames");
    const r = kit("move.ts", "--step=rewrite");
    expect(r.code).toBe(1);
    expect(r.out).toContain("== leftover scan: 1 in code or config files (the move is not done while any is left)\n  apps/overlay/src/left.ts:2:");
  });
});
