/**
 * The test preload every child loads from disk (test-setup/child-isolation.ts, put in BUN_OPTIONS
 * by test-setup/keychain-guard.ts) must reach no workspace package (`@agentic/*`) at run time:
 * inside the `bun build --compile` daemon a file loaded from disk cannot resolve one, and the
 * compiled daemon would fail to start under `bun test`.
 *
 * Walks the run-time import graph the way Bun loads it: Bun's own transpiler lists the imports
 * that survive transpiling, so type-only imports (erased) do not count.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as keychainLine from "./keychain-line.js";
import * as secretStore from "./secret-store.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const PRELOAD = join(ROOT, "test-setup", "child-isolation.ts");

interface Walk {
  /** Repo-relative paths of every source file the preload loads. */
  files: string[];
  /** `<file> -> <specifier>` for every bare (package) import reached. */
  bare: string[];
}

function resolveRelative(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  const candidates = [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"), `${base}.ts`, join(base, "index.ts")];
  const found = candidates.find((c) => existsSync(c) && c.match(/\.(ts|tsx|js|mjs)$/));
  if (!found) throw new Error(`cannot resolve ${specifier} from ${relative(ROOT, from)}`);
  return found;
}

function walkRunTimeImports(entry: string): Walk {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const seen = new Set<string>();
  const bare: string[] = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string; // the loop condition guarantees an element
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { path: specifier } of transpiler.scanImports(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) queue.push(resolveRelative(file, specifier));
      else bare.push(`${relative(ROOT, file)} -> ${specifier}`);
    }
  }
  return { files: [...seen].map((f) => relative(ROOT, f)).sort(), bare: bare.sort() };
}

describe("test preload run-time imports", () => {
  const walk = walkRunTimeImports(PRELOAD);

  test("the walk reaches the guard, the fake and the Keychain slot (it is not vacuous)", () => {
    expect(walk.files).toEqual(
      expect.arrayContaining([
        "test-setup/child-isolation.ts",
        "test-setup/keychain-guard.ts",
        "test-setup/fake-keychain.ts",
        "apps/daemon/domains/secrets/test-keychain.ts",
        "apps/daemon/domains/secrets/keychain-line.ts",
      ]),
    );
  });

  test("no workspace package is reachable at run time", () => {
    expect(walk.bare.filter((line) => line.split(" -> ")[1]?.startsWith("@agentic/"))).toEqual([]);
  });

  test("type-only imports are not counted as run-time imports", () => {
    const scanned = new Bun.Transpiler({ loader: "ts" }).scanImports(
      'import type { A } from "@agentic/a";\nimport { type B } from "@agentic/b";\nimport { c } from "./c.js";\nexport const d = c;\n',
    );
    expect(scanned.map((i) => i.path)).toEqual(["./c.js"]);
  });
});

describe("the fake and the real writer share one value check", () => {
  test("secret-store re-exports keychain-line's functions, not copies", () => {
    expect(secretStore.isAcceptableKeyValue).toBe(keychainLine.isAcceptableKeyValue);
    expect(secretStore.securityAddLine).toBe(keychainLine.securityAddLine);
    expect(secretStore.SECURITY_LINE_MAX).toBe(keychainLine.SECURITY_LINE_MAX);
  });
});
