/**
 * What the memory routes take and answer (client side): the wire shapes the memory window
 * fetches (daemon hatch.ts / store.ts keep their own declarations). The overlay casts these
 * replies without a check today, so ROUTE_IO gives them `z.unknown()` and the types carry the
 * shape. The conversation feed and the facts read are the exception: real schemas.
 */
import { z } from "zod";

export interface ThreadSummary {
  thread_id: string;
  title: string | null;
  last_active_at: number;
  status?: string; // "active" | "dismissed" — present iff Step 1 landed; optional by design
}
export interface ThreadMessage { id: string; role: string; content: string } // content may be "[forgotten]"
/** One fact as the memory views show it (GET /memory/facts, and `distilledFacts` of a thread view). */
export const DistilledFactView = z.object({
  id: z.string().min(1),
  fact: z.string(),
  provenance: z.string(), // "thread:<uuid>" | "<msgId>,<msgId>" | legacy
  scope: z.string(),      // "thread-local" | "cross-thread" | "global"
  expiry: z.number().nullable(),
  confidence: z.number(),
  authored_by: z.string(),
});
export type DistilledFactView = z.infer<typeof DistilledFactView>;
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

/** GET /memory/conversation: page size bounds. */
export const CONVERSATION_DEFAULT_LIMIT = 30;
export const CONVERSATION_MAX_LIMIT = 100;

/**
 * GET /memory/conversation query, as sent: `limit` (1..100, default 30) and `before`, the opaque
 * cursor a previous page returned. The daemon decodes the cursor; here only its alphabet and length.
 */
export const ConversationQuery = z.object({
  limit: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(CONVERSATION_MAX_LIMIT))
    .optional(),
  before: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
});
export type ConversationQuery = z.input<typeof ConversationQuery>;

/** One message of the conversation feed; `content` may be the "[forgotten]" marker. */
export const ConversationMessage = z.object({
  id: z.string().min(1),
  role: z.string(),
  content: z.string(),
  created_at: z.number().int().nonnegative(),
});
/** GET /memory/conversation reply: newest first; `next_before` is null when nothing is older. */
export const ConversationReply = z.object({
  messages: z.array(ConversationMessage).max(CONVERSATION_MAX_LIMIT),
  next_before: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullable(),
});
export type ConversationReply = z.infer<typeof ConversationReply>;

/** The most facts a memory view returns (a safety bound, not paging). */
export const MEMORY_FACTS_CAP = 1000;
/** GET /memory/facts reply: the same facts, fields and order as `distilledFacts` of a thread view. */
export const FactsReply = z.object({ facts: z.array(DistilledFactView).max(MEMORY_FACTS_CAP) });
export type FactsReply = z.infer<typeof FactsReply>;

/** The memory window's client timeout. */
export const MEMORY_TIMEOUT_MS = 4000;
