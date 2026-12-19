import type { MemoryStore } from "./store.js";

/**
 * Memory-ready conversation turn. Single-turn puts exactly one in messages[].
 * Multi-turn later = append more; NOT a rewrite. No tool/role taxonomy beyond
 * user|assistant yet (kept minimal per gotchas #29/#30 — deferred).
 */
export interface SessionMessage {
  role: "user" | "assistant";
  content: string;
  /**
   * Assistant messages only: the tools the agent ran while making this reply. Kept in RAM and
   * shown to the model on later turns (never stored with the message, never shown to the user),
   * so the model does not deny what it did.
   */
  actions?: readonly TurnAction[];
  /**
   * Assistant messages only: the ids of the remembered facts shown this turn that the model
   * marked as used for this reply (memory-block.ts). Kept in RAM for the feed, never stored.
   */
  recalled?: readonly string[];
  /**
   * Assistant messages only: the facts this reply's own remember calls created (never one they
   * replaced), as the memory action port returned them (id) with the text the call asked for.
   * Kept in RAM for the feed (Undo), never stored, mirrored or logged.
   */
  remembered?: readonly RememberedFact[];
  /**
   * Assistant messages only: the ids of facts this reply's remember calls replaced. No earlier
   * reply may keep them for Undo (RAM only, like `remembered`).
   */
  replaced?: readonly string[];
}

/** A fact one remember call really created: the port's fact id and the text asked for. */
export interface RememberedFact {
  factId: string;
  text: string;
}

/** One tool the agent ran in a turn: its name and how it ended. No arguments, no results. */
export interface TurnAction {
  tool: string;
  outcome: TurnActionOutcome;
  /** How the app shows it under the reply (action-records.ts); absent: not shown. Never args or results. */
  label?: TurnActionLabel;
}

/**
 * The app's own words for one tool call: a kind, a short place ("Memory", a connector's display
 * name), a generic verb summary, and for a remember that CREATED a fact, that fact's id.
 */
export interface TurnActionLabel {
  kind: "remembered" | "forgot" | "connector" | "tool";
  place: string;
  summary: string;
  factId?: string;
}

/** Where a stored message sits: its id, the session that wrote it, when (store.readThreadTailMeta). */
export interface TailMeta {
  id: string;
  sessionId: string;
  createdAt: number;
}

/** done: it ran. failed: refused or failed, nothing changed. needs_approval: waits for the user. */
export type TurnActionOutcome = "done" | "failed" | "needs_approval";

// ── Remembered label — the [remembered] prefix (with trailing space) ───────
// `as const` pins the literal type so a drift (e.g. dropping the space)
// is a compile-time signal.

export const REMEMBERED_LABEL = "[remembered] " as const;

/**
 * A row in the STATEFUL, incrementally-accumulated derived fact store
 * (ADR-0012 Amendment 2026-06-13); stable id; auditable + forgettable,
 * NOT pure f(archive). Persists unchanged until (a) a genuinely-contradicting
 * new fact replaces it, (b) the user edits it, or (c) the user/forget removes it.
 */
export interface DistilledFact {
  fact: string;
  provenance: string; // a messages.id (or a JSON ref) the fact was derived FROM
  scope: "cross-thread" | "global"; // the distiller always stamps "cross-thread"
  expiry: number | null; // epoch ms or null
  confidence: number; // 0..1
  authored_by: "machine"; // v0 distiller is always machine-authored
}

/** @deprecated Use DistillDelta instead. Left for reference by old providers during migration. */
export interface DistillResult {
  threadId: string;
  facts: DistilledFact[]; // may be [] — "deliberately retained nothing"
}

/**
 * The `retrieve` return shape (chunk 2c-02, spec §4 item 1; architect option A1).
 * `injectedFactIds[i]` is the `distilled_facts.id` rendered at `messages[i]` —
 * BOTH come from ONE read of the exact post-filter `live` list, so the "exact
 * injected slice" invariant (spec §3.3 D3b) is structurally guaranteed, never a
 * second read that could diverge (e.g. a fact tombstoned between two reads).
 */
export interface RetrievedSlice {
  messages: SessionMessage[]; // the [remembered] <fact> messages (UNINDEXED here)
  injectedFactIds: string[];  // parallel: injectedFactIds[i] is the id rendered at messages[i]
}

/** ONE targeted change to the stable-id fact store, proposed by the distiller (spec §3.1). */
export interface FactOp {
  op: "new" | "append" | "replace";
  fact: string;            // user-language DISPLAY text (D-V6e language preserved)
  canonical: string;       // LLM-normalized match key → fact_fts (D-V4c). Empty ⇒ caller falls back to normalizeFactText(fact).
  topics: string[];        // coarse LLM tags (§3.5); WIDEN recall only (B1)
  targetOrdinal?: number;  // 1..K index into the candidate list shown to the LLM (NOT a uuid — [grill B2])
  expectedTargetText?: string; // candidate text the LLM reasoned about (optimistic-concurrency — [grill M5])
  // NOTE: no scope field — machine facts are ALWAYS cross-thread (relay-006 MINOR-4).
}

/** The incremental delta a dismiss produces (spec §3.1). NOT a full projection. */
export interface DistillDelta {
  threadId: string;
  ops: FactOp[];
  candidateIds: string[];           // the candidate ids in ordinal order; candidateIds[targetOrdinal-1] resolves the target (orchestrator-blessed port extension)
  distilledThroughMarker: number;   // the mutation marker this delta covers ([grill M4])
  distilledThroughTurn: number;     // the max turn_index this delta covered (new-tail watermark, R2)
}

/**
 * The swappable distillation/retrieval seam.
 *
 * STATEFUL: the fact store is a STATEFUL, incrementally-accumulated derived store
 * (ADR-0012 Amendment 2026-06-13). NOT pure f(archive) — path-dependent.
 *
 * `distill` reads ONLY the just-ended thread's NEW TAIL (since its last distill
 * watermark — §3.1 [grill M4]) and proposes a DELTA of targeted FactOps over the
 * STABLE-id fact store. FTS5 + any LLM call run OUTSIDE any tx. NOT a re-derivable
 * projection — the fact store is STATEFUL (ADR-0012 Amendment 2026-06-13). A failure
 * rejects to registration's never-drop failure path.
 */
export interface MemoryProvider {
  readonly id: string;

  /**
   * Reads ONLY the just-ended thread's NEW TAIL (since its last distill watermark — §3.1 [grill M4])
   * and proposes a DELTA of targeted FactOps over the STABLE-id fact store. FTS5 + any LLM call run
   * OUTSIDE any tx. NOT a re-derivable projection — the fact store is STATEFUL (ADR-0012 Amendment
   * 2026-06-13). A failure rejects to registration's never-drop failure path.
   */
  distill(store: MemoryStore, threadId: string): Promise<DistillDelta>;

  /**
   * Compose the bounded distilled slice to inject at the start of a turn.
   * Called on the new-thread first turn AND on every known-thread turn (v2-08).
   * Reads distilled_facts (the projection). MUST honor tombstones (F1).
   * Returns `{messages, injectedFactIds}` (chunk 2c-02, spec §4 item 1) ready to
   * prepend `messages` to messages[]; `injectedFactIds` rides the ordinal slice.
   * One conversation: every live fact is eligible whatever its stored scope. Uses readInjectableFacts.
   */
  retrieve(store: MemoryStore, forThreadId: string): Promise<RetrievedSlice>;
}
