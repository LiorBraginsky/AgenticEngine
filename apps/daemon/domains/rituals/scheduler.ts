import { background } from "@agentic/kernel";
import type { CardWatch, ProactivityPort } from "../proactivity/index.js";
import type { Commitment, Ritual, RitualStore } from "./store.js";

export const TICK_MS = 30_000;
export const GRACE_MS = 2 * 60 * 60_000;
const MAX_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
const REMINDERS_WAITING = 15;
const LAST_TICK_KEY = "scheduler.lastTick";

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
  private readonly offered = new Map<string, { dueAt: number | null; waiting: boolean }>();

  constructor(private readonly opts: SchedulerOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    const tick = (): void => background(this.tick(), "rituals");
    tick();
    this.timer = setInterval(tick, this.opts.tickMs ?? TICK_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  tick(): Promise<void> {
    this.running ??= this.doTick().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private offerReminder(c: Commitment): () => Promise<void> {
    const mine = { dueAt: c.dueAt, waiting: true };
    this.offered.set(c.id, mine);
    const forget = (): void => {
      mine.waiting = false;
      if (this.offered.get(c.id) === mine) this.offered.delete(c.id);
    };
    const reminded = (): void => {
      mine.waiting = false;
      this.reminded(c);
    };
    const watch: CardWatch = { seen: reminded, gone: forget, wanted: () => this.isWanted(c) };
    return async () => {
      const offer = { trigger: { kind: "reminder", id: c.id, label: c.text }, text: c.text, action: { kind: "open_commitments" } } as const;
      const { delivered, reason } = await this.opts.proactivity().offer(offer, watch);
      if (delivered !== "dropped") return;
      if (reason === "stopping" || reason === "error") forget();
      else reminded();
    };
  }

  private isWanted(c: Commitment): boolean {
    try {
      const now = this.opts.store.getCommitment(c.id);
      return now?.status === "open" && !now.reminded && now.dueAt === c.dueAt;
    } catch {
      return true;
    }
  }

  private isRunDue(runId: string): boolean {
    try {
      return this.opts.store.getRun(runId)?.status === "due";
    } catch {
      return true;
    }
  }

  private reminded(c: Commitment): void {
    try {
      if (this.opts.store.getCommitment(c.id)?.dueAt !== c.dueAt) return;
      this.opts.store.markReminded(c.id);
      this.offered.delete(c.id);
    } catch (err) {
      console.error("[rituals] a reminder was not marked as seen:", err instanceof Error ? err.message : "non-Error thrown");
    }
  }

  private async doTick(): Promise<void> {
    const { store } = this.opts;
    const now = this.now();
    const saved = Number(store.getMeta(LAST_TICK_KEY));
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
            }, { seen: () => {}, gone: () => {}, wanted: () => this.isRunDue(run.id) }),
          );
        }
      }
    }
    const waiting = [...this.offered.values()].filter((o) => o.waiting).length;
    const due = store.dueUnreminded(now).filter((c) => this.offered.get(c.id)?.dueAt !== c.dueAt);
    for (const c of due.slice(0, Math.max(0, REMINDERS_WAITING - waiting))) offers.push(this.offerReminder(c));
    for (const offer of offers) {
      try {
        await offer();
      } catch (err) {
        console.error("[rituals] offer failed (non-fatal):", err instanceof Error ? err.message : "non-Error thrown");
      }
    }
  }
}
