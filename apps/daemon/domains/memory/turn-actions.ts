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

/**
 * Ties each durable memory-action event to the reply of its turn. A turn's messages are stored
 * after its tools ran, so the first stored message at or after the event is that turn's user
 * message; the reply right after it (same session) gets the action. An event whose turn stored
 * no reply (a failed turn), or that may belong to a turn cut off before the tail (`tailComplete`
 * false and the event lands on the first entry), is left out rather than given to the wrong reply.
 */
export function auditActionsByReply(
  entries: readonly TailEntry[],
  events: readonly MemoryActionEventRow[],
  tailComplete: boolean,
): Map<string, TurnAction[]> {
  const out = new Map<string, TurnAction[]>();
  for (const ev of events) {
    const at = entries.findIndex((e) => e.createdAt >= ev.created_at);
    if (at < 0 || (at === 0 && !tailComplete)) continue;
    const user = entries[at]!;
    const reply = entries[at + 1];
    if (user.message.role !== "user" || reply?.message.role !== "assistant" || reply.sessionId !== user.sessionId) continue;
    const list = out.get(reply.id) ?? [];
    list.push({
      tool: ev.action === "forget" ? "memory_forget" : "memory_remember",
      outcome: ev.outcome === "applied" ? "done" : "failed",
    });
    out.set(reply.id, list);
  }
  return out;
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
