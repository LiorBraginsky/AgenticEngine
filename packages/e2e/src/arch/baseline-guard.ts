/**
 * Fails a pull request whose baseline.json grows compared with its base branch:
 *
 *   bun packages/e2e/src/arch/baseline-guard.ts <git-ref>      (e.g. HEAD^1 or origin/main-v2)
 *
 * The architecture test keeps the tree within the baseline; this keeps the baseline itself from
 * being raised. List rules are compared by entry count (a folder move re-paths entries without
 * growing them), the line caps of R5 and R6.lines by key count and per-key value, and the R7
 * coverage floors may not go down. Counts let a fixed entry be swapped for a new one in the same
 * rule; the architecture test still names every new violation, so a swap is visible in review. Exit 0 when nothing grew, 1 with one line per problem, 2 when git
 * fails. Raising the baseline is the owner's decision; this check is how it stays one.
 */
import { gitShowAt, readRepoText, runScript } from "../harness.js";
import { BaselineSchema } from "./rules.js";

export const BASELINE_FILE = "packages/e2e/src/arch/baseline.json";

/** The base side: an older baseline may lack a rule section or an R4 kind the current one has. */
export const BaseBaselineSchema = BaselineSchema.deepPartial();

const NO_RAISE = "fix the new violation instead (raising the baseline is the owner's decision)";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNumberMap(v: Record<string, unknown>): v is Record<string, number> {
  return Object.values(v).every((x) => typeof x === "number");
}

function floors(path: string, base: unknown, next: Record<string, unknown>, out: string[]): void {
  const old = isRecord(base) ? base : {};
  for (const [k, v] of Object.entries(next)) {
    const was = old[k];
    if (typeof v === "number" && typeof was === "number" && v < was) {
      out.push(`${path}.${k} is ${v}, below its floor ${was} on the base branch; restore ${was} (lowering a coverage floor loosens the check).`);
    }
  }
}

function caps(path: string, base: unknown, next: Record<string, number>, out: string[]): void {
  const old = isRecord(base) ? base : {};
  const before = Object.keys(old).length;
  const after = Object.keys(next).length;
  if (after > before) {
    out.push(`${path} has ${after} entries, ${before} on the base branch; ${NO_RAISE}.`);
  }
  const reported = out.length;
  for (const [k, v] of Object.entries(next)) {
    const was = old[k];
    if (typeof was === "number" && v > was) {
      out.push(`${path}["${k}"] is ${v}, above ${was} on the base branch; shrink the file back to ${was} lines instead of raising its cap.`);
    }
  }
  // A re-pathed key (a folder move) has no base value under its own name, so the caps are also
  // compared without their keys: the i-th largest cap may not exceed the i-th largest on the base.
  const wasCaps = Object.values(old).filter((x): x is number => typeof x === "number").sort((a, b) => b - a);
  const nowCaps = Object.values(next).sort((a, b) => b - a);
  const raised = nowCaps.findIndex((v, i) => i < wasCaps.length && v > (wasCaps[i] ?? 0));
  if (raised >= 0 && out.length === reported && after <= before) {
    out.push(`${path}: a cap was raised (largest-first, cap #${raised + 1} is ${nowCaps[raised]}, ${wasCaps[raised]} on the base branch); shrink the file instead of raising its cap.`);
  }
}

function walk(path: string, base: unknown, next: unknown, out: string[]): void {
  if (path === "R7" && isRecord(next)) {
    floors(path, base, next, out);
  } else if (Array.isArray(next)) {
    if (!Array.isArray(base)) {
      if (next.length > 0) out.push(`${path} is new, with ${next.length} entries, and absent on the base branch; ${NO_RAISE}.`);
    } else if (next.length > base.length) {
      out.push(`${path} has ${next.length} entries, ${base.length} on the base branch; ${NO_RAISE}.`);
    }
  } else if (isRecord(next)) {
    if (isNumberMap(next)) {
      caps(path, base, next, out);
      return;
    }
    const old = isRecord(base) ? base : {};
    for (const [k, v] of Object.entries(next)) walk(path === "" ? k : `${path}.${k}`, old[k], v, out);
  }
}

/** Every way `next` grew compared with `base`, one fix line each; empty when it did not grow. */
export function baselineGrowth(base: unknown, next: unknown): string[] {
  const out: string[] = [];
  walk("", base, next, out);
  return out;
}

function main(argv: readonly string[]): number {
  const [ref] = argv;
  if (ref === undefined || ref.startsWith("-")) {
    console.error("usage: baseline-guard.ts <git-ref>");
    return 2;
  }
  let baseText: string | null;
  try {
    baseText = gitShowAt(ref, BASELINE_FILE);
  } catch (e) {
    console.error(`baseline-guard: ${(e as Error).message}`);
    return 2;
  }
  if (baseText === null) {
    console.log(`baseline-guard: ${ref} has no ${BASELINE_FILE}; nothing to compare.`);
    return 0;
  }
  const base = BaseBaselineSchema.safeParse(JSON.parse(baseText));
  if (!base.success) {
    console.error(`baseline-guard: ${BASELINE_FILE} at ${ref} does not parse: ${base.error.message}`);
    return 2;
  }
  const next = BaselineSchema.safeParse(JSON.parse(readRepoText(BASELINE_FILE)));
  if (!next.success) {
    console.log(`baseline-guard: ${BASELINE_FILE} does not parse; fix it: ${next.error.message}`);
    return 1;
  }
  const found = baselineGrowth(base.data, next.data);
  if (found.length > 0) {
    console.log(`baseline-guard: ${BASELINE_FILE} grew compared with ${ref} (${found.length}):`);
    for (const line of found) console.log(`  ${line}`);
    return 1;
  }
  console.log(`baseline-guard: ${BASELINE_FILE} did not grow compared with ${ref}.`);
  return 0;
}

if (import.meta.main) runScript(main);
