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
import type { RememberedFact, SessionMessage, TailMeta, TurnAction } from "./memory-provider.js";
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

/** Replies kept by each per-reply fact log; the oldest recorded goes first. */
const MAX_RECALLED_REPLIES = 500;

/** RAM record: reply message id → a list about that reply. Bounded; gone after a restart. */
class ReplyFactLog<T> {
  private readonly replies = new Map<string, readonly T[]>();

  protected put(messageId: string, items: readonly T[]): void {
    if (items.length === 0) return;
    this.replies.delete(messageId);
    this.replies.set(messageId, items);
    while (this.replies.size > MAX_RECALLED_REPLIES) this.replies.delete(this.replies.keys().next().value!);
  }

  forReply(messageId: string): readonly T[] | undefined {
    return this.replies.get(messageId);
  }

  /** Takes every item `gone` matches out of every reply (order and bound kept). */
  protected dropWhere(gone: (item: T) => boolean): void {
    for (const [id, items] of this.replies) {
      const kept = items.filter((i) => !gone(i));
      if (kept.length === items.length) continue;
      if (kept.length === 0) this.replies.delete(id);
      else this.replies.set(id, kept);
    }
  }
}

/**
 * RAM record: reply message id → the ids of the remembered facts the model marked as used for
 * it. Bounded; gone after a daemon restart (nothing new is stored).
 */
export class RecalledFactLog extends ReplyFactLog<string> {
  record(messageId: string, factIds: readonly string[]): void {
    this.put(messageId, [...new Set(factIds)]);
  }
}

/**
 * RAM record: reply message id → the facts that reply's own remember calls created (the port's
 * fact id and the text asked for), in call order. The only source of a remembered line's fact id
 * (Undo). A fact a later remember replaced is dropped from every reply for good, so a replace
 * back to the old text never gives an earlier line its Undo again. Same bound; gone after a
 * daemon restart (nothing new is stored).
 */
export class RememberedFactLog extends ReplyFactLog<RememberedFact> {
  record(messageId: string, facts: readonly RememberedFact[]): void {
    this.put(messageId, facts.map((f) => ({ factId: f.factId, text: f.text })));
  }

  /** A remember replaced these facts: no reply keeps them. */
  dropReplaced(factIds: readonly string[]): void {
    if (factIds.length === 0) return;
    const gone = new Set(factIds);
    this.dropWhere((f) => gone.has(f.factId));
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
 * The slots are read once; each event then costs a binary search over the running maximum of
 * createdAt (its first index reaching an event's time is the first slot at or after that time).
 */
export function slotFinder(slots: readonly Pick<TurnSlot, "createdAt">[]): (eventAt: number) => number {
  const reach: number[] = [];
  for (const s of slots) reach.push(Math.max(reach[reach.length - 1] ?? -Infinity, s.createdAt));
  return (eventAt) => {
    let lo = 0;
    let hi = reach.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (reach[mid]! >= eventAt) hi = mid;
      else lo = mid + 1;
    }
    return lo < reach.length ? lo : -1;
  };
}

/** A turn is a user message and the reply right after it in the same session. */
function isTurn(user: TurnSlot | undefined, reply: TurnSlot | undefined): boolean {
  return user?.role === "user" && reply?.role === "assistant" && reply.sessionId === user.sessionId;
}

/**
 * Ties each durable memory-action event to the reply of its turn (eventSlot): the first stored
 * message at or after the event is that turn's user message; the reply right after it (same
 * session) gets the event. An event whose turn stored no reply (a failed turn), or that may
 * belong to a turn cut off before the tail (`tailComplete` false and the event lands on the
 * first entry), is left out rather than given to the wrong reply. Events keep their order.
 */
export function eventsByReply<E extends { created_at: number }>(
  entries: readonly TailEntry[],
  events: readonly E[],
  tailComplete: boolean,
): Map<string, E[]> {
  const out = new Map<string, E[]>();
  const slots = entries.map((e) => ({ role: e.message.role, sessionId: e.sessionId, createdAt: e.createdAt }));
  const slotOf = slotFinder(slots);
  for (const ev of events) {
    const at = slotOf(ev.created_at);
    if (at < 0 || (at === 0 && !tailComplete)) continue;
    if (!isTurn(slots[at], slots[at + 1])) continue;
    const reply = entries[at + 1]!;
    const list = out.get(reply.id) ?? [];
    list.push(ev);
    out.set(reply.id, list);
  }
  return out;
}

/** eventsByReply, each event as the tool it was (name and outcome only). */
export function auditActionsByReply(
  entries: readonly TailEntry[],
  events: readonly MemoryActionEventRow[],
  tailComplete: boolean,
): Map<string, TurnAction[]> {
  const out = new Map<string, TurnAction[]>();
  for (const [id, list] of eventsByReply(entries, events, tailComplete)) {
    out.set(id, list.map((ev) => ({
      tool: ev.action === "forget" ? "memory_forget" : "memory_remember",
      outcome: ev.outcome === "applied" ? "done" : "failed",
    })));
  }
  return out;
}

/**
 * The events of the turn that `slots[index]` is part of (its user message and that message's
 * reply), by the same rule as auditActionsByReply: an event belongs to the message slotFinder
 * finds for it. Each event's slot is computed once per call; the returned lookup is then cheap
 * per message. Used to scrub forgotten messages' turns from the audit trail.
 */
export function turnEvents<E extends { created_at: number }>(slots: readonly TurnSlot[], events: readonly E[]): (index: number) => E[] {
  const slotOf = slotFinder(slots);
  const bySlot = new Map<number, E[]>();
  for (const ev of events) {
    const at = slotOf(ev.created_at);
    if (at < 0) continue;
    const list = bySlot.get(at) ?? [];
    list.push(ev);
    bySlot.set(at, list);
  }
  return (index) => {
    let first = index;
    let last = index;
    if (isTurn(slots[index - 1], slots[index])) first = index - 1;
    else if (isTurn(slots[index], slots[index + 1])) last = index + 1;
    const out: E[] = [];
    for (let at = first; at <= last; at++) out.push(...(bySlot.get(at) ?? []));
    return out;
  };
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
