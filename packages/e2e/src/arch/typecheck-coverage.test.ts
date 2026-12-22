import { expect, test } from "bun:test";
import { posix } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { readRepoText, REPO_ROOT, trackedFiles } from "./repo-graph.js";

const PackageScriptsSchema = z.object({ scripts: z.object({ typecheck: z.string() }) });

function typecheckConfigs(packageDir: string): string[] {
  const { scripts } = PackageScriptsSchema.parse(JSON.parse(readRepoText(posix.join(packageDir, "package.json"))));
  return [...scripts.typecheck.matchAll(/tsc --noEmit -p (\S+)/g)].map((m) => posix.join(packageDir, m[1] ?? ""));
}

function readConfig(config: string): ts.ParsedCommandLine {
  const path = posix.join(REPO_ROOT, config);
  const read = ts.readConfigFile(path, ts.sys.readFile);
  if (read.error) throw new Error(`cannot read ${config}`);
  return ts.parseJsonConfigFileContent(read.config, ts.sys, posix.dirname(path));
}

const configs = [...typecheckConfigs("."), ...typecheckConfigs("apps/overlay")];

test("every TypeScript file is in a config that a typecheck script runs", async () => {
  const checked = new Set(configs.flatMap((config) => readConfig(config).fileNames.map((file) => posix.relative(REPO_ROOT, file))));
  const missed = (await trackedFiles()).tracked.filter((file) => /\.[cm]?tsx?$/.test(file) && !checked.has(file));
  if (missed.length > 0) throw new Error(`No typecheck reads these files. Add each to "include" in tsconfig.json, or in apps/overlay/tsconfig.tests.json for an overlay test:\n${missed.join("\n")}`);
  expect(checked.size).toBeGreaterThan(0);
});

test("every typecheck config is strict about types and about array indexes", () => {
  for (const config of configs) {
    const { strict, noUncheckedIndexedAccess } = readConfig(config).options;
    expect({ config, strict, noUncheckedIndexedAccess }).toEqual({ config, strict: true, noUncheckedIndexedAccess: true });
  }
});
