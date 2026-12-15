/**
 * Proves the two move commits are pure:
 *
 *   bun scripts/move-kit/verify-pure.ts <commit1> <commit2>
 *
 * commit 1: renames only, each an exact rename (same blob, same mode) to its mapping target,
 *           covering every file of the package.
 * commit 2: exactly what the kit's own rewrite step makes of commit 1. The rewrite is run here, in
 *           memory, on the tree of commit 1; the tree of commit 2 must equal its result byte for
 *           byte, file by file, with no extra and no missing file. Config files, bun.lock and
 *           baseline.json fall under the same comparison. baseline.json's entries per rule are also
 *           counted before and after. Exit 0 when pure, 1 with the files and first differing lines.
 */
import { baselineCounts, type Json } from "./config-rewrite.js";
import { git, readBlobs, repoRoot, treeAt, type TreeEntry } from "./io.js";
import { BASELINE_FILE, FROZEN_ROOTS, PACKAGE_MOVE } from "./mapping.js";
import { createMapper, mapFile, under } from "./paths.js";
import { isConfigFile, planAfterRenames } from "./plan.js";
import { compareToPlan } from "./verify-logic.js";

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

/** Entries per rule of baseline.json at both commits: problems when a count differs. */
export function checkBaselineCounts(before: string, after: string): string[] {
  const a = baselineCounts(JSON.parse(before) as Record<string, Json>);
  const b = baselineCounts(JSON.parse(after) as Record<string, Json>);
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    console.log(`  baseline ${k}: ${a[k] ?? 0} -> ${b[k] ?? 0}`);
    if (a[k] !== b[k]) out.push(`baseline.json: ${k} has ${a[k] ?? 0} entries before and ${b[k] ?? 0} after`);
  }
  return out;
}

const REGULAR = new Set(["100644", "100755"]);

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

  // The kit's rewrite step, run in memory on the tree of commit 1.
  const tree1 = treeAt(root, c1);
  const tree2 = treeAt(root, c2);
  const regular = (t: ReadonlyMap<string, TreeEntry>): TreeEntry[] => [...t.values()].filter((e) => REGULAR.has(e.mode));
  const blobs = readBlobs(root, [...regular(tree1), ...regular(tree2)].map((e) => e.sha));
  const decoder = new TextDecoder();
  const text = (sha: string): string => {
    const b = blobs.get(sha);
    if (b === undefined) throw new Error(`blob ${sha} is not a regular file`);
    return decoder.decode(b);
  };
  const files = [...tree1].filter(([, e]) => REGULAR.has(e.mode)).map(([p]) => p).sort();
  let planned: Map<string, string>;
  try {
    const plan = planAfterRenames(files, (p) => text(tree1.get(p)!.sha));
    planned = new Map(plan.changes.map((c) => [c.newPath, c.after]));
  } catch (e) {
    console.log(`NOT PURE: the kit's rewrite step fails on commit 1: ${(e as Error).message}`);
    return 1;
  }
  const changed = [...tree2].filter(([p, e]) => tree1.get(p)?.sha !== e.sha).length;
  console.log(`commit 2: ${changed} files differ from commit 1; the kit rewrites ${planned.size}`);
  for (const p of [...planned.keys()].filter(isConfigFile)) console.log(`  config ${p}`);
  problems.push(...compareToPlan(tree1, tree2, planned, text));
  const b1 = tree1.get(BASELINE_FILE);
  const b2 = tree2.get(BASELINE_FILE);
  if (b1 !== undefined && b2 !== undefined) {
    try {
      problems.push(...checkBaselineCounts(text(b1.sha), text(b2.sha)));
    } catch (e) {
      problems.push(`baseline.json: cannot count its entries: ${(e as Error).message}`);
    }
  }
  for (const p of tree2.keys()) if (frozen(p) && tree1.get(p)?.sha !== tree2.get(p)?.sha) problems.push(`${p} is under a frozen root`);

  if (problems.length > 0) {
    console.log(`NOT PURE (${problems.length}):`);
    for (const p of problems) console.log(`  ${p}`);
    return 1;
  }
  console.log(`PURE: ${c1} renames only, ${c2} exactly the kit's rewrite of it`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
