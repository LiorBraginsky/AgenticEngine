/**
 * turn-actions.ts — which tools the agent ran for which reply, so a later turn can be told.
 *
 * The stored thread keeps only the words of each turn. Without a record of its own tool calls,
 * the model later denies having done them ("I did not remember anything"). Two sources:
 *   - ReplyActionLog: every tool of a turn, kept in RAM for the daemon's life (bounded).
 *   - memory_action_events: the durable audit of remember/forget, read back after a restart.
 * Neither stores anything new: the log is RAM only, the audit table already exists.
 *
 * Pure module: no I/O.
 */
import type { SessionMessage, TailMeta, TurnAction } from "./memory-provider.js";
import type { MemoryActionEventRow } from "./store.js";

/** One message of the hydrated tail with where it sits in the store. */
export interface TailEntry extends TailMeta {
  message: SessionMessage;
}

/** Threads kept in the log; the oldest one used goes first. */
const MAX_THREADS = 20;
/** Replies with actions kept per thread (more than the hydrated tail ever shows). */
const MAX_REPLIES_PER_THREAD = 60;

/** RAM record: thread id → assistant message id → the tools that reply ran. */
export class ReplyActionLog {
  private readonly threads = new Map<string, Map<string, readonly TurnAction[]>>();

  record(threadId: string, messageId: string, actions: readonly TurnAction[]): void {
    if (actions.length === 0) return;
    const replies = this.threads.get(threadId) ?? new Map<string, readonly TurnAction[]>();
    this.threads.delete(threadId); // re-insert: most recently used last
    this.threads.set(threadId, replies);
    replies.set(messageId, actions.map((a) => ({ tool: a.tool, outcome: a.outcome })));
    while (replies.size > MAX_REPLIES_PER_THREAD) replies.delete(replies.keys().next().value!);
    while (this.threads.size > MAX_THREADS) this.threads.delete(this.threads.keys().next().value!);
  }

  forThread(threadId: string): ReadonlyMap<string, readonly TurnAction[]> | undefined {
    return this.threads.get(threadId);
  }
}

/** Where a stored message sits in its thread's turns: who said it, in which session, when. */
export interface TurnSlot {
  role: "user" | "assistant";
  sessionId: string;
  createdAt: number;
}

/**
 * The one rule tying a memory-action event to a turn. A turn's messages are stored after its tools
 * ran, so the event belongs to the first stored message at or after it (-1: none).
 */
export function eventSlot(slots: readonly Pick<TurnSlot, "createdAt">[], eventAt: number): number {
  return slots.findIndex((s) => s.createdAt >= eventAt);
}

/** A turn is a user message and the reply right after it in the same session. */
function isTurn(user: TurnSlot | undefined, reply: TurnSlot | undefined): boolean {
  return user?.role === "user" && reply?.role === "assistant" && reply.sessionId === user.sessionId;
}

/**
 * Ties each durable memory-action event to the reply of its turn (eventSlot): the first stored
 * message at or after the event is that turn's user message; the reply right after it (same
 * session) gets the action. An event whose turn stored no reply (a failed turn), or that may
 * belong to a turn cut off before the tail (`tailComplete` false and the event lands on the
 * first entry), is left out rather than given to the wrong reply.
 */
export function auditActionsByReply(
  entries: readonly TailEntry[],
  events: readonly MemoryActionEventRow[],
  tailComplete: boolean,
): Map<string, TurnAction[]> {
  const out = new Map<string, TurnAction[]>();
  const slots = entries.map((e) => ({ role: e.message.role, sessionId: e.sessionId, createdAt: e.createdAt }));
  for (const ev of events) {
    const at = eventSlot(slots, ev.created_at);
    if (at < 0 || (at === 0 && !tailComplete)) continue;
    if (!isTurn(slots[at], slots[at + 1])) continue;
    const reply = entries[at + 1]!;
    const list = out.get(reply.id) ?? [];
    list.push({
      tool: ev.action === "forget" ? "memory_forget" : "memory_remember",
      outcome: ev.outcome === "applied" ? "done" : "failed",
    });
    out.set(reply.id, list);
  }
  return out;
}

/**
 * The events of the turn that `slots[index]` is part of (its user message and that message's
 * reply), by the same rule as auditActionsByReply: an event belongs to the message eventSlot
 * finds for it. Used to scrub a forgotten message's turn from the audit trail.
 */
export function eventsOfTurn<E extends { created_at: number }>(slots: readonly TurnSlot[], index: number, events: readonly E[]): E[] {
  let first = index;
  let last = index;
  if (isTurn(slots[index - 1], slots[index])) first = index - 1;
  else if (isTurn(slots[index], slots[index + 1])) last = index + 1;
  return events.filter((ev) => {
    const at = eventSlot(slots, ev.created_at);
    return at >= first && at <= last;
  });
}

/** The tail's messages, each reply carrying its actions: the RAM log first, else the audit. */
export function withReplyActions(
  entries: readonly TailEntry[],
  logged: ReadonlyMap<string, readonly TurnAction[]> | undefined,
  audited: ReadonlyMap<string, readonly TurnAction[]>,
): SessionMessage[] {
  return entries.map((e) => {
    if (e.message.role !== "assistant") return e.message;
    const actions = logged?.get(e.id) ?? audited.get(e.id);
    return actions && actions.length > 0 ? { ...e.message, actions } : e.message;
  });
}
