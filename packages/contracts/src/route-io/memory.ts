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

const MemoryId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const EpochMs = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** The longest span one day-forget may cover (a local day plus a time-zone change, with room). */
export const FORGET_DAY_MAX_SPAN_MS = 36 * 60 * 60 * 1000;

/**
 * POST /memory/forget: a fact by its uuid, one message, or every message whose created_at is in
 * [from, to) (epoch ms, at most FORGET_DAY_MAX_SPAN_MS long). There is one conversation, so there is
 * no whole-thread target: a `"thread"` target is refused like any other unknown one.
 */
export const ForgetRequest = z.discriminatedUnion("target_type", [
  // `reason` on a fact is optional metadata: a non-string one is dropped, as before this schema.
  z.object({ target_type: z.literal("fact"), fact_id: MemoryId, reason: z.unknown().optional().transform((r) => (typeof r === "string" ? r : undefined)) }),
  z.object({ target_type: z.literal("message"), message_id: MemoryId }),
  z
    .object({ target_type: z.literal("day"), from: EpochMs, to: EpochMs })
    .refine((d) => d.from < d.to && d.to - d.from <= FORGET_DAY_MAX_SPAN_MS, { path: ["to"], message: "bad range" }),
]);
export type ForgetRequest = z.input<typeof ForgetRequest>;
/** The reply to a message or day forget: how many messages this call erased (0 when already gone). */
export const ForgetReply = z.object({ erased: z.number().int().nonnegative() });
export type ForgetReply = z.infer<typeof ForgetReply>;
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

/** The most memory actions one reply carries in the feed (a safety bound). */
export const CONVERSATION_ACTIONS_MAX = 50;

/** The longest `place` and `summary` an action carries (the app writes both; the overlay shows them as text). */
export const ACTION_PLACE_MAX = 40;
export const ACTION_SUMMARY_MAX = 120;

/**
 * One thing Engine did while making a reply, as the app recorded it (never from the model's
 * words): it recalled a fact that shaped the reply, remembered one, forgot one, used a connector
 * (`connector`) or ran one of its own tools (`tool`).
 * `text` is the fact as memory holds it now, only while that fact is live: never on a forget or
 * a failed action, and on a remember only while the fact it made is live. `fact_id` names that
 * live fact (open it, or Undo a remember); a remember gets it only when it is the id that very
 * remember call returned and the fact still holds the text remembered, else it is counted only. `failed`: it was tried, nothing
 * changed (a refused duplicate remember is not listed at all). `waiting`: it waits for the user's approval.
 * `place` (a short service name, e.g. the connector's display name) and `summary` (verb + thing,
 * written by the app) describe a connector or tool action; `link` is an http(s) URL the app had
 * from a trusted field (never from model text or tool results); no link is written for connector
 * actions yet (no such field today). `count` is how many identical actions this one stands for
 * (absent: one). The daemon keeps these records 90 days, applied when it starts.
 */
export const ConversationAction = z.object({
  kind: z.enum(["recalled", "remembered", "forgot", "connector", "tool"]),
  text: z.string().min(1).optional(),
  fact_id: MemoryId.optional(),
  failed: z.literal(true).optional(),
  waiting: z.literal(true).optional(),
  place: z.string().min(1).max(ACTION_PLACE_MAX).optional(),
  summary: z.string().min(1).max(ACTION_SUMMARY_MAX).optional(),
  link: z.url({ protocol: /^https?$/ }).max(2048).optional(),
  count: z.number().int().min(2).max(1000).optional(),
});
export type ConversationAction = z.infer<typeof ConversationAction>;

/** One message of the conversation feed; `content` may be the "[forgotten]" marker. */
export const ConversationMessage = z.object({
  id: z.string().min(1),
  role: z.string(),
  content: z.string(),
  created_at: z.number().int().nonnegative(),
  /** Engine replies only: what Engine did in that turn; left out when nothing. */
  actions: z.array(ConversationAction).min(1).max(CONVERSATION_ACTIONS_MAX).optional(),
  /** User messages only: how the message arrived (spoken or typed); left out when not known. */
  input: z.enum(["voice", "text"]).optional(),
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
