/**
 * ReplyTap: the brain's reply text as it streams, handed to the voice session in the daemon so
 * speech can start at the first finished sentence instead of after the whole reply (voice
 * latency, spec voice-in-app-v1 "Known limits"). Nothing crosses the frozen overlay protocol:
 * the provider publishes through an in-process hook keyed by the overlay's client_session_id,
 * and the overlay tells its voice socket which voice turn that id belongs to (`turn_link`).
 *
 * In memory only, bounded, never logged. Events published before anyone subscribes are kept
 * briefly (the link can arrive after the first words), then dropped.
 */

export type ReplyTextEvent =
  | { type: "delta"; text: string }
  /**
   * One model round finished; `toolUse` means more rounds follow. `tools`: the tool names that
   * round calls (captions show what the Engine is doing; names only, never arguments).
   */
  | { type: "round_end"; toolUse: boolean; tools?: string[] }
  /** The reply is complete (or failed): no more events for this id. */
  | { type: "done" };

type Listener = (ev: ReplyTextEvent) => void;

interface Entry {
  events: ReplyTextEvent[];
  bufferedChars: number;
  listener: Listener | undefined;
  done: boolean;
  expireTimer: ReturnType<typeof setTimeout> | undefined;
}

export interface ReplyTapOptions {
  /** How long a finished or unclaimed reply is kept for a late subscriber. */
  keepMs?: number;
  /** At most this many replies are tracked; the oldest goes first. */
  maxEntries?: number;
  /** Buffered text per reply before anyone subscribed; later deltas are dropped. */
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
      if (ev.type === "done") return; // nothing was said and nobody listens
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

  /** Replays what was buffered, then streams. One listener per id; returns an unsubscribe. */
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
    // A subscribed reply lives until it is done or unsubscribed, however long its tool rounds take.
    if (entry.expireTimer) clearTimeout(entry.expireTimer);
    entry.expireTimer = undefined;
    const backlog = entry.events;
    entry.events = [];
    entry.bufferedChars = 0;
    for (const ev of backlog) this.deliver(listener, ev);
    if (entry.done) this.drop(id);
    return () => {
      // Only the current listener may drop the entry (a newer subscriber replaced this one).
      if (this.entries.get(id) === entry && entry.listener === listener) this.drop(id);
    };
  }

  /** Daemon stop / tests. */
  clear(): void {
    for (const id of [...this.entries.keys()]) this.drop(id);
  }

  get size(): number {
    return this.entries.size;
  }

  /** A voice-side failure must never fail the brain turn that publishes. */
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
