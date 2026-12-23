import type { RememberedFact, SessionMessage, TailMeta, TurnAction } from "./memory-provider.js";
import type { MemoryActionEventRow } from "./store.js";

export interface TailEntry extends TailMeta {
  message: SessionMessage;
}

const MAX_THREADS = 20;
const MAX_REPLIES_PER_THREAD = 60;

export class ReplyActionLog {
  private readonly threads = new Map<string, Map<string, readonly TurnAction[]>>();

  record(threadId: string, messageId: string, actions: readonly TurnAction[]): void {
    if (actions.length === 0) return;
    const replies = this.threads.get(threadId) ?? new Map<string, readonly TurnAction[]>();
    this.threads.delete(threadId);
    this.threads.set(threadId, replies);
    replies.set(messageId, actions.map((a) => ({ tool: a.tool, outcome: a.outcome })));
    while (replies.size > MAX_REPLIES_PER_THREAD) replies.delete(replies.keys().next().value!);
    while (this.threads.size > MAX_THREADS) this.threads.delete(this.threads.keys().next().value!);
  }

  forThread(threadId: string): ReadonlyMap<string, readonly TurnAction[]> | undefined {
    return this.threads.get(threadId);
  }
}

const MAX_RECALLED_REPLIES = 500;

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

  protected dropWhere(gone: (item: T) => boolean): void {
    for (const [id, items] of this.replies) {
      const kept = items.filter((i) => !gone(i));
      if (kept.length === items.length) continue;
      if (kept.length === 0) this.replies.delete(id);
      else this.replies.set(id, kept);
    }
  }
}

export class RecalledFactLog extends ReplyFactLog<string> {
  record(messageId: string, factIds: readonly string[]): void {
    this.put(messageId, [...new Set(factIds)]);
  }
}

export class RememberedFactLog extends ReplyFactLog<RememberedFact> {
  record(messageId: string, facts: readonly RememberedFact[]): void {
    this.put(messageId, facts.map((f) => ({ factId: f.factId, text: f.text })));
  }

  dropReplaced(factIds: readonly string[]): void {
    if (factIds.length === 0) return;
    const gone = new Set(factIds);
    this.dropWhere((f) => gone.has(f.factId));
  }
}

export interface TurnSlot {
  role: "user" | "assistant";
  sessionId: string;
  createdAt: number;
}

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

function isTurn(user: TurnSlot | undefined, reply: TurnSlot | undefined): boolean {
  return user?.role === "user" && reply?.role === "assistant" && reply.sessionId === user.sessionId;
}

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

export function withReplyActions(
  entries: readonly TailEntry[],
  logged: ReadonlyMap<string, readonly TurnAction[]> | undefined,
  audited: ReadonlyMap<string, readonly TurnAction[]>,
  saved: ReadonlyMap<string, readonly string[]> = new Map(),
): SessionMessage[] {
  return entries.map((e) => {
    if (e.message.role !== "assistant") return e.message;
    const actions = logged?.get(e.id) ?? audited.get(e.id);
    if (!actions || actions.length === 0) return e.message;
    const savedFactIds = saved.get(e.id);
    return { ...e.message, actions, ...(savedFactIds ? { savedFactIds } : {}) };
  });
}
