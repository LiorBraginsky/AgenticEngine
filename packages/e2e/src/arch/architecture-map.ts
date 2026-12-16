/**
 * The architecture map (ARCHITECTURE.md), rendered from the import graph, the layout and the route
 * table. Pure and deterministic: everything is sorted or kept in a source order, no timestamps.
 */
import { posix } from "node:path";
import ts from "typescript";
import type { Graph, SourceText, WorkspacePackage } from "./graph.js";
import type { Layout } from "./layout.js";
import { domainOf } from "./rules.js";

export const MAP_PATH = "ARCHITECTURE.md";
export const MAP_COMMAND = "bun run map";
export const MAP_MAX_LINES = 58;
export const BASELINE_PATH = "packages/e2e/src/arch/baseline.json";

export interface MapRoute {
  surface: string;
  auth: string;
}

export interface MapInput {
  graph: Graph;
  packages: readonly WorkspacePackage[];
  layout: Layout;
  /** Repo-relative path of the route table, and its routes in table order. */
  routeTable: string;
  routes: readonly MapRoute[];
  /** Scanned sources: a string literal naming `<sourceRoot>/<folder>/` of a non-package folder is a process edge. */
  sources: readonly SourceText[];
}

const under = (path: string, dir: string): boolean => path.startsWith(`${dir}/`);
const nodeId = (unit: string): string => unit.replace(/[^A-Za-z0-9]/g, "_");

/** The unit a file belongs to: its domain, else its workspace package (by folder name), else null. */
export function unitOf(path: string, packages: readonly WorkspacePackage[], layout: Layout): string | null {
  const domain = domainOf(path, layout);
  if (domain !== null) return domain;
  const pkg = packages.filter((p) => under(path, p.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];
  return pkg === undefined ? null : posix.basename(pkg.dir);
}

/** Tracked folders directly under the package roots that are not workspace packages (another runtime, run as a process). */
function processFolders(input: MapInput): string[] {
  const roots = new Set(input.packages.map((p) => posix.dirname(p.dir)));
  const dirs = new Set(input.packages.map((p) => p.dir));
  const out = new Set<string>();
  for (const path of input.graph.tracked) {
    const parts = path.split("/");
    if (parts.length < 3) continue;
    const dir = `${parts[0]}/${parts[1]}`;
    if (roots.has(parts[0] ?? "") && !dirs.has(dir)) out.add(dir);
  }
  return [...out].sort();
}

/** Cross-unit import edges of non-test files, and process edges from path or spawn call arguments naming a process folder. */
function unitEdges(input: MapInput, processes: readonly string[]): { imports: Map<string, Set<string>>; runs: Map<string, Set<string>> } {
  const { graph, packages, layout } = input;
  const imports = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, from: string, to: string): void => {
    if (from === to) return;
    const set = map.get(from) ?? new Set<string>();
    set.add(to);
    map.set(from, set);
  };
  for (const file of graph.files.values()) {
    if (file.isTest) continue;
    const from = unitOf(file.path, packages, layout);
    if (from === null) continue;
    for (const imp of file.imports) {
      const to = imp.target === null ? null : unitOf(imp.target, packages, layout);
      if (to !== null) add(imports, from, to);
    }
  }
  const runs = new Map<string, Set<string>>();
  for (const source of input.sources) {
    if (graph.files.get(source.path)?.isTest !== false) continue;
    const from = unitOf(source.path, packages, layout);
    if (from === null) continue;
    const literals = pathCallLiterals(source);
    for (const dir of processes) {
      if (literals.some((lit) => lit.includes(`${dir}/`))) add(runs, from, posix.basename(dir));
    }
  }
  return { imports, runs };
}

/** Calls whose string arguments name a file to run: path joins and process starts. */
const PATH_CALLS = new Set(["resolve", "join", "spawn", "spawnSync", "execFile", "runProcess"]);

/** String literals passed directly to a PATH_CALLS call in code; comments and plain constants are not counted. */
export function pathCallLiterals(source: SourceText): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (PATH_CALLS.has(name)) {
        for (const arg of node.arguments) if (ts.isStringLiteralLike(arg)) out.push(arg.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, false));
  return out;
}

/** Units in map order: apps, domains (lowest first), kernel, contracts, other packages, processes. */
function unitOrder(input: MapInput, processes: readonly string[]): { apps: string[]; domains: string[]; kernel: string[]; contracts: string[]; others: string[]; procs: string[] } {
  const { layout, packages } = input;
  const name = (dir: string): string => posix.basename(dir);
  const apps = [layout.overlayApp, layout.daemonPackage].map(name);
  const domains = [...(layout.domainOrder ?? layout.domains)];
  const kernel = layout.kernel === undefined ? [] : [name(layout.kernel)];
  const contracts = layout.contracts.map(name);
  const taken = new Set([...apps, ...kernel, ...contracts]);
  const others = packages.map((p) => name(p.dir)).filter((n) => !taken.has(n)).sort();
  return { apps, domains, kernel, contracts, others, procs: processes.map(name) };
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)];
}

export function renderArchitectureMap(input: MapInput): string {
  const processes = processFolders(input);
  const order = unitOrder(input, processes);
  const all = [...order.apps, ...order.domains, ...order.kernel, ...order.contracts, ...order.others, ...order.procs];
  const rank = new Map(all.map((u, i) => [u, i]));
  const byRank = (a: string, b: string): number => (rank.get(a) ?? all.length) - (rank.get(b) ?? all.length) || (a < b ? -1 : a > b ? 1 : 0);
  const { imports, runs } = unitEdges(input, processes);
  const { layout } = input;

  const label = (u: string): string => `${nodeId(u)}["${u}"]`;
  const mermaid = [
    "```mermaid",
    "flowchart TD",
    `  ${[...[...order.apps, ...order.kernel, ...order.contracts, ...order.others].map(label), ...order.procs.map((u) => `${nodeId(u)}[/"${u} (process)"/]`)].join("; ")}`,
    `  subgraph domains["domains, lowest first: ${order.domains.join(" < ")}"]`,
    `    ${order.domains.map(label).join("; ")}`,
    "  end",
  ];
  for (const from of all) {
    const to = [...(imports.get(from) ?? [])].sort(byRank);
    if (to.length > 0) mermaid.push(`  ${nodeId(from)} --> ${to.map(nodeId).join(" & ")}`);
    const run = [...(runs.get(from) ?? [])].sort(byRank);
    if (run.length > 0) mermaid.push(`  ${nodeId(from)} -.->|runs| ${run.map(nodeId).join(" & ")}`);
  }
  mermaid.push("```");

  const domainSet = new Set(order.domains);
  const domainRows = order.domains.map((d, i) => {
    const today = [...(imports.get(d) ?? [])].filter((u) => domainSet.has(u)).sort(byRank);
    const may = i === 0 ? "no domain" : i === 1 ? `${order.domains[0]}` : `${order.domains[0]} … ${order.domains[i - 1]}`;
    return [String(i + 1), d, may, today.length === 0 ? "none" : today.join(", ")];
  });

  const surfaces: string[] = [];
  const counts = new Map<string, Map<string, number>>();
  for (const route of input.routes) {
    if (!counts.has(route.surface)) {
      surfaces.push(route.surface);
      counts.set(route.surface, new Map());
    }
    const auth = counts.get(route.surface) as Map<string, number>;
    auth.set(route.auth, (auth.get(route.auth) ?? 0) + 1);
  }
  const routeRows = surfaces.map((s) => {
    const auth = counts.get(s) as Map<string, number>;
    const total = [...auth.values()].reduce((a, b) => a + b, 0);
    return [s, String(total), [...auth.entries()].map(([level, n]) => `${level} ${n}`).join(", ")];
  });

  const door = `${layout.daemonRoot}/<domain>/index.ts`;
  return [
    `# Architecture map (generated from code by \`${MAP_COMMAND}\`; do not edit by hand)`,
    "",
    "Arrows are import edges of non-test files, aggregated per app, domain and package. Rule: dependencies",
    `point down (apps -> domains -> kernel -> contracts); a domain is imported only through \`${door}\`, the kernel only through \`${layout.kernelDoor ?? layout.kernel ?? "its index"}\`.`,
    `The exceptions still open are listed in \`${BASELINE_PATH}\`.`,
    "",
    ...mermaid,
    "",
    "## Domains (a domain may import only domains above it, the kernel and the contracts packages)",
    ...table(["#", "Domain", "May import", "Imports today"], domainRows),
    "",
    `## Routes (\`${input.routeTable}\`, ${input.routes.length} routes; auth level per route)`,
    ...table(["Surface", "Routes", "Auth"], routeRows),
    "",
  ].join("\n");
}
