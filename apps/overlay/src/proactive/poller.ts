/**
 * Polls the daemon's speak-first outbox (spec proactivity-speak-first D6) and hands new items to
 * the window when it is free. No push channel exists outside an open voice socket, and the frozen
 * protocol is not touched, so the main window asks every POLL_MS (loopback, trivial cost).
 *
 * An item waits in a small queue while a turn is on screen; it is dropped if it waited longer
 * than MAX_WAIT_MS. Nothing is said for an item before its card is on screen: the widget posts
 * "shown", and only then may the daemon speak (ADR-0022 §4, cue first).
 */
import { fetchOutbox, type OutboxItem, type ProactiveApiDeps } from "./api.js";

export const POLL_MS = 10_000;
export const MAX_WAIT_MS = 15 * 60_000;
const MAX_QUEUE = 10;

export interface PollerDeps {
  api: ProactiveApiDeps;
  /** True when the card window shows nothing else (no turn, no picker, no app). */
  canShow(): boolean;
  show(item: OutboxItem): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export class ProactivePoller {
  private epoch: string | null = null;
  private after = 0;
  private queue: { item: OutboxItem; at: number }[] = [];
  /** When each item of this epoch first arrived: a requeued item keeps its age, so it expires. */
  private readonly firstSeen = new Map<string, number>();
  private timer: unknown = null;
  private running = false;
  private inFlight = false;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(private readonly deps: PollerDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** One poll, then show what can be shown. Exposed for tests and for "the window is free now". */
  async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const r = await fetchOutbox(this.deps.api, { epoch: this.epoch, after: this.after });
      if (r !== null) {
        // A new epoch is a restarted daemon: its seq starts again, so the cursor does too.
        // Its old items are gone too (their ids would answer 404), so the queue is dropped.
        if (r.epoch !== this.epoch) {
          this.epoch = r.epoch;
          this.after = 0;
          this.queue = [];
          this.firstSeen.clear();
        }
        for (const item of r.items) {
          if (item.seq <= this.after) continue;
          this.after = item.seq;
          const at = this.now();
          this.firstSeen.set(item.id, at);
          this.queue.push({ item, at });
        }
        this.queue = this.queue.slice(-MAX_QUEUE);
      }
      this.drain();
    } finally {
      this.inFlight = false;
      if (this.running) this.timer = this.setTimer(() => void this.tick(), POLL_MS);
    }
  }

  /**
   * The window could not take this item (onboarding, a lost event, a turn drew over it): show it
   * again later. It keeps its first arrival time, so a card that keeps failing still expires; an
   * item of an older epoch (the daemon restarted) is gone and is not taken back.
   */
  requeue(item: OutboxItem): void {
    const at = this.firstSeen.get(item.id);
    if (at === undefined || this.queue.some((q) => q.item.id === item.id)) return;
    this.queue.unshift({ item, at });
    this.queue = this.queue.slice(0, MAX_QUEUE);
  }

  /** Show the oldest waiting item if the window is free; the rest follow as each card closes. */
  drain(): void {
    const now = this.now();
    this.queue = this.queue.filter((q) => now - q.at <= MAX_WAIT_MS);
    for (const [id, at] of this.firstSeen) if (now - at > MAX_WAIT_MS) this.firstSeen.delete(id);
    if (this.queue.length === 0 || !this.deps.canShow()) return;
    const next = this.queue.shift();
    if (next) this.deps.show(next.item);
  }
}
