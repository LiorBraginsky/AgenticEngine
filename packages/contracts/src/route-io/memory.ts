import { z } from "zod";

export interface ThreadSummary {
  thread_id: string;
  title: string | null;
  last_active_at: number;
  status?: string;
}
export interface ThreadMessage { id: string; role: string; content: string }
export const DistilledFactView = z.object({
  id: z.string().min(1),
  fact: z.string(),
  provenance: z.string(),
  scope: z.string(),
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
export interface MemoryActionEventView {
  action: string;
  outcome: string;
  fact_text: string;
  actor: string;
  created_at: number;
}
export interface ThreadMeta {
  thread_id: string;
  status: string;
  last_active_at: number;
}
export interface HatchView {
  messages: ThreadMessage[];
  distilledFacts: DistilledFactView[];
  distillationEvents: DistillationEventView[];
  memoryActionEvents: MemoryActionEventView[];
  thread?: ThreadMeta | null;
}

export interface ThreadsReply { threads: ThreadSummary[] }

const MemoryId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const ForgetRequest = z.object({
  target_type: z.literal("fact"),
  fact_id: MemoryId,
  reason: z.unknown().optional().transform((r) => (typeof r === "string" ? r : undefined)),
});
export type ForgetRequest = z.input<typeof ForgetRequest>;
export interface EditRequest { target_type: "fact"; fact_id: string; replacement: string; reason: string }

export const CONVERSATION_DEFAULT_LIMIT = 30;
export const CONVERSATION_MAX_LIMIT = 100;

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

export const CONVERSATION_ACTIONS_MAX = 50;

export const ACTION_PLACE_MAX = 40;
export const ACTION_SUMMARY_MAX = 120;

export const ConversationAction = z.object({
  kind: z.enum(["recalled", "remembered", "forgot", "connector", "tool"]),
  text: z.string().min(1).optional(),
  fact_id: MemoryId.optional(),
  changed: z.enum(["here", "later"]).optional(),
  gone: z.literal(true).optional(),
  failed: z.literal(true).optional(),
  waiting: z.literal(true).optional(),
  place: z.string().min(1).max(ACTION_PLACE_MAX).optional(),
  summary: z.string().min(1).max(ACTION_SUMMARY_MAX).optional(),
  link: z.url({ protocol: /^https?$/ }).max(2048).optional(),
  count: z.number().int().min(2).max(1000).optional(),
});
export type ConversationAction = z.infer<typeof ConversationAction>;

export const ConversationMessage = z.object({
  id: z.string().min(1),
  role: z.string(),
  content: z.string(),
  created_at: z.number().int().nonnegative(),
  actions: z.array(ConversationAction).min(1).max(CONVERSATION_ACTIONS_MAX).optional(),
  input: z.enum(["voice", "text"]).optional(),
});
export const ConversationReply = z.object({
  messages: z.array(ConversationMessage).max(CONVERSATION_MAX_LIMIT),
  next_before: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullable(),
});
export type ConversationReply = z.infer<typeof ConversationReply>;

export const MEMORY_FACTS_CAP = 1000;
export const FactsReply = z.object({ facts: z.array(DistilledFactView).max(MEMORY_FACTS_CAP) });
export type FactsReply = z.infer<typeof FactsReply>;

export const PageSection = z.enum(["topic", "decided", "open", "details", "earlier"]);
export type PageSection = z.infer<typeof PageSection>;
export const NowReply = z.object({
  on: z.boolean(),
  lines: z.array(z.object({ id: MemoryId, section: PageSection, text: z.string(), day: z.iso.date() })),
});
export type NowReply = z.infer<typeof NowReply>;
export const NowRemoveRequest = z.object({ line_id: MemoryId, text: z.string().min(1).max(1_000) });
export type NowRemoveRequest = z.input<typeof NowRemoveRequest>;

export const MEMORY_TIMEOUT_MS = 4000;
