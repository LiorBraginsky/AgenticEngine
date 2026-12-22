import type { ReplyTextEvent } from "../providers/index.js";
export type { ReplyTextEvent };

type Listener = (ev: ReplyTextEvent) => void;

interface Entry {
  events: ReplyTextEvent[];
  bufferedChars: number;
  listener: Listener | undefined;
  done: boolean;
  expireTimer: ReturnType<typeof setTimeout> | undefined;
}

export interface ReplyTapOptions {
  keepMs?: number;
  maxEntries?: number;
  maxBufferedChars?: number;
}

export class ReplyTap {
  private readonly entries = new Map<string, Entry>();
  private readonly keepMs: number;
  private readonly maxEntries: number;
  private readonly maxBufferedChars: number;

  constructor(opts: ReplyTapOptions = {}) {
    this.keepMs = opts.keepMs ?? 30_000;
    this.maxEntries = opts.maxEntries ?? 16;
    this.maxBufferedChars = opts.maxBufferedChars ?? 8_000;
  }

  publish(id: string, ev: ReplyTextEvent): void {
    let e = this.entries.get(id);
    if (!e) {
      if (ev.type === "done") return;
      e = { events: [], bufferedChars: 0, listener: undefined, done: false, expireTimer: undefined };
      this.entries.set(id, e);
      this.evictOldest();
      this.arm(id, e);
    }
    if (e.done) return;
    if (ev.type === "done") e.done = true;
    if (e.listener) {
      this.deliver(e.listener, ev);
      if (e.done) this.drop(id);
      return;
    }
    if (ev.type === "delta") {
      if (e.bufferedChars + ev.text.length > this.maxBufferedChars) return;
      e.bufferedChars += ev.text.length;
    }
    e.events.push(ev);
  }

  subscribe(id: string, listener: Listener): () => void {
    let e = this.entries.get(id);
    if (!e) {
      e = { events: [], bufferedChars: 0, listener: undefined, done: false, expireTimer: undefined };
      this.entries.set(id, e);
      this.evictOldest();
      this.arm(id, e);
    }
    const entry = e;
    entry.listener = listener;
    if (entry.expireTimer) clearTimeout(entry.expireTimer);
    entry.expireTimer = undefined;
    const backlog = entry.events;
    entry.events = [];
    entry.bufferedChars = 0;
    for (const ev of backlog) this.deliver(listener, ev);
    if (entry.done) this.drop(id);
    return () => {
      if (this.entries.get(id) === entry && entry.listener === listener) this.drop(id);
    };
  }

  clear(): void {
    for (const id of [...this.entries.keys()]) this.drop(id);
  }

  get size(): number {
    return this.entries.size;
  }

  private deliver(listener: Listener, ev: ReplyTextEvent): void {
    try {
      listener(ev);
    } catch (err) {
      console.error("[voice] reply listener failed:", err instanceof Error ? err.name : "error");
    }
  }

  private arm(id: string, e: Entry): void {
    e.expireTimer = setTimeout(() => {
      if (this.entries.get(id) === e) this.drop(id);
    }, this.keepMs);
  }

  private drop(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (e.expireTimer) clearTimeout(e.expireTimer);
    this.entries.delete(id);
  }

  private evictOldest(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      this.drop(oldest);
    }
  }
}
