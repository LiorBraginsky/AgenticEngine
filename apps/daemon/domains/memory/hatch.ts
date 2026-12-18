/**
 * Hatch — transport-agnostic daemon-internal view/edit/forget façade (MF-05 T1).
 *
 * Spec §3.5: "the foundation freezes the transport-agnostic daemon-internal
 * read/edit/forget API". This module is the daemon-internal seam; transport
 * (HTTP routes, WS) is Tranche 2.
 *
 * Constructed over a real MemoryStore + WriteGate — no mocks, no DI bypass.
 *
 * USER FORGET OPERATION (v2-04 / D-V6a-bis — one user path):
 *   forgetFact(factText, provenance, ctx, reason?) → WriteGate.forgetFact
 *     Durable delete of the stable-id row. NO scrub of messages. The source
 *     conversation stays in the lossless archive (provenance is a READ affordance).
 *
 * WriteGate.forget (the hard-scrub PRIMITIVE) is RETAINED for the future THREAD-forget
 * and currently has no caller on the user-facing HTTP path.
 */

import { MEMORY_FACTS_CAP, type FactsReply } from "@agentic/contracts";

/**
 * Cap for the number of distilled facts returned by `view()`.
 *
 * `view` intentionally returns the FULL live projection slice (memory-management
 * semantics) — this cap is a safety bound, not a UI pagination decision.
 * Thread-scoping and pagination are Tranche-2 surface decisions; do NOT add
 * per-thread filtering here without a Tranche-2 scope agreement.
 */
export const HATCH_VIEW_FACT_CAP = MEMORY_FACTS_CAP;
import type { MemoryStore, DistilledFactRow, DistillationEventRow, MemoryActionEventRow } from "./store.js";
import type { WriteGate, WriteContext, ForgetMessagesResult, ForgetThreadResult } from "./write-gate.js";

export interface HatchViewResult {
  /** Full archive for the thread — tombstoned rows surface as REDACTION_MARKER. */
  messages: { id: string; role: string; content: string }[];
  /** All distilled facts currently in the store (the live projection). */
  distilledFacts: DistilledFactRow[];
  /** Distillation events for this thread — verbatim including zero-count rows (5b). */
  distillationEvents: DistillationEventRow[];
  /** 2c chunk-01 (spec §3.9 D9b): durable audit trail of agent memory actions for this thread. */
  memoryActionEvents: MemoryActionEventRow[];
  /** thread-forget 2e §3.3: additive thread meta — `status` drives the erased-husk banner render.
   *  null iff the id resolves to no thread. Optional-tolerant: history.html/overlay ignore it if
   *  absent (runtime-coupling §4 item 4). */
  thread: { thread_id: string; status: string; last_active_at: number } | null;
}

export class Hatch {
  constructor(
    private readonly store: MemoryStore,
    private readonly gate: WriteGate,
  ) {}

  /**
   * Return the full archive view for a thread:
   *   - All messages in turn order (tombstoned → REDACTION_MARKER)
   *   - All distilled facts from the store (live projection)
   *   - All distillation events for this thread (verbatim, incl. zero-count rows)
   *
   * Additive SELECTs only — no write-path change.
   */
  async view(threadId: string): Promise<HatchViewResult> {
    const messages = this.store.readThreadArchive(threadId);
    // All distilled facts (not scoped to a single thread — the hatch shows the full slice).
    // HATCH_VIEW_FACT_CAP is a safety bound; thread-scoping/pagination is Tranche 2.
    const distilledFacts = this.facts().facts;
    // T1.3 (5b): distillation_events returned VERBATIM — zero-count rows are NOT filtered.
    // A row with facts_produced===0 is the observable proof of "deliberately retained nothing"
    // vs "silently lost the thread" (spec §3.4, ADR-0012 5b).
    const distillationEvents = this.store.readDistillationEvents(threadId);
    // 2c chunk-01 (spec §3.9 D9b): additive read of the memory-action audit trail.
    const memoryActionEvents = this.store.readMemoryActionEvents(threadId);
    // thread-forget 2e §3.3: additive thread meta (status drives the erased-husk banner render).
    const thread = this.store.readThreadMeta(threadId);
    return { messages, distilledFacts, distillationEvents, memoryActionEvents, thread };
  }

  /** Every fact the thread view shows, the same cap and order (GET /memory/facts). */
  facts(): FactsReply {
    return { facts: this.store.readDistilledFacts(HATCH_VIEW_FACT_CAP) };
  }

  /**
   * Edit a FACT's text (chunk-05 FACT-EDIT; ADR-0012 5a "edit what the agent remembers").
   * Delegates to WriteGate.editFact — updates the text + stamps authored_by='human' (5e-protected),
   * never scrubs messages (B1). Returns true iff applied (false → 404 at the route).
   *
   * hybrid-retrieval chunk-01 (spec §3.7 R1): the MESSAGE-correction facade `edit(messageId, ...)`
   * (a thin passthrough to `WriteGate.edit`) is RETIRED — dead-code check confirmed http-routes.ts
   * was its sole production caller, and that HTTP branch is removed. `WriteGate.edit` itself,
   * the `mutations` kind `'correction'`, and the `readThreadArchive` COALESCE are UNCHANGED
   * (ADR-0015 B1) — only this now-unreachable façade wrapper is gone.
   */
  editFact(factId: string, newText: string, ctx: WriteContext, reason?: string): boolean {
    return this.gate.editFact(factId, newText, ctx, reason);
  }

  /**
   * Forget a FACT — durable delete of the stable-id row, NO scrub.
   * Delegates to WriteGate.forgetFact. Never touches messages or mutations (B1 invariant).
   * This is the ONE user forget operation as of v2-04 (D-V6a-bis).
   */
  forgetFact(factText: string, provenance: string, ctx: WriteContext, reason?: string): void {
    this.gate.forgetFact(factText, provenance, ctx, reason);
  }

  /**
   * Forget a FACT by its stable id (v2-06 C-fix — forgetFactById intent path).
   * Delegates to WriteGate.forgetFactById. Deletes exactly one row; never scrubs messages (B1).
   * The Hatch.forgetFact passthrough survives as a primitive (test-only) but is no longer
   * HTTP-reachable post-v2-07 (the over-deleting HTTP fallback was removed).
   */
  forgetFactById(factId: string, ctx: WriteContext, reason?: string): void {
    this.gate.forgetFactById(factId, ctx, reason);
  }

  /**
   * Forget a whole conversation's CONTENT (thread-forget 2e, spec §3.3). Thin façade over
   * WriteGate.forgetThread — one atomic scrub tx, ZERO fact-table touches (ADR-0012 rider Ruling 2).
   * Returns the typed result the route maps: {ok:true}→204, not_found→404, refused_machine→
   * (unreachable on the human-only HTTP path). The free-text `reason` is accepted for API symmetry
   * but not persisted as content (WriteGate uses a fixed tombstone reason — NIT-5).
   */
  forgetThread(threadId: string, ctx: WriteContext, reason?: string): ForgetThreadResult {
    return this.gate.forgetThread(threadId, ctx, reason);
  }

  /** Erase one message's content and derived traces (WriteGate.forgetMessage); facts stay. */
  forgetMessage(messageId: string, ctx: WriteContext): ForgetMessagesResult {
    return this.gate.forgetMessage(messageId, ctx);
  }

  /** Erase every message created in [from, to), in any thread (WriteGate.forgetRange); facts stay. */
  forgetDay(from: number, to: number, ctx: WriteContext): ForgetMessagesResult {
    return this.gate.forgetRange(from, to, ctx);
  }
}

