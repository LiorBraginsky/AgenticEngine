/**
 * Reads the real repo into a Graph: tracked files from git, their text, the workspace packages and
 * the tsconfig coverage counts. The architecture map reads the repo through it; architecture.test.ts
 * keeps its own loader. It reads git and file text only through @agentic/kernel; the tsconfig file
 * lists come from the TypeScript API. graph.ts and rules.ts stay pure.
 */
import { posix } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { pathExists, readText, runProcess } from "@agentic/kernel";
import { buildGraph, countLines, isDocPath, isScannedSource, isTestPath, type Coverage, type Graph, type SourceText, type WorkspacePackage } from "./graph.js";
import { layout } from "./layout.js";

export const REPO_ROOT = posix.resolve(import.meta.dir, "../../../..");

const SYMLINK_MODE = "120000";

export interface Repo {
  graph: Graph;
  packages: WorkspacePackage[];
  /** The scanned source files with their text. */
  sources: SourceText[];
}

export function readRepoText(path: string): string {
  return readText(posix.join(REPO_ROOT, path));
}

/** Tracked paths that exist in the working tree, and tracked symlinks (git mode 120000). */
async function trackedFiles(): Promise<{ tracked: string[]; symlinks: string[] }> {
  const proc = await runProcess(["git", "-C", REPO_ROOT, "ls-files", "-s", "-z"], { stdout: "pipe" });
  if (proc.code !== 0 || proc.stdout === undefined) throw new Error(`git ls-files failed with exit code ${proc.code}`);
  const tracked = new Set<string>();
  const symlinks = new Set<string>();
  for (const entry of proc.stdout.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab === -1) continue;
    const path = entry.slice(tab + 1);
    if (entry.startsWith(`${SYMLINK_MODE} `)) symlinks.add(path);
    if (pathExists(posix.join(REPO_ROOT, path))) tracked.add(path);
  }
  return { tracked: [...tracked].sort(), symlinks: [...symlinks].sort() };
}

const PackageJsonSchema = z.object({
  name: z.string().optional(),
  main: z.string().optional(),
  exports: z.unknown().optional(),
  workspaces: z.array(z.string()).optional(),
});

function readJson(path: string): unknown {
  return JSON.parse(readRepoText(path));
}

function workspacePackages(tracked: readonly string[]): WorkspacePackage[] {
  const patterns = (PackageJsonSchema.parse(readJson("package.json")).workspaces ?? []).map(
    (glob) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+")}/package\\.json$`),
  );
  const out: WorkspacePackage[] = [];
  for (const path of tracked) {
    if (!patterns.some((re) => re.test(path))) continue;
    const pkg = PackageJsonSchema.parse(readJson(path));
    if (pkg.name === undefined) continue;
    const dir = posix.dirname(path);
    const dot = typeof pkg.exports === "object" && pkg.exports !== null ? (pkg.exports as Record<string, unknown>)["."] : pkg.exports;
    const entry = typeof dot === "string" ? dot : pkg.main;
    out.push({ name: pkg.name, dir, entry: entry === undefined ? null : posix.join(dir, entry) });
  }
  return out;
}

function tsconfigFiles(configPath: string, tracked: ReadonlySet<string>): number {
  const abs = posix.join(REPO_ROOT, configPath);
  const read = ts.readConfigFile(abs, ts.sys.readFile);
  if (read.error) throw new Error(`cannot read ${configPath}`);
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, posix.dirname(abs));
  return parsed.fileNames.map((f) => posix.relative(REPO_ROOT, f)).filter((f) => tracked.has(f)).length;
}

export async function loadRepo(): Promise<Repo> {
  const { tracked, symlinks } = await trackedFiles();
  const trackedSet = new Set(tracked);
  const sources: SourceText[] = tracked
    .filter((p) => isScannedSource(p, layout) && !symlinks.includes(p))
    .map((path) => ({ path, text: readRepoText(path) }));
  const docs = tracked.filter(isDocPath).map((path) => ({ path, lines: countLines(readRepoText(path)) }));
  const coverage: Coverage = {
    rootTsconfig: tsconfigFiles(layout.rootTsconfig, trackedSet),
    overlayTsconfig: tsconfigFiles(layout.overlayTsconfig, trackedSet),
    tests: tracked.filter((p) => isTestPath(p) && layout.testRoots.some((r) => p.startsWith(`${r}/`))).length,
  };
  const packages = workspacePackages(tracked);
  return { graph: buildGraph(sources, packages, { docs, coverage, tracked, symlinks }), packages, sources };
}
