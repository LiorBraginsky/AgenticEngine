import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { z } from "zod";
import {
  buildGraph,
  countLines,
  isDocPath,
  isScannedSource,
  isTestPath,
  type Coverage,
  type Graph,
  type SourceText,
  type WorkspacePackage,
} from "./graph.js";
import { MANIFEST_FILE } from "@agentic/contracts";
import { r13DomainToApp, r14VendorNames, r15SchemaMirror, r16Manifest, r19HeldOpeners } from "./boundary-rules.js";
import { CommentPolicySchema, isCommentScanned, silencedCommentRule, staleAllowed, strayComments } from "./comment-rules.js";
import { DESIGN_DOOR } from "./design-kinds.js";
import { collectDesign, designParts, isDesignScanned, r18Design } from "./design-rules.js";
import { layout } from "./layout.js";
import {
  BaselineSchema,
  baselineKeys,
  compare,
  problems,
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
  summaryLine,
  type RuleId,
  type RuleResult,
  type Violation,
} from "./rules.js";

const root = posix.resolve(import.meta.dir, "../../../..");
const BASELINE_PATH = posix.join(import.meta.dir, "baseline.json");

const SYMLINK_MODE = "120000";

function trackedFiles(): { tracked: string[]; symlinks: string[] } {
  const proc = Bun.spawnSync(["git", "ls-files", "-s", "-z"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(`git ls-files failed: ${proc.stderr.toString()}`);
  const tracked = new Set<string>();
  const symlinks = new Set<string>();
  for (const entry of proc.stdout.toString().split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab === -1) continue;
    const path = entry.slice(tab + 1);
    if (entry.startsWith(`${SYMLINK_MODE} `)) symlinks.add(path);
    if (existsSync(posix.join(root, path))) tracked.add(path);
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
  return JSON.parse(readFileSync(posix.join(root, path), "utf8"));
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
  const abs = posix.join(root, configPath);
  const read = ts.readConfigFile(abs, ts.sys.readFile);
  if (read.error) throw new Error(`cannot read ${configPath}`);
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, posix.dirname(abs));
  return parsed.fileNames.map((f) => posix.relative(root, f)).filter((f) => tracked.has(f)).length;
}

function loadGraph(): Graph {
  const { tracked, symlinks } = trackedFiles();
  const trackedSet = new Set(tracked);
  const sources: SourceText[] = tracked
    .filter((p) => isScannedSource(p, layout) && !symlinks.includes(p))
    .map((path) => ({ path, text: readFileSync(posix.join(root, path), "utf8") }));
  const docs = tracked
    .filter(isDocPath)
    .map((path) => ({ path, lines: countLines(readFileSync(posix.join(root, path), "utf8")) }));
  const coverage: Coverage = {
    rootTsconfig: tsconfigFiles(layout.rootTsconfig, trackedSet),
    overlayTsconfig: tsconfigFiles(layout.overlayTsconfig, trackedSet),
    tests: tracked.filter((p) => isTestPath(p) && layout.testRoots.some((r) => p.startsWith(`${r}/`))).length,
  };
  return buildGraph(sources, workspacePackages(tracked), { docs, coverage, tracked, symlinks });
}

const graph = loadGraph();
const baseline = BaselineSchema.parse(JSON.parse(readFileSync(BASELINE_PATH, "utf8")));

function assertClean(result: RuleResult): void {
  console.log(summaryLine(result));
  const found = problems(result);
  if (found.length > 0) throw new Error(`${found.length} architecture problem(s):\n${found.join("\n")}`);
}

const listRules: [Exclude<RuleId, "R7" | "R16" | "R17" | "R18">, () => Violation[], () => Violation[]][] = [
  ["R1", () => r1Door(graph, layout), () => []],
  ["R2", () => r2Cycle(graph, layout), () => []],
  ["R3", () => r3AppBoundary(graph, layout), () => []],
  ["R4", () => r4PlatformAccess(graph, layout), () => []],
  ["R5", () => r5Size(graph), () => r5Growth(graph, baseline.R5)],
  ["R6", () => r6Documents(graph, layout), () => r6Caps(graph, layout, baseline.R6.lines)],
  ["R8", () => r8ComputedImport(graph), () => []],
  ["R9", () => r9TestImport(graph), () => []],
  ["R10", () => r10Layout(graph, layout), () => []],
  ["R11", () => r11DomainOrder(graph, layout), () => []],
  ["R12", () => r12KernelDoor(graph, layout), () => []],
  ["R13", () => r13DomainToApp(graph, layout), () => []],
  ["R14", () => r14VendorNames(graph, layout), () => []],
  ["R15", () => r15SchemaMirror(graph, layout), () => []],
  ["R19", () => r19HeldOpeners(graph, layout), () => []],
];

describe("architecture", () => {
  for (const [rule, run, hard] of listRules) {
    test(`${rule} holds against the shrink-only baseline`, () => {
      assertClean(compare(rule, run(), baselineKeys(baseline, rule), hard()));
    });
  }

  test("R16 every domain has a manifest that matches its code (no baseline)", () => {
    const texts = new Map<string, string | null>();
    for (const domain of layout.domains) {
      const path = `${layout.daemonRoot}/${domain}/${MANIFEST_FILE}`;
      texts.set(domain, graph.tracked.includes(path) ? readFileSync(posix.join(root, path), "utf8") : null);
    }
    const found = r16Manifest(graph, layout, texts);
    console.log(`R16 manifest: ${layout.domains.length} domains, ${found.length} problem(s)`);
    if (found.length > 0) throw new Error(found.map((v) => v.message).join("\n"));
  });

  test("R17 code outside ESLint's reach carries no comment beyond comment-policy.json (no baseline)", () => {
    const policy = CommentPolicySchema.parse(readJson("packages/e2e/src/arch/comment-policy.json"));
    const read = (path: string): string | null => (graph.tracked.includes(path) ? readFileSync(posix.join(root, path), "utf8") : null);
    const scanned = graph.tracked.filter(isCommentScanned);
    const stray = scanned.flatMap((path) =>
      strayComments(path, read(path) ?? "", policy).map((c) => `R17 comments: ${path}:${c.line} delete this comment, let the code or a test say it: ${c.text.split("\n")[0]}`),
    );
    const silenced = graph.tracked.filter((path) => /\.[cm]?[jt]sx?$/.test(path) && path !== "packages/e2e/src/arch/comment-rules.test.ts").flatMap((path) =>
      silencedCommentRule(path, read(path) ?? "").map((line) => `R17 comments: ${path}:${line} name the ESLint rule this turns off; engine/no-comments cannot be turned off.`),
    );
    const stale = staleAllowed(policy, read).map((entry) => `R17 comments: no such comment any more, delete its comment-policy.json entry: ${entry}`);
    stale.push(...policy.programText.filter((path) => !/`[^`]*(\/\/ |\/\*)/.test(read(path) ?? "")).map((path) => `R17 comments: ${path} has no comment inside a template string any more, delete it from programText in comment-policy.json.`));
    console.log(`R17 comments: ${scanned.length} files, ${stray.length} stray, ${stale.length} stale`);
    if (stray.length + silenced.length + stale.length > 0) throw new Error([...stray, ...silenced, ...stale].join("\n"));
  });

  test("R18 the overlay takes its look from the design system, except the shrink-only baseline", () => {
    const scanned = graph.tracked.filter(isDesignScanned);
    const imports = [...graph.files.values()].filter((f) => !f.isTest).flatMap((f) => f.imports.flatMap(({ target }) => (target === null ? [] : [{ from: f.path, to: target }])));
    const findings = collectDesign(scanned.map((path) => [path, readFileSync(posix.join(root, path), "utf8")] as const), imports);
    const found = r18Design(findings, baseline.R18, designParts(readFileSync(posix.join(root, DESIGN_DOOR), "utf8")));
    console.log(`R18 design system: ${scanned.length} files, ${findings.length} finding(s) left, ${found.length} problem(s)`);
    if (found.length > 0) throw new Error(found.map((v) => v.message).join("\n"));
  });

  test("R7 coverage counts stay at or above the baseline", () => {
    const c = graph.coverage;
    const b = baseline.R7;
    console.log(
      `R7 coverage counter: root tsconfig ${c.rootTsconfig} (baseline ${b.rootTsconfig}), overlay tsconfig ${c.overlayTsconfig} (baseline ${b.overlayTsconfig}), tests ${c.tests} (baseline ${b.tests})`,
    );
    for (const warning of r7Warnings(c, b)) console.warn(warning);
    const found = r7Coverage(c, b).map((v) => v.message);
    if (found.length > 0) throw new Error(found.join("\n"));
  });

  test("baseline.json lists are sorted and without duplicates", () => {
    const lists: [string, string[]][] = [
      ["R1", baseline.R1],
      ["R2", baseline.R2],
      ["R3", baseline.R3],
      ...Object.entries(baseline.R4).map(([kind, files]): [string, string[]] => [`R4["${kind}"]`, files]),
      ["R5", Object.keys(baseline.R5)],
      ["R6.outside", baseline.R6.outside],
      ["R6.lines", Object.keys(baseline.R6.lines)],
      ["R8", baseline.R8],
      ["R9", baseline.R9],
      ["R10", baseline.R10],
      ["R11", baseline.R11],
      ["R12", baseline.R12],
      ["R13", baseline.R13],
      ["R14", baseline.R14],
      ["R15", baseline.R15],
      ["R18", Object.keys(baseline.R18)],
      ["R19", baseline.R19],
    ];
    for (const [name, list] of lists) {
      const fixed = [...new Set(list)].sort();
      expect({ name, list }).toEqual({ name, list: fixed });
    }
  });
});
