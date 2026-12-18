/**
 * What the memory routes take and answer (client side): the wire shapes the memory window
 * fetches (daemon hatch.ts / store.ts keep their own declarations). The overlay casts these
 * replies without a check today, so ROUTE_IO gives them `z.unknown()` and the types carry the
 * shape.
 */

export interface ThreadSummary {
  thread_id: string;
  title: string | null;
  last_active_at: number;
  status?: string; // "active" | "dismissed" — present iff Step 1 landed; optional by design
}
export interface ThreadMessage { id: string; role: string; content: string } // content may be "[forgotten]"
export interface DistilledFactView {
  id: string;
  fact: string;
  provenance: string; // "thread:<uuid>" | "<msgId>,<msgId>" | legacy
  scope: string;      // "thread-local" | "cross-thread" | "global"
  expiry: number | null;
  confidence: number;
  authored_by: string;
}
export interface DistillationEventView {
  facts_produced: number;
  trigger: string;
  distiller_version: string;
  created_at: number;
}
// 2c chunk-04 (D9b): mirror of daemon store.ts MemoryActionEventRow.
// Render-only audit trail — additive-on-type is what makes the wire field type-checked.
export interface MemoryActionEventView {
  action: string;   // "forget" | "remember" | "reassert"
  outcome: string;  // "applied" | "refused-<code>"
  fact_text: string;
  actor: string;    // "agent"
  created_at: number;
}
// thread-forget 2e §3.3: additive thread meta on the hatch.view payload. `status === "forgotten"`
// drives the erased-husk banner render (§3.5). Optional-tolerant (runtime-coupling §4 item 4):
// the daemon always sends it (possibly null for an unknown id), but older payloads / history.html
// simply omit it — the render must not choke on its absence.
export interface ThreadMeta {
  thread_id: string;
  status: string; // "active" | "dismissed" | "forgotten"
  last_active_at: number;
}
export interface HatchView {
  messages: ThreadMessage[];
  distilledFacts: DistilledFactView[];
  distillationEvents: DistillationEventView[];
  memoryActionEvents: MemoryActionEventView[]; // 2c D9b — render-only audit trail
  thread?: ThreadMeta | null;                  // thread-forget 2e §3.3 — husk-status meta
}

/** GET /memory/threads. */
export interface ThreadsReply { threads: ThreadSummary[] }

/** POST /memory/forget: a fact by its uuid, or a whole conversation's content. */
export type ForgetRequest =
  | { target_type: "fact"; fact_id: string; reason: string }
  | { target_type: "thread"; thread_id: string };
/** POST /memory/edit: a fact's new text. */
export interface EditRequest { target_type: "fact"; fact_id: string; replacement: string; reason: string }

/** The memory window's client timeout. */
export const MEMORY_TIMEOUT_MS = 4000;
