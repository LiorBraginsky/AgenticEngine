import { gitShowAt, readRepoText, runScript } from "../harness.js";
import { CommentPolicySchema, type CommentPolicy } from "./comment-rules.js";
import { PLATFORM_KINDS } from "./graph.js";
import { BaselineSchema, RULE_NAMES } from "./rules.js";

export const BASELINE_FILE = "packages/e2e/src/arch/baseline.json";
export const COMMENT_POLICY_FILE = "packages/e2e/src/arch/comment-policy.json";
export const RULES_FILE = "packages/e2e/src/arch/rules.ts";
export const GRAPH_FILE = "packages/e2e/src/arch/graph.ts";

export function ruleIdsIn(rulesText: string): Set<string> {
  const block = /export const RULE_NAMES[^{]*\{([^}]*)\}/.exec(rulesText)?.[1] ?? "";
  return new Set([...block.matchAll(/\b(R\d+):/g)].map((m) => m[1] ?? ""));
}

export function platformKindsIn(graphText: string): Set<string> {
  const list = /export const PLATFORM_KINDS\s*=\s*\[([^\]]*)\]/.exec(graphText)?.[1] ?? "";
  return new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ""));
}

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
  const wasCaps = Object.values(old).filter((x): x is number => typeof x === "number").sort((a, b) => b - a);
  const nowCaps = Object.values(next).sort((a, b) => b - a);
  const raised = nowCaps.findIndex((v, i) => i < wasCaps.length && v > (wasCaps[i] ?? 0));
  if (raised >= 0 && out.length === reported && after <= before) {
    out.push(`${path}: a cap was raised (largest-first, cap #${raised + 1} is ${nowCaps[raised]}, ${wasCaps[raised]} on the base branch); shrink the file instead of raising its cap.`);
  }
}

function kindTotals(entries: unknown): Map<string, number> {
  const totals = new Map<string, number>();
  for (const [key, count] of Object.entries(isRecord(entries) ? entries : {})) {
    const kind = key.slice(key.indexOf(" ") + 1);
    if (typeof count === "number") totals.set(kind, (totals.get(kind) ?? 0) + count);
  }
  return totals;
}

function designTotals(base: unknown, next: unknown, out: string[]): void {
  const before = kindTotals(base);
  for (const [kind, now] of kindTotals(next)) {
    const was = before.get(kind) ?? 0;
    if (now > was) out.push(`R18 has ${now} "${kind}" finding(s) in all files, ${was} on the base branch; take the look from the design system instead of raising the baseline.`);
  }
}

function walk(path: string, base: unknown, next: unknown, out: string[], newRules: ReadonlySet<string> = new Set(), newKeys: ReadonlySet<string> = new Set()): void {
  if (path === "R7" && isRecord(next)) {
    floors(path, base, next, out);
  } else if (path === "R18") {
    designTotals(base, next, out);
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
      if (path === "" && old[k] === undefined && newRules.has(k)) continue;
      const child = path === "" ? k : `${path}.${k}`;
      if (path !== "" && old[k] === undefined && newKeys.has(child)) continue;
      walk(child, old[k], v, out, new Set(), newKeys);
    }
  }
}

function entryCount(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  if (!isRecord(v)) return 0;
  if (isNumberMap(v) && Object.keys(v).length > 0) return Object.keys(v).length;
  return Object.values(v).reduce<number>((sum, x) => sum + entryCount(x), 0);
}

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

function leaves(path: string, v: unknown, out: Map<string, number>): Map<string, number> {
  if (Array.isArray(v)) out.set(path, v.length);
  else if (isRecord(v) && isNumberMap(v) && Object.keys(v).length > 0) out.set(path, Object.keys(v).length);
  else if (isRecord(v)) for (const [k, x] of Object.entries(v)) leaves(path === "" ? k : `${path}.${k}`, x, out);
  return out;
}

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

export function baselineGrowth(base: unknown, next: unknown, newRules: ReadonlySet<string> = new Set(), newKeys: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  walk("", base, next, out, newRules, newKeys);
  movedUnderNewRule(base, next, newRules, out);
  movedUnderNewKey(base, next, newRules, newKeys, out);
  return out;
}

type PolicyEntries = Pick<CommentPolicy, "allowed" | "programText">;

function added<T>(base: readonly T[], next: readonly T[], same: (a: T, b: T) => boolean): T[] {
  const left = [...base];
  return next.filter((entry) => {
    const i = left.findIndex((was) => same(was, entry));
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
}

export function commentPolicyGrowth(base: PolicyEntries, next: PolicyEntries): string[] {
  const comments = added(base.allowed, next.allowed, (a, b) => a.text === b.text).map(
    (a) => `allowed has a new comment for ${a.file}: ${JSON.stringify(a.text.slice(0, 80))}; delete the comment instead (allowing it is the owner's decision).`,
  );
  const extra = next.programText.length - base.programText.length;
  const files = added(base.programText, next.programText, (a, b) => a === b);
  if (extra > 0) comments.push(`programText has ${extra} more file(s) than the base branch (new: ${files.join(", ")}); delete the comments there instead (exempting a file is the owner's decision).`);
  return comments;
}

export function commentPolicyProblems(base: CommentPolicy, next: CommentPolicy): string[] {
  const patterns = (["directive", "link"] as const)
    .filter((key) => base[key] !== next[key])
    .map((key) => `${key} differs from the base branch; restore it (which comments a pattern lets through is the owner's decision).`);
  return [...patterns, ...commentPolicyGrowth(base, next)];
}

function checkCommentPolicy(ref: string): number {
  const baseText = gitShowAt(ref, COMMENT_POLICY_FILE);
  if (baseText === null) {
    console.log(`baseline-guard: ${ref} has no ${COMMENT_POLICY_FILE}; nothing to compare.`);
    return 0;
  }
  const base = CommentPolicySchema.safeParse(JSON.parse(baseText));
  if (!base.success) {
    console.error(`baseline-guard: ${COMMENT_POLICY_FILE} at ${ref} does not parse: ${base.error.message}`);
    return 2;
  }
  const next = CommentPolicySchema.safeParse(JSON.parse(readRepoText(COMMENT_POLICY_FILE)));
  if (!next.success) {
    console.log(`baseline-guard: ${COMMENT_POLICY_FILE} does not parse; fix it: ${next.error.message}`);
    return 1;
  }
  const found = commentPolicyProblems(base.data, next.data);
  if (found.length === 0) {
    console.log(`baseline-guard: ${COMMENT_POLICY_FILE} did not grow or change a pattern compared with ${ref}.`);
    return 0;
  }
  console.log(`baseline-guard: ${COMMENT_POLICY_FILE} grew or changed a pattern compared with ${ref} (${found.length}):`);
  for (const line of found) console.log(`  ${line}`);
  return 1;
}

function main(argv: readonly string[]): number {
  const [ref] = argv;
  if (ref === undefined || ref.startsWith("-")) {
    console.error("usage: baseline-guard.ts <git-ref>");
    return 2;
  }
  const baseline = checkBaseline(ref);
  return baseline === 2 ? 2 : Math.max(baseline, checkCommentPolicy(ref));
}

function checkBaseline(ref: string): number {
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
  const baseRules = baseRulesText === null ? new Set(Object.keys(RULE_NAMES)) : ruleIdsIn(baseRulesText);
  const newRules = new Set(Object.keys(RULE_NAMES).filter((id) => !baseRules.has(id)));
  for (const id of newRules) console.log(`baseline-guard: rule ${id} is new compared with ${ref}; its first baseline is not growth.`);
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
