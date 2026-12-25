import {
  DEFAULT_LIMIT_ACTION, holdsWork, type LimitKey, limitText, marked, type MonthLimits, type MonthMark, monthName, monthStart, type ProactiveAction, reachedLimits, spendOf, type UsageReply, withMark,
} from "@agentic/contracts";
import type { SettingsStore } from "./store.js";

const OF: Readonly<Record<LimitKey, string>> = { total: "this month", task: "tasks this month", conversation: "conversation this month", memory: "memory this month" };
const HELD: Readonly<Record<Exclude<LimitKey, "conversation">, string>> = { total: "tasks and memory wait", task: "tasks wait", memory: "memory waits" };
const CHECK_MS = 10 * 60_000;

export const HELD_GROUPS = ["task", "memory"] as const;
export type HeldGroup = (typeof HELD_GROUPS)[number];

export interface ReachedLimit {
  key: LimitKey;
  label: string;
  text: string;
  action: Extract<ProactiveAction, { kind: "open_limits" }>;
}

export interface MonthLimitsDeps {
  settings: Pick<SettingsStore, "get" | "save">;
  usage: (from: number) => UsageReply | undefined;
  tell: (reached: ReachedLimit) => void;
  free?: (group: HeldGroup) => void;
  now?: () => number;
}

export class MonthLimitsWatch {
  private told: MonthMark | undefined;
  private asked: MonthMark | undefined;
  private held = new Set<HeldGroup>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: MonthLimitsDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    const { limits } = this.deps.settings.get();
    const stops = (limits?.reached ?? DEFAULT_LIMIT_ACTION) !== "tell";
    this.held = new Set(HELD_GROUPS.filter((g) => stops && (limits?.usd[g] ?? limits?.usd.total) !== undefined));
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.timer.unref();
    this.check();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  waits(group: HeldGroup): boolean {
    const { limits } = this.deps.settings.get();
    const month = this.month();
    return this.reached(limits).some(({ key, limit }) => (key === group || key === "total") && holdsWork(limits, month, key, limit));
  }

  check(): void {
    const month = this.month();
    for (const { key, limit } of this.reached(this.deps.settings.get().limits)) this.news(month, key, limit);
    for (const group of HELD_GROUPS) {
      const waits = this.waits(group);
      if (waits) this.held.add(group);
      else if (this.held.delete(group)) this.deps.free?.(group);
    }
  }

  private news(month: string, key: LimitKey, limit: number): void {
    const settings = this.deps.settings.get();
    const { limits } = settings;
    if (limits === undefined) return;
    const holds = key !== "conversation" && holdsWork(limits, month, key, limit);
    const asks = holds && (limits.reached ?? DEFAULT_LIMIT_ACTION) === "ask";
    if (marked(asks ? this.asked : this.told, month, key, limit) || (!asks && marked(limits.told, month, key, limit))) return;
    if (asks) this.asked = withMark(this.asked, month, key, limit);
    this.told = withMark(this.told, month, key, limit);
    if (!marked(limits.told, month, key, limit)) {
      const saved = this.deps.settings.save({ ...settings, limits: { ...limits, told: withMark(limits.told, month, key, limit) } });
      if (!saved.ok) console.error("[limits] could not save that a limit was told");
    }
    const next = new Date(this.now());
    next.setMonth(next.getMonth() + 1, 1);
    const until = asks ? "for your answer" : `until ${next.toLocaleDateString("en-GB", { month: "long" })}`;
    this.deps.tell({
      key,
      label: `${OF[key][0]!.toUpperCase()}${OF[key].slice(1)}`,
      text: `You reached your ${limitText(limit)} limit for ${OF[key]}${holds ? `, so ${HELD[key]} ${until}` : ""}.`,
      action: { kind: "open_limits", ...(asks ? { ask: { limit: key, month, usd: limit } } : {}) },
    });
  }

  private month(): string {
    return monthName(new Date(this.now()));
  }

  private reached(limits: MonthLimits | undefined): { key: LimitKey; limit: number }[] {
    if (Object.values(limits?.usd ?? {}).every((usd) => usd === undefined)) return [];
    return reachedLimits(limits, spendOf(this.deps.usage(monthStart(new Date(this.now())))?.rows ?? []).usd);
  }
}
