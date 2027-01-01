import { fetchOutbox, type OutboxItem, type ProactiveApiDeps } from "./api.js";
import { background } from "../lifecycle/background.js";

export const POLL_MS = 10_000;
export const MAX_WAIT_MS = 15 * 60_000;
export const LASTING_MS = 12 * 60 * 60_000;
const MAX_QUEUE = 20;

function waitsUntil(item: OutboxItem, now: number): number {
  const lasting = item.trigger.kind === "reminder" || item.trigger.kind === "ritual";
  return lasting ? Date.parse(item.createdAt) + LASTING_MS : now + MAX_WAIT_MS;
}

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
  waiting?(count: number): void;
  arrived?(item: OutboxItem): void;
  seen?(item: OutboxItem): boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export class ProactivePoller {
  private epoch: string | null = null;
  private after = 0;
  private queue: { item: OutboxItem; until: number }[] = [];
  private readonly waits = new Map<string, number>();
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
      const after = Math.min(this.after, ...this.queue.map((q) => q.item.seq - 1));
      const r = await fetchOutbox(this.deps.api, { epoch: this.epoch, after });
      if (r !== null) {
        if (r.epoch !== this.epoch) {
          this.epoch = r.epoch;
          this.after = 0;
          this.queue = [];
          this.waits.clear();
        }
        const kept = new Set(r.items.map((i) => i.id));
        this.queue = this.queue.filter((q) => q.item.seq <= after || kept.has(q.item.id));
        for (const item of r.items) {
          if (item.seq <= this.after) continue;
          this.after = item.seq;
          const until = waitsUntil(item, this.now());
          this.waits.set(item.id, until);
          if (!(item.trigger.kind === "task" && item.state === "spoken")) this.queue.push({ item, until });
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
    const until = this.waits.get(item.id);
    if (until === undefined || this.queue.some((q) => q.item.id === item.id)) return;
    this.queue.unshift({ item, until });
    this.queue = this.queue.slice(0, MAX_QUEUE);
  }

  drain(): void {
    const now = this.now();
    this.queue = this.queue.filter((q) => now <= q.until && this.deps.seen?.(q.item) !== true);
    for (const [id, until] of this.waits) if (now > until) this.waits.delete(id);
    const next = this.queue.length > 0 && this.deps.canShow() ? this.queue.shift() : undefined;
    if (next) this.deps.show(next.item);
    this.deps.waiting?.(this.queue.length);
  }
}
