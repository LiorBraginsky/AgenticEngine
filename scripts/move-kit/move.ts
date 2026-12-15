/**
 * Moves packages/daemon to apps/daemon in two steps, one commit each (verify-pure.ts checks both):
 *
 *   bun scripts/move-kit/move.ts --dry-run        print the plan, change nothing (--verbose: every diff)
 *   bun scripts/move-kit/move.ts --step=rename    git mv every mapping entry      -> commit 1
 *   bun scripts/move-kit/move.ts --step=rewrite   rewrite imports, path strings,
 *                                                 and the config path lists       -> commit 2
 *
 * Prints every config file it changes with the exact changed lines, and every warning. After the
 * rewrite (and in --dry-run, on the planned result) it scans every tracked text file outside the kit
 * for the old package path and exits 1 when one is left in a code or config file.
 */
import { posix } from "node:path";
import { git, ensureDir, exists, readBytes, readText, repoRoot, trackedFiles, writeText } from "./io.js";
import { baselineCounts } from "./config-rewrite.js";
import { asText, formatLeftovers, scanLeftovers } from "./leftovers.js";
import { BASELINE_FILE, PACKAGE_MOVE } from "./mapping.js";
import { buildPlan, isConfigFile, lineDiff, planAfterRenames, type Plan } from "./plan.js";
import { createMapper, mapFile, under } from "./paths.js";

export { oldPathOf } from "./plan.js";

function printPlan(plan: Plan, step: string, verbose: boolean): void {
  console.log(`== renames (${plan.renames.length} git mv)`);
  for (const r of plan.renames) console.log(`  ${r.from} -> ${r.to}`);
  const config = plan.changes.filter((c) => isConfigFile(c.newPath));
  const other = plan.changes.filter((c) => !isConfigFile(c.newPath));
  console.log(`== ${step === "dry-run" ? "would change" : "changed"}: ${plan.changes.length} files (${config.length} config, ${other.length} code/test/script)`);
  for (const c of other) {
    console.log(`  ${c.newPath}`);
    if (verbose) for (const line of lineDiff(c.before, c.after)) console.log(`    ${line}`);
  }
  console.log("== config files, exact changed lines");
  for (const c of config) {
    console.log(`-- ${c.newPath}`);
    if (c.newPath === BASELINE_FILE && !verbose) {
      const before = baselineCounts(JSON.parse(c.before) as Record<string, never>);
      const after = baselineCounts(JSON.parse(c.after) as Record<string, never>);
      const changed = lineDiff(c.before, c.after).filter((l) => l.startsWith("+")).length;
      console.log(`  ${changed} entries re-pathed and re-sorted (--verbose shows them); entries per rule before -> after:`);
      for (const k of Object.keys(before)) console.log(`    ${k}: ${before[k]} -> ${after[k]}`);
      continue;
    }
    for (const line of lineDiff(c.before, c.after)) console.log(`  ${line}`);
  }
  console.log(`== warnings (${plan.warnings.length}): check each by hand`);
  for (const w of plan.warnings) console.log(`  ${w}`);
}

/** Every tracked text file as it is after the rewrite: `textOf` gives its text, or null when binary. */
function leftoverScan(files: readonly string[], textOf: (path: string) => string | null): number {
  const texts: { path: string; text: string }[] = [];
  for (const path of files) {
    const text = textOf(path);
    if (text !== null) texts.push({ path, text });
  }
  const hits = scanLeftovers(texts);
  for (const line of formatLeftovers(hits)) console.log(line);
  return hits.some((h) => h.kind === "block") ? 1 : 0;
}

function main(argv: readonly string[]): number {
  const step = argv.includes("--dry-run") ? "dry-run" : argv.find((a) => a.startsWith("--step="))?.slice("--step=".length);
  if (step !== "dry-run" && step !== "rename" && step !== "rewrite") {
    console.error("usage: move.ts --dry-run | --step=rename | --step=rewrite");
    return 2;
  }
  const root = repoRoot(".");
  if (git(root, ["status", "--porcelain", "--untracked-files=no"]).trim() !== "") {
    console.error("the working tree is not clean; commit or stash first");
    return 1;
  }
  const files = trackedFiles(root);
  const before = files.some((f) => under(f, PACKAGE_MOVE.from));
  const after = files.some((f) => under(f, PACKAGE_MOVE.to));
  if (step === "rewrite" ? before || !after : !before || after) {
    console.error(step === "rewrite" ? `run --step=rename and commit it first (${PACKAGE_MOVE.to} must be tracked, ${PACKAGE_MOVE.from} gone)` : `${PACKAGE_MOVE.from} must be tracked and ${PACKAGE_MOVE.to} absent`);
    return 1;
  }
  // The plan is always computed on the tree as it was before the move.
  const read = (path: string): string => readText(root, path);
  const plan = step === "rewrite" ? planAfterRenames(files, read) : buildPlan(files, read);
  printPlan(plan, step, argv.includes("--verbose"));
  if (step === "rename") {
    for (const r of plan.renames) {
      ensureDir(root, posix.dirname(r.to));
      git(root, ["mv", r.from, r.to]);
    }
    console.log(`renamed ${plan.renames.length} entries. Commit this (renames only), then run --step=rewrite.`);
    if (exists(root, PACKAGE_MOVE.from)) console.log(`${PACKAGE_MOVE.from}/ still holds untracked files (its node_modules); delete that folder by hand and run bun install after the move.`);
    return 0;
  }
  if (step === "rewrite") {
    for (const c of plan.changes) writeText(root, c.newPath, c.after);
    console.log(`rewrote ${plan.changes.length} files. Commit them as they are (paths only); bun install afterwards must leave bun.lock unchanged.`);
    return leftoverScan(trackedFiles(root), (p) => asText(readBytes(root, p)));
  }
  // --dry-run: the scan on the planned result, nothing written.
  const mapper = createMapper();
  const planned = new Map(plan.changes.map((c) => [c.newPath, c.after]));
  const newOf = new Map(files.map((f) => [mapFile(mapper, f), f]));
  return leftoverScan([...newOf.keys()].sort(), (p) => planned.get(p) ?? asText(readBytes(root, newOf.get(p)!)));
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
