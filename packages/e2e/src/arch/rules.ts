/**
 * Architecture rules: pure functions (graph, layout) -> violations, plus the shrink-only
 * comparison against baseline.json. Every violation message is a one-sentence fix instruction.
 */
import { z } from "zod";
import { PLATFORM_KINDS, type Coverage, type Graph, type PlatformKind } from "./graph.js";
import type { Layout } from "./layout.js";

export type RuleId = "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "R8" | "R9" | "R10" | "R11" | "R12" | "R13" | "R14" | "R15" | "R16";

export const RULE_NAMES: Record<RuleId, string> = {
  R1: "door",
  R2: "cycle",
  R3: "app boundary",
  R4: "platform access",
  R5: "size",
  R6: "documents",
  R7: "coverage counter",
  R8: "computed import",
  R9: "test import",
  R10: "layout",
  R11: "domain order",
  R12: "kernel door",
  R13: "domain to app",
  R14: "vendor names",
  R15: "schema mirror",
  R16: "manifest",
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
  R5: z.record(z.string(), z.number().int().nonnegative()),
  R6: z.object({ outside: sortedKeys, lines: z.record(z.string(), z.number().int().nonnegative()) }).strict(),
  R7: z.object({ rootTsconfig: z.number().int(), overlayTsconfig: z.number().int(), tests: z.number().int() }).strict(),
  R8: sortedKeys,
  R9: sortedKeys,
  R10: sortedKeys,
  R11: sortedKeys,
  R12: sortedKeys,
  R13: sortedKeys,
  R14: sortedKeys,
  R15: sortedKeys,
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

/** R12: the kernel entry is the kernel's one door, like a domain's index.ts; kernel files import each other freely. */
export function r12KernelDoor(graph: Graph, layout: Pick<Layout, "kernel" | "kernelDoor">): Violation[] {
  const { kernel, kernelDoor } = layout;
  if (kernel === undefined || kernelDoor === undefined) return [];
  const out: Violation[] = [];
  for (const [from, to] of edges(graph)) {
    if (!under(to, kernel) || under(from, kernel) || to === kernelDoor) continue;
    out.push({
      rule: "R12",
      key: `${from} -> ${to}`,
      message: `R12 kernel door: ${from} imports ${to} from inside the kernel; import it through @agentic/kernel (${kernelDoor}) instead (export it there if it is missing).`,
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
  for (const [from, to] of edges(graph)) {
    const toDaemon = under(from, layout.overlayApp) && under(to, layout.daemonPackage);
    const toOverlay = under(from, layout.daemonPackage) && under(to, layout.overlayApp);
    if (!toDaemon && !toOverlay) continue;
    const other = toDaemon ? "daemon" : "overlay";
    out.push({
      rule: "R3",
      key: `${from} -> ${to}`,
      message: `R3 app boundary: ${from} imports ${other} file ${to}; share it through a contracts package (${layout.contracts.join(", ")}) or the running process instead.`,
    });
  }
  return [...out, ...packageDirection(graph, layout)];
}

/** R3, package direction: a contracts package imports no file outside itself; the kernel imports only itself and contracts. */
function packageDirection(graph: Graph, layout: Layout): Violation[] {
  const out: Violation[] = [];
  const contractOf = (path: string): string | undefined => layout.contracts.find((c) => under(path, c));
  for (const [from, to] of edges(graph)) {
    const own = contractOf(from);
    if (own !== undefined && !under(to, own)) {
      out.push({
        rule: "R3",
        key: `${from} -> ${to}`,
        message: `R3 app boundary: contracts package ${own} imports ${to}; a contracts package imports no workspace file outside itself, so move what it needs into ${own}.`,
      });
    }
    const kernel = layout.kernel;
    if (kernel !== undefined && under(from, kernel) && !under(to, kernel) && contractOf(to) === undefined) {
      out.push({
        rule: "R3",
        key: `${from} -> ${to}`,
        message: `R3 app boundary: kernel file ${from} imports ${to}; the kernel imports only contracts packages (${layout.contracts.join(", ")}), so inject what it needs instead.`,
      });
    }
  }
  return out;
}

/** Test files are never counted; files under the layout's kernel are the one legal home of platform access. */
export function r4PlatformAccess(graph: Graph, layout?: Pick<Layout, "kernel">): Violation[] {
  const out: Violation[] = [];
  const kernel = layout?.kernel;
  for (const file of graph.files.values()) {
    if (file.isTest) continue;
    if (kernel !== undefined && under(file.path, kernel)) continue;
    for (const kind of file.platform) {
      out.push({
        rule: "R4",
        key: `${kind} ${file.path}`,
        message: `R4 platform access: ${file.path} uses ${kind}; reach the platform through @agentic/kernel (${kernel ?? "the kernel package"}) instead, not from a new file.`,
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

/** Checked outside the baseline compare: a baselined oversized file may not grow past its count. */
export function r5Growth(graph: Graph, lineBaseline: Readonly<Record<string, number>>): Violation[] {
  const out: Violation[] = [];
  for (const [path, base] of Object.entries(lineBaseline)) {
    const lines = graph.files.get(path)?.lines;
    if (lines === undefined || lines <= base) continue;
    out.push({
      rule: "R5",
      key: `grown ${path}`,
      message: `R5 size: ${path} has ${lines} lines, more than its baseline ${base}; shrink it back to ${base} lines or fewer.`,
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

export function r6Documents(graph: Graph, layout: Layout): Violation[] {
  const out: Violation[] = [];
  for (const doc of graph.docs) {
    if (isAllowedDoc(doc.path, layout)) continue;
    out.push({
      rule: "R6",
      key: doc.path,
      message: `R6 documents: ${doc.path} is not an allowed document; delete it or keep it outside the repo (plans, specs, research and decision logs live outside).`,
    });
  }
  return out.sort((x, y) => (x.key < y.key ? -1 : 1));
}

/** Checked outside the baseline compare: the rules-doc cap and the per-file line caps. */
export function r6Caps(graph: Graph, layout: Layout, lineBaseline: Readonly<Record<string, number>>): Violation[] {
  const out: Violation[] = [];
  const allowed = new Set<string>();
  for (const doc of graph.docs) {
    if (!isAllowedDoc(doc.path, layout)) continue;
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
  tests: "test files under the test roots",
};

/** How far a coverage count may rise above its baseline before the baseline must be raised. */
export const COVERAGE_SLACK = 25;

export function r7Coverage(coverage: Coverage, baseline: Coverage): Violation[] {
  const out: Violation[] = [];
  for (const key of Object.keys(COVERAGE_LABELS) as (keyof Coverage)[]) {
    if (coverage[key] < baseline[key]) {
      out.push({
        rule: "R7",
        key,
        message: `R7 coverage counter: ${COVERAGE_LABELS[key]} matches ${coverage[key]} files, below the baseline ${baseline[key]}; make the check cover the missing files again.`,
      });
    } else if (coverage[key] > baseline[key] + COVERAGE_SLACK) {
      out.push({
        rule: "R7",
        key: `${key} above`,
        message: `R7 coverage counter: ${COVERAGE_LABELS[key]} matches ${coverage[key]} files, more than ${COVERAGE_SLACK} above the baseline ${baseline[key]}; raise the R7 baseline to ${coverage[key]}.`,
      });
    }
  }
  return out;
}

export function r8ComputedImport(graph: Graph): Violation[] {
  const out: Violation[] = [];
  for (const file of graph.files.values()) {
    for (const form of file.computed) {
      out.push({
        rule: "R8",
        key: `${file.path} ${form}`,
        message: `R8 computed import: ${file.path} uses ${form}; import it with a literal path so the architecture test can see it.`,
      });
    }
  }
  return out.sort((x, y) => (x.key < y.key ? -1 : 1));
}

export function r9TestImport(graph: Graph): Violation[] {
  const out: Violation[] = [];
  for (const [from, to] of edges(graph)) {
    if (graph.files.get(from)?.isTest !== false || graph.files.get(to)?.isTest !== true) continue;
    out.push({
      rule: "R9",
      key: `${from} -> ${to}`,
      message: `R9 test import: ${from} is not a test but imports the test file ${to}; move what it needs into a non-test file.`,
    });
  }
  return out;
}

export function r10Layout(graph: Graph, layout: Layout): Violation[] {
  const out: Violation[] = [];
  const roots: { root: string; listed: ReadonlySet<string>; fix: string }[] = [
    { root: layout.daemonRoot, listed: new Set([...layout.domains, ...layout.nonDomains]), fix: "to domains or to nonDomains" },
  ];
  if (layout.appRoot !== undefined) {
    roots.push({ root: layout.appRoot, listed: new Set(layout.appFolders ?? []), fix: "to appFolders, or move it under the domain root" });
  }
  if (layout.packageFolders !== undefined) {
    roots.push({ root: layout.daemonPackage, listed: new Set(layout.packageFolders), fix: "to packageFolders, or move it under the domain root" });
  }
  for (const { root, listed, fix } of roots) {
    const folders = new Set<string>();
    for (const path of graph.tracked) {
      if (!under(path, root)) continue;
      const rest = path.slice(root.length + 1);
      const slash = rest.indexOf("/");
      if (slash !== -1) folders.add(rest.slice(0, slash));
    }
    for (const folder of [...folders].sort()) {
      if (listed.has(folder)) continue;
      const path = `${root}/${folder}`;
      out.push({
        rule: "R10",
        key: `folder ${path}`,
        message: `R10 layout: ${path} is not listed in packages/e2e/src/arch/layout.ts; add "${folder}" ${fix} there.`,
      });
    }
  }
  for (const path of [...graph.symlinks].sort()) {
    if (!layout.sourceRoots.some((root) => under(path, root))) continue;
    out.push({
      rule: "R10",
      key: `symlink ${path}`,
      message: `R10 layout: ${path} is a tracked symlink, which the architecture test cannot follow; replace it with the real file or folder.`,
    });
  }
  return out;
}

/**
 * R11: a domain imports no domain above it in layout.domainOrder (lowest first). Every domain,
 * listed in layout.domains or present as a folder under daemonRoot, must be in the order.
 */
export function r11DomainOrder(graph: Graph, layout: Layout): Violation[] {
  const order = layout.domainOrder ?? [];
  const rank = new Map(order.map((d, i) => [d, i]));
  const out: Violation[] = [];
  const present = new Set(layout.domains);
  for (const path of graph.tracked) {
    if (!under(path, layout.daemonRoot)) continue;
    const rest = path.slice(layout.daemonRoot.length + 1);
    const slash = rest.indexOf("/");
    if (slash !== -1) present.add(rest.slice(0, slash));
  }
  for (const domain of [...present].sort()) {
    if (rank.has(domain) || layout.nonDomains.includes(domain)) continue;
    out.push({
      rule: "R11",
      key: `unordered ${domain}`,
      message: `R11 domain order: domain "${domain}" is not in domainOrder of packages/e2e/src/arch/layout.ts; add it to the order, above every domain it imports.`,
    });
  }
  for (const [from, to] of edges(graph)) {
    const a = domainOf(from, layout);
    const b = domainOf(to, layout);
    if (a === null || b === null || a === b) continue;
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra === undefined || rb === undefined || ra > rb) continue;
    out.push({
      rule: "R11",
      key: `${from} -> ${to}`,
      message: `R11 domain order: ${from} in domain "${a}" imports ${to} from the higher domain "${b}"; depend downward only: move the shared type or code down into "${a}" or a lower domain, or pass it in from the composition root.`,
    });
  }
  return out.sort((x, y) => (x.key < y.key ? -1 : 1));
}

export interface RuleResult {
  rule: RuleId;
  baseline: number;
  /** Violations not in the baseline. */
  fresh: Violation[];
  /** Baseline keys that no longer violate. */
  stale: string[];
}

/** `hard` violations are always new: no baseline entry can excuse them. */
export function compare(rule: RuleId, violations: readonly Violation[], baselineKeys: readonly string[], hard: readonly Violation[] = []): RuleResult {
  const base = new Set(baselineKeys);
  const actual = new Set(violations.map((v) => v.key));
  return {
    rule,
    baseline: baselineKeys.length,
    fresh: [...hard, ...violations.filter((v) => !base.has(v.key))],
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
export function baselineKeys(baseline: Baseline, rule: Exclude<RuleId, "R7" | "R16">): string[] {
  if (rule === "R4") return PLATFORM_KINDS.flatMap((kind) => baseline.R4[kind].map((file) => `${kind} ${file}`));
  if (rule === "R5") return Object.keys(baseline.R5);
  if (rule === "R6") return baseline.R6.outside;
  return baseline[rule];
}
