/**
 * Architecture rules: pure functions (graph, layout) -> violations, plus the shrink-only
 * comparison against baseline.json. Every violation message is a one-sentence fix instruction.
 */
import { z } from "zod";
import { PLATFORM_KINDS, type Coverage, type Graph, type PlatformKind } from "./graph.js";
import type { Layout } from "./layout.js";

export type RuleId = "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7";

export const RULE_NAMES: Record<RuleId, string> = {
  R1: "door",
  R2: "cycle",
  R3: "app boundary",
  R4: "platform access",
  R5: "size",
  R6: "documents",
  R7: "coverage counter",
};

export const MAX_SOURCE_LINES = 600;
export const DOC_GROWTH_ALLOWANCE = 10;

export interface Violation {
  rule: RuleId;
  /** Stable identity, as stored in baseline.json. */
  key: string;
  message: string;
}

const sortedKeys = z.array(z.string());
export const BaselineSchema = z.object({
  R1: sortedKeys,
  R2: sortedKeys,
  R3: sortedKeys,
  R4: z.object(Object.fromEntries(PLATFORM_KINDS.map((k) => [k, sortedKeys])) as Record<PlatformKind, typeof sortedKeys>).strict(),
  R5: sortedKeys,
  R6: z.object({ outside: sortedKeys, lines: z.record(z.string(), z.number().int().nonnegative()) }).strict(),
  R7: z.object({ rootTsconfig: z.number().int(), overlayTsconfig: z.number().int(), tests: z.number().int() }).strict(),
}).strict();
export type Baseline = z.infer<typeof BaselineSchema>;

function under(path: string, root: string): boolean {
  return path.startsWith(`${root}/`);
}

/** The domain a repo path belongs to, or null (app level, other packages, the overlay). */
export function domainOf(path: string, layout: Layout): string | null {
  return layout.domains.find((d) => under(path, `${layout.daemonRoot}/${d}`)) ?? null;
}

/** Every resolved import edge once, as [from, to], sorted. */
function edges(graph: Graph): [string, string][] {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const file of graph.files.values()) {
    for (const imp of file.imports) {
      if (imp.target === null) continue;
      const key = `${file.path} -> ${imp.target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([file.path, imp.target]);
    }
  }
  return out.sort((x, y) => (`${x[0]} -> ${x[1]}` < `${y[0]} -> ${y[1]}` ? -1 : 1));
}

export function r1Door(graph: Graph, layout: Layout): Violation[] {
  const out: Violation[] = [];
  for (const [from, to] of edges(graph)) {
    const domain = domainOf(to, layout);
    if (domain === null || domainOf(from, layout) === domain) continue;
    const door = `${layout.daemonRoot}/${domain}/index.ts`;
    if (to === door) continue;
    out.push({
      rule: "R1",
      key: `${from} -> ${to}`,
      message: `R1 door: ${from} imports ${to} from inside domain "${domain}"; import it through ${door} instead (export it there if it is missing).`,
    });
  }
  return out;
}

export function r2Cycle(graph: Graph, layout: Layout): Violation[] {
  const example = new Map<string, string>();
  for (const [from, to] of edges(graph)) {
    const a = domainOf(from, layout);
    const b = domainOf(to, layout);
    if (a === null || b === null || a === b) continue;
    const pair = `${a} -> ${b}`;
    if (!example.has(pair)) example.set(pair, `${from} -> ${to}`);
  }
  const out: Violation[] = [];
  for (const a of [...layout.domains].sort()) {
    for (const b of [...layout.domains].sort()) {
      if (a >= b) continue;
      const ab = example.get(`${a} -> ${b}`);
      const ba = example.get(`${b} -> ${a}`);
      if (ab === undefined || ba === undefined) continue;
      out.push({
        rule: "R2",
        key: `${a} <-> ${b}`,
        message: `R2 cycle: domains "${a}" and "${b}" import each other (${ab}; ${ba}); remove one direction so the dependency points one way.`,
      });
    }
  }
  return out;
}

export function r3AppBoundary(graph: Graph, layout: Layout): Violation[] {
  const out: Violation[] = [];
  const seen = new Set<string>();
  for (const file of [...graph.files.values()].sort((x, y) => (x.path < y.path ? -1 : 1))) {
    for (const imp of file.imports) {
      if (!imp.relative || imp.target === null) continue;
      const toDaemon = under(file.path, layout.overlayRoot) && under(imp.target, layout.daemonRoot);
      const toOverlay = under(file.path, layout.daemonRoot) && under(imp.target, layout.overlayRoot);
      if (!toDaemon && !toOverlay) continue;
      const key = `${file.path} -> ${imp.target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const other = toDaemon ? "daemon" : "overlay";
      out.push({
        rule: "R3",
        key,
        message: `R3 app boundary: ${file.path} imports ${other} source ${imp.target} by relative path; share it through a contracts package (${layout.contracts.join(", ")}) or the running process instead.`,
      });
    }
  }
  return out;
}

export function r4PlatformAccess(graph: Graph): Violation[] {
  const out: Violation[] = [];
  for (const file of graph.files.values()) {
    if (file.isTest) continue;
    for (const kind of file.platform) {
      out.push({
        rule: "R4",
        key: `${kind} ${file.path}`,
        message: `R4 platform access: ${file.path} uses ${kind}; reach it only through the files that already do (kernel in later stages), not from a new file.`,
      });
    }
  }
  return out.sort((x, y) => (x.key < y.key ? -1 : 1));
}

export function r5Size(graph: Graph): Violation[] {
  const out: Violation[] = [];
  for (const file of graph.files.values()) {
    if (file.isTest || file.lines <= MAX_SOURCE_LINES) continue;
    out.push({
      rule: "R5",
      key: file.path,
      message: `R5 size: ${file.path} has ${file.lines} lines (limit ${MAX_SOURCE_LINES}); split it into smaller files.`,
    });
  }
  return out.sort((x, y) => (x.key < y.key ? -1 : 1));
}

export function isAllowedDoc(path: string, layout: Layout): boolean {
  if (layout.allowedDocs.includes(path)) return true;
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  if (layout.allowedDocFolders.includes(dir)) return true;
  return layout.allowedDocTrees.some((tree) => under(path, tree));
}

export function r6Documents(graph: Graph, layout: Layout, lineBaseline: Readonly<Record<string, number>>): Violation[] {
  const out: Violation[] = [];
  const allowed = new Set<string>();
  for (const doc of graph.docs) {
    if (!isAllowedDoc(doc.path, layout)) {
      out.push({
        rule: "R6",
        key: doc.path,
        message: `R6 documents: ${doc.path} is not an allowed document; delete it or keep it outside the repo (plans, specs, research and decision logs live outside).`,
      });
      continue;
    }
    allowed.add(doc.path);
    if (doc.path === layout.rulesDoc) {
      if (doc.lines > layout.rulesDocMaxLines) {
        out.push({
          rule: "R6",
          key: `cap ${doc.path}`,
          message: `R6 documents: ${doc.path} has ${doc.lines} lines (cap ${layout.rulesDocMaxLines}); shorten it.`,
        });
      }
      continue;
    }
    const base = lineBaseline[doc.path];
    if (base === undefined) {
      out.push({
        rule: "R6",
        key: `cap ${doc.path}`,
        message: `R6 documents: ${doc.path} has no line-count baseline; add "${doc.path}": ${doc.lines} to R6.lines in baseline.json.`,
      });
    } else if (doc.lines > base + DOC_GROWTH_ALLOWANCE) {
      out.push({
        rule: "R6",
        key: `cap ${doc.path}`,
        message: `R6 documents: ${doc.path} has ${doc.lines} lines (cap ${base + DOC_GROWTH_ALLOWANCE}, baseline ${base} + ${DOC_GROWTH_ALLOWANCE}); shorten it.`,
      });
    }
  }
  for (const path of Object.keys(lineBaseline)) {
    if (allowed.has(path) && path !== layout.rulesDoc) continue;
    out.push({
      rule: "R6",
      key: `cap ${path}`,
      message: `R6 documents: stale baseline entry, delete it: "${path}" in R6.lines of baseline.json (no such allowed document).`,
    });
  }
  return out.sort((x, y) => (x.key < y.key ? -1 : 1));
}

const COVERAGE_LABELS: Record<keyof Coverage, string> = {
  rootTsconfig: "root tsconfig include",
  overlayTsconfig: "overlay tsconfig include",
  tests: "*.test.ts files under the test roots",
};

export function r7Coverage(coverage: Coverage, baseline: Coverage): Violation[] {
  const out: Violation[] = [];
  for (const key of Object.keys(COVERAGE_LABELS) as (keyof Coverage)[]) {
    if (coverage[key] >= baseline[key]) continue;
    out.push({
      rule: "R7",
      key,
      message: `R7 coverage counter: ${COVERAGE_LABELS[key]} matches ${coverage[key]} files, below the baseline ${baseline[key]}; make the check cover the missing files again.`,
    });
  }
  return out;
}

export interface RuleResult {
  rule: RuleId;
  baseline: number;
  /** Violations not in the baseline. */
  fresh: Violation[];
  /** Baseline keys that no longer violate. */
  stale: string[];
}

export function compare(rule: RuleId, violations: readonly Violation[], baselineKeys: readonly string[]): RuleResult {
  const base = new Set(baselineKeys);
  const actual = new Set(violations.map((v) => v.key));
  return {
    rule,
    baseline: baselineKeys.length,
    fresh: violations.filter((v) => !base.has(v.key)),
    stale: baselineKeys.filter((k) => !actual.has(k)),
  };
}

export function summaryLine(result: RuleResult): string {
  return `${result.rule} ${RULE_NAMES[result.rule]}: ${result.baseline} baseline, ${result.fresh.length} new`;
}

/** Fix instructions for everything a result reports, one per line. */
export function problems(result: RuleResult): string[] {
  return [
    ...result.fresh.map((v) => v.message),
    ...result.stale.map((k) => `${result.rule} ${RULE_NAMES[result.rule]}: stale baseline entry, delete it: ${staleLocation(result.rule, k)} of baseline.json.`),
  ];
}

function staleLocation(rule: RuleId, key: string): string {
  if (rule === "R4") {
    const space = key.indexOf(" ");
    return `"${key.slice(space + 1)}" in R4["${key.slice(0, space)}"]`;
  }
  if (rule === "R6") return `"${key}" in R6.outside`;
  return `"${key}" in ${rule}`;
}

/** The flat baseline keys of one list rule, matching Violation.key. */
export function baselineKeys(baseline: Baseline, rule: "R1" | "R2" | "R3" | "R4" | "R5" | "R6"): string[] {
  if (rule === "R4") return PLATFORM_KINDS.flatMap((kind) => baseline.R4[kind].map((file) => `${kind} ${file}`));
  if (rule === "R6") return baseline.R6.outside;
  return baseline[rule];
}
