import { z } from "zod";
import type { LimitKey } from "../limits.js";

const Usd = z.number().positive().optional();
const OverLimits = z.object({
  month: z.string().max(7),
  usd: z.object({ total: Usd, task: Usd, conversation: Usd, memory: Usd } satisfies Record<LimitKey, typeof Usd>),
});

export const ProactiveAction = z.union([
  z.object({ kind: z.literal("start_ritual"), runId: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("open_commitments") }),
  z.object({ kind: z.literal("open_limits"), ask: OverLimits.optional() }),
  z.object({ kind: z.literal("go_on_this_month"), ...OverLimits.shape }),
  z.object({ kind: z.literal("open_task"), taskId: z.uuid(), asks: z.literal(true).optional() }),
]);
export type ProactiveAction = z.infer<typeof ProactiveAction>;

export const OutboxItem = z.object({
  id: z.string().uuid(),
  seq: z.number().int().nonnegative(),
  createdAt: z.string(),
  text: z.string().max(400),
  trigger: z.object({ kind: z.enum(["ritual", "reminder", "handoff", "task", "limit"]), label: z.string().max(200) }),
  action: ProactiveAction.optional(),
  state: z.enum(["card", "waiting_cue", "speaking_soon", "spoken"]),
  canSay: z.boolean(),
  why: z.string().max(600),
});
export type OutboxItem = z.infer<typeof OutboxItem>;
export const Outbox = z.object({ epoch: z.string().max(100), items: z.array(OutboxItem).max(50) });
export type Outbox = z.infer<typeof Outbox>;

export const CHECK_STATES = ["clear", "blocked", "unknown"] as const;
export const ProactiveStatus = z.object({
  level: z.enum(["never", "once", "armed"]),
  mutedUntil: z.string().nullable(),
  silenced: z.array(z.object({ key: z.string(), label: z.string(), why: z.enum(["never", "ignored"]) })).max(100),
  checks: z.array(z.object({ id: z.string(), state: z.enum(CHECK_STATES), label: z.string() })).max(40),
});
export type ProactiveStatus = z.infer<typeof ProactiveStatus>;

export type CardEvent = "shown" | "withdrawn" | "opened" | "dismissed" | "why" | "mute_today" | "never" | "say";

export interface OutboxQuery { after: string; epoch?: string }
export interface CardEventRequest { event: CardEvent }
export interface RestoreRequest { key: string }
export const PROACTIVE_TIMEOUT_MS = 5000;
