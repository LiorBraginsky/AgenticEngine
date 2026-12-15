/**
 * Proves the two move commits are pure:
 *
 *   bun scripts/move-kit/verify-pure.ts <commit1> <commit2>
 *
 * commit 1: renames only, each an exact rename (same blob, same mode) to its mapping target,
 *           covering every file of the package. commit 2: no file added, deleted or renamed; code
 *           files change only import specifiers, path strings and path comments; the config files
 *           change only their path lists; baseline.json is exactly the mapped baseline with the same
 *           number of entries per rule. Nothing under a frozen root changes. Exit 0 when pure.
 */
import { posix } from "node:path";
import { baselineCounts, domainRenames, layoutDomains, rewriteBaselineValue, type Json } from "./config-rewrite.js";
import { git, repoRoot, showAt } from "./io.js";
import { BASELINE_FILE, FROZEN_ROOTS, LAYOUT_FILE, PACKAGE_MOVE } from "./mapping.js";
import { createMapper, mapFile, under } from "./paths.js";
import { isConfigFile, lineDiff } from "./plan.js";
import { compareConfig, compareLines, compareSource } from "./verify-logic.js";

interface RawEntry {
  status: string;
  oldMode: string;
  newMode: string;
  oldSha: string;
  newSha: string;
  src: string;
  dst: string;
}

/** `git diff-tree -r -z --raw` output, as entries. */
export function parseRaw(out: string): RawEntry[] {
  const parts = out.split("\0");
  const entries: RawEntry[] = [];
  let i = 0;
  while (i < parts.length) {
    const head = parts[i++]!;
    if (!head.startsWith(":")) continue;
    const [oldMode, newMode, oldSha, newSha, status] = head.slice(1).split(" ") as [string, string, string, string, string];
    const src = parts[i++]!;
    const dst = status.startsWith("R") || status.startsWith("C") ? parts[i++]! : src;
    entries.push({ status, oldMode, newMode, oldSha, newSha, src, dst });
  }
  return entries;
}

function frozen(path: string): boolean {
  return FROZEN_ROOTS.some((r) => under(path, r));
}

/**
 * Commit 1, read without rename detection (files with equal content would pair arbitrarily): every
 * package file is deleted, its mapping target added with the same blob and mode, nothing else.
 */
export function checkRenameCommit(entries: readonly RawEntry[], packageFiles: readonly string[]): string[] {
  const mapper = createMapper();
  const out: string[] = [];
  const added = new Map(entries.filter((e) => e.status === "A").map((e) => [e.dst, e]));
  const used = new Set<string>();
  for (const e of entries) {
    if (e.status === "A") continue;
    if (e.status !== "D") {
      out.push(`commit 1: ${e.status} ${e.src} is not a rename`);
      continue;
    }
    const want = mapFile(mapper, e.src);
    const a = added.get(want);
    if (a === undefined) out.push(`commit 1: ${e.src} is gone but ${want} was not added`);
    else if (a.newSha !== e.oldSha || a.newMode !== e.oldMode) out.push(`commit 1: ${e.src} -> ${want} is not an exact rename (content or mode changed)`);
    used.add(want);
    if (frozen(e.src) || frozen(want)) out.push(`commit 1: ${e.src} touches a frozen root`);
  }
  for (const dst of added.keys()) if (!used.has(dst)) out.push(`commit 1: ${dst} was added but is no mapping target`);
  const deleted = new Set(entries.filter((e) => e.status === "D").map((e) => e.src));
  for (const f of packageFiles) if (!deleted.has(f)) out.push(`commit 1: ${f} was not moved`);
  return out;
}

const SOURCE = /\.(ts|tsx|js|mjs|cjs|jsx)$/;

/** Checks one file of commit 2. `before` is at commit 1, `after` at commit 2. */
export function checkPathChange(path: string, before: string, after: string, layoutAtCommit1: string): string[] {
  if (frozen(path)) return [`commit 2: ${path} is under a frozen root`];
  if (path === BASELINE_FILE) return checkBaseline(before, after, layoutAtCommit1);
  if (isConfigFile(path)) return compareConfig(path, before, after);
  if (SOURCE.test(path)) return compareSource(path, before, after);
  return compareLines(path, before, after);
}

export function checkBaseline(before: string, after: string, layoutText: string): string[] {
  const old = JSON.parse(before) as Record<string, Json>;
  const next = JSON.parse(after) as Record<string, Json>;
  const out: string[] = [];
  const a = baselineCounts(old);
  const b = baselineCounts(next);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    console.log(`  baseline ${k}: ${a[k] ?? 0} -> ${b[k] ?? 0}`);
    if (a[k] !== b[k]) out.push(`baseline.json: ${k} has ${a[k] ?? 0} entries before and ${b[k] ?? 0} after`);
  }
  let layout: { daemonRoot: string; domains: string[] };
  try {
    layout = layoutDomains(layoutText);
  } catch (e) {
    return [...out, `baseline.json: ${(e as Error).message} (layout.ts at commit 1)`];
  }
  const mapper = createMapper();
  const want = rewriteBaselineValue(mapper, old, domainRenames(mapper, layout.daemonRoot, layout.domains));
  if (JSON.stringify(want) !== JSON.stringify(next)) out.push("baseline.json: differs from the old baseline mapped through the mapping (an entry was added, dropped or changed)");
  if (JSON.stringify(old.R7) !== JSON.stringify(next.R7)) out.push("baseline.json: R7 coverage counts changed");
  return out;
}

function main(argv: readonly string[]): number {
  const [c1, c2] = argv;
  if (c1 === undefined || c2 === undefined) {
    console.error("usage: verify-pure.ts <commit1: renames> <commit2: paths>");
    return 2;
  }
  const root = repoRoot(".");
  const problems: string[] = [];
  const parent = git(root, ["rev-parse", `${c2}^`]).trim();
  if (parent !== git(root, ["rev-parse", c1]).trim()) problems.push(`${c2} is not a child of ${c1}`);

  const packageFiles = git(root, ["ls-tree", "-r", "-z", "--name-only", `${c1}^`, "--", PACKAGE_MOVE.from]).split("\0").filter((p) => p !== "");
  const renames = parseRaw(git(root, ["diff-tree", "-r", "-z", "--raw", "--no-renames", `${c1}^`, c1]));
  problems.push(...checkRenameCommit(renames, packageFiles));
  console.log(`commit 1: ${renames.length} entries, ${packageFiles.length} package files`);

  const changes = parseRaw(git(root, ["diff-tree", "-r", "-z", "--raw", "--no-renames", c1, c2]));
  const layout = showAt(root, c1, LAYOUT_FILE) ?? "";
  let config = 0;
  for (const e of changes) {
    if (e.status !== "M" || e.oldMode !== e.newMode) {
      problems.push(`commit 2: ${e.status} ${e.src} (only content changes are allowed)`);
      continue;
    }
    const before = showAt(root, c1, e.src) ?? "";
    const after = showAt(root, c2, e.src) ?? "";
    if (isConfigFile(e.src)) {
      config++;
      console.log(`-- config ${e.src}`);
      if (e.src !== BASELINE_FILE) for (const line of lineDiff(before, after)) console.log(`  ${line}`);
    }
    problems.push(...checkPathChange(e.src, before, after, layout));
  }
  console.log(`commit 2: ${changes.length} files changed (${config} config)`);
  if (problems.length > 0) {
    console.log(`NOT PURE (${problems.length}):`);
    for (const p of problems) console.log(`  ${p}`);
    return 1;
  }
  console.log(`PURE: ${posix.basename(c1)} renames only, ${posix.basename(c2)} paths only`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
