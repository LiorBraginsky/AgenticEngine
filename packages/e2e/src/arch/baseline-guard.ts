/**
 * Fails a pull request whose baseline.json grows compared with its base branch:
 *
 *   bun packages/e2e/src/arch/baseline-guard.ts <git-ref>      (e.g. HEAD^1 or origin/main-v2)
 *
 * The architecture test keeps the tree within the baseline; this keeps the baseline itself from
 * being raised. List rules are compared by entry count (a folder move re-paths entries without
 * growing them), the line caps of R5 and R6.lines by key count and per-key value, and the R7
 * coverage floors may not go down. A rule that the base's rules.ts does not name yet may bring its
 * first baseline section, in a change that shrinks no other section (else entries could move under
 * a new id and grow there); once on the base, that section only shrinks like the others. Counts let a
 * fixed entry be swapped for a new one in the same rule; such a swap shows only in the baseline.json
 * diff, so review that diff. An R4 kind that the base's graph.ts does not name yet is treated the same
 * way, one level down: its first entries come in a change that shrinks no other list. Exit 0 when nothing
 * grew, 1 with one line per problem, 2 when git fails. Raising the baseline is the owner's decision; this check is how it stays one.
 */
import { gitShowAt, readRepoText, runScript } from "../harness.js";
import { PLATFORM_KINDS } from "./graph.js";
import { BaselineSchema, RULE_NAMES } from "./rules.js";

export const BASELINE_FILE = "packages/e2e/src/arch/baseline.json";
export const RULES_FILE = "packages/e2e/src/arch/rules.ts";
export const GRAPH_FILE = "packages/e2e/src/arch/graph.ts";

/**
 * The rule ids that rules.ts names in RULE_NAMES, read from its text (the base side is text from
 * git). A rule this PR adds is one RULE_NAMES has now and the base's rules.ts does not.
 */
export function ruleIdsIn(rulesText: string): Set<string> {
  const block = /export const RULE_NAMES[^{]*\{([^}]*)\}/.exec(rulesText)?.[1] ?? "";
  return new Set([...block.matchAll(/\b(R\d+):/g)].map((m) => m[1] ?? ""));
}

/**
 * The R4 kinds that graph.ts names in PLATFORM_KINDS, read from its text (the base side is text
 * from git). A kind this PR adds is one PLATFORM_KINDS has now and the base's graph.ts does not.
 */
export function platformKindsIn(graphText: string): Set<string> {
  const list = /export const PLATFORM_KINDS\s*=\s*\[([^\]]*)\]/.exec(graphText)?.[1] ?? "";
  return new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ""));
}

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

function walk(path: string, base: unknown, next: unknown, out: string[], newRules: ReadonlySet<string> = new Set(), newKeys: ReadonlySet<string> = new Set()): void {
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
    for (const [k, v] of Object.entries(next)) {
      // A rule that did not exist on the base starts with today's violations; from then on it only shrinks.
      if (path === "" && old[k] === undefined && newRules.has(k)) continue;
      const child = path === "" ? k : `${path}.${k}`;
      // A key inside a section (an R4 kind) that the base's code did not name yet: the same, one level down.
      if (path !== "" && old[k] === undefined && newKeys.has(child)) continue;
      walk(child, old[k], v, out, new Set(), newKeys);
    }
  }
}

/** Entries under `v`: list items and cap keys, summed over every nested section. */
function entryCount(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  if (!isRecord(v)) return 0;
  if (isNumberMap(v) && Object.keys(v).length > 0) return Object.keys(v).length;
  return Object.values(v).reduce<number>((sum, x) => sum + entryCount(x), 0);
}

/** A new rule's first section is accepted only beside sections that kept every entry they had. */
function movedUnderNewRule(base: unknown, next: unknown, newRules: ReadonlySet<string>, out: string[]): void {
  if (!isRecord(base) || !isRecord(next)) return;
  const brought = [...newRules].filter((id) => base[id] === undefined && entryCount(next[id]) > 0);
  if (brought.length === 0) return;
  for (const [k, was] of Object.entries(base)) {
    if (k === "R7" || newRules.has(k)) continue;
    const before = entryCount(was);
    const after = entryCount(next[k]);
    if (after < before) {
      out.push(`${k} has ${after} entries, ${before} on the base branch, in a change that also adds ${brought.join(", ")} with a first baseline; shrink ${k} in a change of its own, so entries cannot move under a new rule.`);
    }
  }
}

/** Every list and cap map under `v`, by dotted path, with its entry count. */
function leaves(path: string, v: unknown, out: Map<string, number>): Map<string, number> {
  if (Array.isArray(v)) out.set(path, v.length);
  else if (isRecord(v) && isNumberMap(v) && Object.keys(v).length > 0) out.set(path, Object.keys(v).length);
  else if (isRecord(v)) for (const [k, x] of Object.entries(v)) leaves(path === "" ? k : `${path}.${k}`, x, out);
  return out;
}

/** A new key's first entries are accepted only beside lists and cap maps that each kept every entry they had. */
function movedUnderNewKey(base: unknown, next: unknown, newRules: ReadonlySet<string>, newKeys: ReadonlySet<string>, out: string[]): void {
  const was = leaves("", base, new Map());
  const now = leaves("", next, new Map());
  const brought = [...newKeys].filter((key) => !was.has(key) && (now.get(key) ?? 0) > 0);
  if (brought.length === 0) return;
  for (const [key, before] of was) {
    if (key === "R7" || newRules.has(key.split(".")[0] ?? "")) continue;
    const after = now.get(key) ?? 0;
    if (after < before) {
      out.push(`${key} has ${after} entries, ${before} on the base branch, in a change that also adds ${brought.join(", ")} with a first baseline; shrink ${key} in a change of its own, so entries cannot move under a new key.`);
    }
  }
}

/**
 * Every way `next` grew compared with `base`, one fix line each; empty when it did not grow.
 * `newRules`: rules absent from the base's rules.ts, whose first baseline section is not growth.
 * `newKeys`: dotted keys inside a section (such as "R4.network") that the base's code does not name,
 * whose first entries are not growth either.
 */
export function baselineGrowth(base: unknown, next: unknown, newRules: ReadonlySet<string> = new Set(), newKeys: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  walk("", base, next, out, newRules, newKeys);
  movedUnderNewRule(base, next, newRules, out);
  movedUnderNewKey(base, next, newRules, newKeys, out);
  return out;
}

function main(argv: readonly string[]): number {
  const [ref] = argv;
  if (ref === undefined || ref.startsWith("-")) {
    console.error("usage: baseline-guard.ts <git-ref>");
    return 2;
  }
  let baseText: string | null;
  let baseRulesText: string | null;
  let baseGraphText: string | null;
  try {
    baseText = gitShowAt(ref, BASELINE_FILE);
    baseRulesText = gitShowAt(ref, RULES_FILE);
    baseGraphText = gitShowAt(ref, GRAPH_FILE);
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
  // Without a rules.ts on the base no rule counts as new: every section is compared strictly.
  const baseRules = baseRulesText === null ? new Set(Object.keys(RULE_NAMES)) : ruleIdsIn(baseRulesText);
  const newRules = new Set(Object.keys(RULE_NAMES).filter((id) => !baseRules.has(id)));
  for (const id of newRules) console.log(`baseline-guard: rule ${id} is new compared with ${ref}; its first baseline is not growth.`);
  // Likewise, without a graph.ts on the base no R4 kind counts as new.
  const baseKinds = baseGraphText === null ? new Set<string>(PLATFORM_KINDS) : platformKindsIn(baseGraphText);
  const newKeys = new Set(PLATFORM_KINDS.filter((kind) => !baseKinds.has(kind)).map((kind) => `R4.${kind}`));
  for (const key of newKeys) console.log(`baseline-guard: ${key} is a kind new compared with ${ref}; its first baseline is not growth.`);
  const found = baselineGrowth(base.data, next.data, newRules, newKeys);
  if (found.length > 0) {
    console.log(`baseline-guard: ${BASELINE_FILE} grew compared with ${ref} (${found.length}):`);
    for (const line of found) console.log(`  ${line}`);
    return 1;
  }
  console.log(`baseline-guard: ${BASELINE_FILE} did not grow compared with ${ref}.`);
  return 0;
}

if (import.meta.main) runScript(main);
