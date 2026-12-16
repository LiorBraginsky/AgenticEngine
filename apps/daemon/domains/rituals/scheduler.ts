/**
 * Ritual scheduler (spec rituals-and-commitments §2).
 *
 * One timer; each tick looks at (lastTick, now] and records every ritual occurrence in it as a
 * run (unique per ritual + time, so restarts never duplicate). A fresh occurrence (within the grace
 * window) is `due` and offered to proactivity; an older one (the Mac slept) is `missed`, silently.
 * Open commitments whose due time passed are offered as reminders once. The scheduler never
 * decides spoken vs card: ProactivityPort does (ADR-0022).
 */
import type { ProactivityPort } from "../proactivity/types.js";
import type { Ritual, RitualStore } from "./store.js";

export const TICK_MS = 30_000;
export const GRACE_MS = 2 * 60 * 60_000;
/** A longer gap (the Mac was off for weeks) only looks back this far. */
const MAX_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
const LAST_TICK_KEY = "scheduler.lastTick";

/** Local wall-clock occurrences of a ritual in (fromExclusive, toInclusive], oldest first. */
export function occurrencesBetween(ritual: Pick<Ritual, "times" | "days">, fromExclusive: number, toInclusive: number): number[] {
  if (toInclusive <= fromExclusive) return [];
  const out: number[] = [];
  const day = new Date(fromExclusive);
  day.setHours(0, 0, 0, 0);
  while (day.getTime() <= toInclusive) {
    if (ritual.days.length === 0 || ritual.days.includes(day.getDay())) {
      for (const t of ritual.times) {
        const [h, m] = t.split(":").map(Number) as [number, number];
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0).getTime();
        if (at > fromExclusive && at <= toInclusive) out.push(at);
      }
    }
    day.setDate(day.getDate() + 1);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

export interface SchedulerOptions {
  store: RitualStore;
  proactivity: () => ProactivityPort;
  now?: () => number;
  tickMs?: number;
}

export class RitualScheduler {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;
  private readonly now: () => number;

  constructor(private readonly opts: SchedulerOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.tickMs ?? TICK_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One pass; serialized (a slow offer never overlaps the next tick). Exposed for tests. */
  tick(): Promise<void> {
    this.running ??= this.doTick().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async doTick(): Promise<void> {
    const { store } = this.opts;
    const now = this.now();
    const saved = Number(store.getMeta(LAST_TICK_KEY));
    // First start: no backfill. A clock that went backwards: start again from now.
    const last = Number.isFinite(saved) && saved > 0 && saved <= now ? Math.max(saved, now - MAX_LOOKBACK_MS) : now;
    store.setMeta(LAST_TICK_KEY, String(now));
    const offers: Array<() => Promise<unknown>> = [];
    for (const ritual of store.listRituals()) {
      if (!ritual.enabled) continue;
      for (const at of occurrencesBetween(ritual, last, now)) {
        const fresh = now - at <= GRACE_MS;
        const run = store.insertRun(ritual.id, at, fresh ? "due" : "missed");
        if (run && fresh) {
          offers.push(() =>
            this.opts.proactivity().offer({
              trigger: { kind: "ritual", id: run.id, label: ritual.name, muteKey: ritual.id },
              text: ritual.purpose !== "" ? `${ritual.name}: ${ritual.purpose}` : ritual.name,
              action: { kind: "start_ritual", runId: run.id },
            }),
          );
        }
      }
    }
    for (const c of store.dueUnreminded(now)) {
      store.markReminded(c.id);
      offers.push(() =>
        this.opts.proactivity().offer({
          trigger: { kind: "reminder", id: c.id, label: c.text },
          text: c.text,
          action: { kind: "open_commitments" },
        }),
      );
    }
    for (const offer of offers) {
      try {
        await offer();
      } catch (err) {
        console.error("[rituals] offer failed (non-fatal):", err instanceof Error ? err.message : "non-Error thrown");
      }
    }
  }
}
