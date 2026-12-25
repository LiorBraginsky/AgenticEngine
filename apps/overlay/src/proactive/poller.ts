import { fetchOutbox, type OutboxItem, type ProactiveApiDeps } from "./api.js";
import { background } from "../lifecycle/background.js";

export const POLL_MS = 10_000;
export const MAX_WAIT_MS = 15 * 60_000;
const MAX_QUEUE = 10;

export interface CardStage {
  turnRunning: boolean;
  paletteOpen: boolean;
  cardShown: boolean;
  widgetHasContent: boolean;
  widgetVisible: boolean;
}

export function canShowCard(s: CardStage): boolean {
  const widgetIsFree = !s.widgetHasContent || !s.widgetVisible;
  return !s.turnRunning && !s.paletteOpen && !s.cardShown && widgetIsFree;
}

export interface PollerDeps {
  api: ProactiveApiDeps;
  canShow(): boolean;
  show(item: OutboxItem): void;
  arrived?(item: OutboxItem): void;
  seen?(item: OutboxItem): boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export class ProactivePoller {
  private epoch: string | null = null;
  private after = 0;
  private queue: { item: OutboxItem; at: number }[] = [];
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
    background(this.tick(), "proactive/poller");
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const r = await fetchOutbox(this.deps.api, { epoch: this.epoch, after: this.after });
      if (r !== null) {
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
          if (!(item.trigger.kind === "task" && item.state === "spoken")) this.queue.push({ item, at });
          this.deps.arrived?.(item);
        }
        this.queue = this.queue.slice(-MAX_QUEUE);
      }
      this.drain();
    } finally {
      this.inFlight = false;
      if (this.running) this.timer = this.setTimer(() => background(this.tick(), "proactive/poller"), POLL_MS);
    }
  }

  requeue(item: OutboxItem): void {
    const at = this.firstSeen.get(item.id);
    if (at === undefined || this.queue.some((q) => q.item.id === item.id)) return;
    this.queue.unshift({ item, at });
    this.queue = this.queue.slice(0, MAX_QUEUE);
  }

  drain(): void {
    const now = this.now();
    this.queue = this.queue.filter((q) => now - q.at <= MAX_WAIT_MS && this.deps.seen?.(q.item) !== true);
    for (const [id, at] of this.firstSeen) if (now - at > MAX_WAIT_MS) this.firstSeen.delete(id);
    if (this.queue.length === 0 || !this.deps.canShow()) return;
    const next = this.queue.shift();
    if (next) this.deps.show(next.item);
  }
}
