import type { ConsolidationHook } from "./consolidation-hook.js";
import type { MemoryStore } from "./store.js";
import type { MemoryProvider, DistillDelta, FactOp } from "./memory-provider.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";
import { DistillSkippedError, SmartDistillError } from "./providers/smart-distiller-provider.js";
import { normalizeFactText } from "./normalize-fact-text.js";
import { memDebug, previewStr } from "./debug-log.js";
import { applyFactOp } from "./apply-fact-op.js";

async function distillOneThread(
  store: MemoryStore,
  provider: MemoryProvider,
  scanner: MemoryScanner,
  threadId: string,
): Promise<void> {
  const providerId = provider.id;
  const state = store.readThreadDistillState(threadId);
  const currentMarker = store.readThreadMarker(threadId);
  if (state.distilled_through >= currentMarker) {
    store.insertDistillationEvent(threadId, "distill-skipped", 0, providerId);
    return;
  }

  const recordDistillFailure = (
    err: unknown,
    phase: string,
    trigger: string = "distill-failed",
  ): void => {
    store.insertDistillationEvent(threadId, trigger, 0, providerId);
    console.error(`[distiller] ${phase} failed for thread ${threadId}:`, err);
  };

  let delta: DistillDelta;
  try {
    delta = await provider.distill(store, threadId);
  } catch (err) {
    if (err instanceof DistillSkippedError) {
      store.insertDistillationEvent(threadId, "distill-failed", 0, providerId);
      console.error(`[distiller] distillation skipped for thread ${threadId}: ${err.message}; its messages stay for the next run`);
      return;
    }
    const trigger =
      err instanceof SmartDistillError && err.truncated
        ? "distill-truncated"
        : "distill-failed";
    recordDistillFailure(err, "provider.distill", trigger);
    throw err;
  }

  memDebug("distill", {
    threadId,
    ops: delta.ops.map((op) => ({
      op: op.op,
      ...(op.targetOrdinal !== undefined ? { targetOrdinal: op.targetOrdinal } : {}),
      ...(op.expectedTargetText !== undefined ? { why: previewStr(op.expectedTargetText) } : {}),
      factPreview: previewStr(op.fact),
      canonicalPreview: previewStr(op.canonical ?? ""),
    })),
    candidateIds: delta.candidateIds,
  });

  let cleanOps: FactOp[];
  try {
    cleanOps = delta.ops.filter((op) => {
      const v = scanner.scan({ content: op.fact ?? "", scope: "cross-thread", authored_by: "machine" });
      return v.ok;
    });
  } catch (err) {
    recordDistillFailure(err, "scan phase");
    throw err;
  }

  const markerBumpedButNoTail =
    delta.ops.length === 0 &&
    state.distilled_through < delta.distilledThroughMarker &&
    delta.distilledThroughTurn <= state.distilled_through_turn;

  if (markerBumpedButNoTail) {
    try {
      store.rawDb().transaction((): void => {
        store.advanceDistilledThrough(threadId, delta.distilledThroughMarker);
        store.advanceDistilledThroughTurn(threadId, delta.distilledThroughTurn);
      })();
    } catch (err) {
      recordDistillFailure(err, "noop-edit watermark advance");
      throw err;
    }
    store.insertDistillationEvent(threadId, "distill-noop-edit", 0, providerId);
    return;
  }

  try {
    store.rawDb().transaction((): void => {
      const provenance = `thread:${threadId}`;

      for (const op of cleanOps) {
        let targetId: string | undefined;
        if (op.op !== "new" && op.targetOrdinal !== undefined) {
          targetId = delta.candidateIds[op.targetOrdinal - 1];
        }

        const norm = normalizeFactText(op.fact);
        const canonical = op.canonical || normalizeFactText(op.fact);
        if (store.isForgottenNormalizedText(norm, canonical) && !store.hasHumanFactWithNormalizedText(norm, canonical)) {
          memDebug("distill", { threadId, forgottenSuppressed: previewStr(op.fact), canonical: previewStr(canonical) });
          continue;
        }

        const result = applyFactOp(store, {
          op: op.op,
          fact: op.fact,
          canonical: op.canonical || normalizeFactText(op.fact),
          topics: op.topics,
          provenance,
          targetId,
          expectedTargetText: op.expectedTargetText,
          reason: "distill-replace",
        }, providerId);

        if (result.outcome === "deduped" || result.outcome === "demoted-deduped") {
          memDebug("distill", { threadId, dedupSkipped: previewStr(op.fact) });
        }
      }

      store.advanceDistilledThrough(threadId, delta.distilledThroughMarker);
      store.advanceDistilledThroughTurn(threadId, delta.distilledThroughTurn);
    })();
  } catch (err) {
    recordDistillFailure(err, "apply phase (Phase 3)");
    throw err;
  }

  store.insertDistillationEvent(threadId, "distill", cleanOps.length, providerId);
}

/**
 * doOneRun — loop over all dismissedThreadIds, calling distillOneThread per thread.
 *
 * FIX-1 (BLOCKER-1 relay-006): v2-03 incremental: handler fires once with the batch;
 * the distiller runs N independent per-thread incremental distills (§3.3 D-V3e).
 * continue-on-error + rethrow-first: one thread's failure must not starve the others.
 * Each thread already records its own failure event + console.error before rethrow.
 *
 * MAJOR-3 promise-queue: KEEP verbatim — the loop runs serialized inside one queued run.
 */
async function doOneRun(
  store: MemoryStore,
  provider: MemoryProvider,
  scanner: MemoryScanner,
  dismissedThreadIds: string[],
): Promise<void> {
  let firstErr: unknown;
  for (const id of dismissedThreadIds) {
    try {
      await distillOneThread(store, provider, scanner, id);
    } catch (e) {
      if (!firstErr) firstErr = e;
      // continue-on-error: other threads still get their distill run
    }
  }
  if (firstErr) throw firstErr;
}

export type DistillerHook = {
  whenIdle: () => Promise<void>;
};

export function registerDistiller(
  hook: ConsolidationHook,
  store: MemoryStore,
  provider: MemoryProvider,
  scanner: MemoryScanner,
): DistillerHook {
  let lastRun: Promise<void> = Promise.resolve();

  hook.register((dismissedThreadIds: string[]) => {
    const thisRun = lastRun
      .catch(() => {
      })
      .then(() => doOneRun(store, provider, scanner, dismissedThreadIds));
    lastRun = thisRun;
    return thisRun;
  });

  const whenIdle = (): Promise<void> => lastRun.catch(() => {});

  return { whenIdle };
}
