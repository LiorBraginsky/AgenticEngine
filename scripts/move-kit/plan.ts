/**
 * The whole move as a pure plan: which files are renamed, and the new text of every file whose
 * paths change. The caller supplies the old tree (paths and a reader); nothing is written here.
 */
import { posix } from "node:path";
import { BASELINE_FILE, CONFIG_FILES, CONFIG_PATTERNS, FROZEN_ROOTS, KIT_ROOT, LAYOUT_FILE, MAPPING, PACKAGE_MOVE, type MapEntry } from "./mapping.js";
import { rewriteBaseline, rewriteBunLock, rewriteEslintConfig, rewriteLayout, rewriteRootPackageJson, rewriteTsconfig } from "./config-rewrite.js";
import { createMapper, mapFile, rewriteRepoPaths, under, type PathMapper } from "./paths.js";
import { rewriteSource, type FileResult } from "./source-rewrite.js";

export interface Change {
  oldPath: string;
  newPath: string;
  before: string;
  after: string;
}

export interface Plan {
  renames: MapEntry[];
  changes: Change[];
  warnings: string[];
}

const SOURCE = /\.(ts|tsx|js|mjs|cjs|jsx)$/;
const TEXT = /\.(json|jsonc|ya?ml|sh|lock|toml)$/;

/** Problems that make the mapping unusable for this tree: every package file maps exactly once. */
export function mappingProblems(oldFiles: readonly string[], mapping: readonly MapEntry[] = MAPPING): string[] {
  const out: string[] = [];
  const targets = new Map<string, string>();
  for (const f of oldFiles) {
    if (!under(f, PACKAGE_MOVE.from)) continue;
    const hits = mapping.filter((e) => under(f, e.from));
    if (hits.length !== 1) {
      out.push(`${f} matches ${hits.length} mapping entries`);
      continue;
    }
    const e = hits[0]!;
    const to = e.to + f.slice(e.from.length);
    const prev = targets.get(to);
    if (prev !== undefined) out.push(`${prev} and ${f} both map to ${to}`);
    targets.set(to, f);
  }
  for (const e of mapping) {
    if (!oldFiles.some((f) => under(f, e.from))) out.push(`mapping entry ${e.from} matches no tracked file`);
    if (posix.basename(e.from) !== posix.basename(e.to)) out.push(`mapping entry ${e.from} -> ${e.to} renames the last segment`);
  }
  const all = new Set(oldFiles);
  for (const to of targets.keys()) if (all.has(to) && !under(to, PACKAGE_MOVE.from)) out.push(`${to} already exists`);
  return out;
}

export function isConfigFile(newPath: string): boolean {
  return newPath === BASELINE_FILE || CONFIG_FILES.includes(newPath) || CONFIG_PATTERNS.some((re) => re.test(newPath));
}

function rewriteOne(
  mapper: PathMapper,
  oldPath: string,
  text: string,
  oldFiles: readonly string[],
  known: (p: string) => boolean,
): FileResult | null {
  const newPath = mapFile(mapper, oldPath);
  const base = posix.basename(oldPath);
  if (oldPath === BASELINE_FILE) return rewriteBaseline(mapper, text);
  if (oldPath === LAYOUT_FILE) return rewriteLayout(mapper, text);
  if (oldPath === "bun.lock") return rewriteBunLock(mapper, text);
  if (oldPath === "eslint.config.js") return rewriteEslintConfig(mapper, oldPath, text, oldFiles);
  if (/^tsconfig.*\.json$/.test(base)) return rewriteTsconfig(mapper, oldPath, text, oldFiles);
  if (oldPath === "package.json") return rewriteRootPackageJson(mapper, text);
  if (SOURCE.test(oldPath)) return rewriteSource(mapper, oldPath, newPath, text, known);
  if (TEXT.test(oldPath)) return rewriteRepoPaths(mapper, text);
  return null;
}

/** The plan for a tree in its state before the move. */
export function buildPlan(oldFiles: readonly string[], read: (oldPath: string) => string, mapping: readonly MapEntry[] = MAPPING): Plan {
  const problems = mappingProblems(oldFiles, mapping);
  if (problems.length > 0) throw new Error(`the mapping does not fit this tree:\n${problems.join("\n")}`);
  const mapper = createMapper(mapping);
  const knownPaths = new Set<string>();
  for (const f of oldFiles) for (let d = f; d !== "." && d !== ""; d = posix.dirname(d)) knownPaths.add(d);
  const known = (p: string): boolean => knownPaths.has(p);
  const plan: Plan = { renames: mapping.filter((e) => oldFiles.some((f) => under(f, e.from))), changes: [], warnings: [] };
  for (const oldPath of oldFiles) {
    if (FROZEN_ROOTS.some((r) => under(oldPath, r)) || under(oldPath, KIT_ROOT)) continue;
    if (!SOURCE.test(oldPath) && !TEXT.test(oldPath)) continue;
    const before = read(oldPath);
    const result = rewriteOne(mapper, oldPath, before, oldFiles, known);
    if (result === null) continue;
    plan.warnings.push(...result.warnings);
    if (result.text !== before) plan.changes.push({ oldPath, newPath: mapFile(mapper, oldPath), before, after: result.text });
  }
  return plan;
}

/** The path a file had before the move, from its path after the renames. */
export function oldPathOf(path: string, mapping: readonly MapEntry[] = MAPPING): string {
  const e = mapping.find((x) => under(path, x.to));
  return e === undefined ? path : e.from + path.slice(e.to.length);
}

/**
 * The rewrite step's plan for a tree after the rename commit: `files` are its tracked paths, `read`
 * reads one by its path there. move.ts --step=rewrite writes this plan; verify-pure.ts recomputes
 * it from commit 1 and requires commit 2 to be exactly its result.
 */
export function planAfterRenames(files: readonly string[], read: (path: string) => string, mapping: readonly MapEntry[] = MAPPING): Plan {
  const newOf = new Map(files.map((f) => [oldPathOf(f, mapping), f]));
  return buildPlan([...newOf.keys()].sort(), (oldPath) => read(newOf.get(oldPath) ?? oldPath), mapping);
}

/** A line diff: "-" and "+" lines with their line numbers, from a longest common subsequence. */
export function lineDiff(a: string, b: string): string[] {
  const x = a.split("\n");
  const y = b.split("\n");
  const n = x.length;
  const m = y.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i]![j] = x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      i++;
      j++;
    } else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      out.push(`-${i + 1}: ${x[i]}`);
      i++;
    } else {
      out.push(`+${j + 1}: ${y[j]}`);
      j++;
    }
  }
  return out;
}
