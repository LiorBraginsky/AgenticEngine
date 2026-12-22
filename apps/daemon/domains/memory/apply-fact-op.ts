import type { MemoryStore } from "./store.js";
import { normalizeFactText } from "./normalize-fact-text.js";

export interface ApplyFactOpInput {
  op: "new" | "append" | "replace";
  fact: string;
  canonical: string;
  topics: string[];
  provenance: string;
  targetId?: string;
  expectedTargetText?: string;
  reason?: string;
}

export type ApplyFactOutcome =
  | "inserted" | "replaced" | "appended" | "deduped"
  | "demoted-inserted" | "demoted-deduped";

export interface ApplyFactOpResult { outcome: ApplyFactOutcome; factId?: string; }

export function applyFactOp(store: MemoryStore, input: ApplyFactOpInput, actor: string): ApplyFactOpResult {
  const canonical = input.canonical || normalizeFactText(input.fact);

  let effectiveOp: "new" | "append" | "replace" = input.op;
  let targetId = input.targetId;
  let demoted = false;

  if (effectiveOp !== "new" && targetId !== undefined) {
    const currentRow = store.rawDb()
      .query("SELECT fact, authored_by FROM distilled_facts WHERE id = ?")
      .get(targetId) as { fact: string; authored_by: string } | null;

    if (currentRow === null) {
      effectiveOp = "new";
      targetId = undefined;
      demoted = true;
    } else if (currentRow.fact !== input.expectedTargetText) {
      effectiveOp = "new";
      targetId = undefined;
      demoted = true;
    } else if (currentRow.authored_by === "human") {
      effectiveOp = "new";
      targetId = undefined;
      demoted = true;
    }
  } else if (effectiveOp !== "new") {
    effectiveOp = "new";
    targetId = undefined;
    demoted = true;
  }

  const base = {
    fact: input.fact,
    canonical,
    topics: input.topics,
    confidence: 1 as number,
  };

  if (effectiveOp === "replace" && targetId !== undefined) {
    store.updateFactById(
      targetId,
      { ...base, provenance: input.provenance },
      { actor, reason: input.reason ?? "apply-replace" },
      actor,
    );
    return { outcome: "replaced", factId: targetId };
  }

  if (effectiveOp === "append" && targetId !== undefined) {
    const currentCanonicalRow = store.rawDb()
      .query("SELECT canonical FROM fact_fts WHERE fact_id = ?")
      .get(targetId) as { canonical: string } | null;
    const currentCanonical = currentCanonicalRow?.canonical ?? "";
    const mergedCanonical = currentCanonical ? `${currentCanonical} ${canonical}` : canonical;

    const appended = store.appendToFactById(targetId, input.fact, mergedCanonical);
    if (appended) {
      return { outcome: "appended", factId: targetId };
    }
    demoted = true;
  }

  const displayNorm = normalizeFactText(input.fact);
  if (store.factExistsByDedupKey(canonical) || store.factExistsByDedupKey(displayNorm)) {
    return { outcome: demoted ? "demoted-deduped" : "deduped" };
  }

  const id = store.insertFact(
    { ...base, provenance: input.provenance, scope: "cross-thread", expiry: null, authored_by: "machine" },
    actor,
  );
  return { outcome: demoted ? "demoted-inserted" : "inserted", factId: id };
}
