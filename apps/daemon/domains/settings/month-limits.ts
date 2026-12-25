import { LIMIT_KEYS, type LimitKey, limitText, marked, type MonthMark, monthName, monthStart, type Spend, spendOf, type UsageReply, withMark } from "@agentic/contracts";
import type { SettingsStore } from "./store.js";

const OF: Readonly<Record<LimitKey, string>> = { total: "this month", task: "tasks this month", conversation: "conversation this month", memory: "memory this month" };

export interface ReachedLimit {
  key: LimitKey;
  label: string;
  text: string;
}

export interface MonthLimitsDeps {
  settings: Pick<SettingsStore, "get" | "save">;
  usage: (from: number) => UsageReply | undefined;
  tell: (reached: ReachedLimit) => void;
  now?: () => number;
}

export class MonthLimitsWatch {
  private told: MonthMark | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: MonthLimitsDeps) {
    this.now = deps.now ?? Date.now;
  }

  check(): void {
    const month = monthName(new Date(this.now()));
    for (const { key, limit } of this.reached()) {
      const settings = this.deps.settings.get();
      if (settings.limits === undefined || marked(this.told, month, key, limit) || marked(settings.limits.told, month, key, limit)) continue;
      this.told = withMark(this.told, month, key, limit);
      const saved = this.deps.settings.save({ ...settings, limits: { ...settings.limits, told: withMark(settings.limits.told, month, key, limit) } });
      if (!saved.ok) console.error("[limits] could not save that a limit was told");
      this.deps.tell({ key, label: `${OF[key][0]!.toUpperCase()}${OF[key].slice(1)}`, text: `You reached your ${limitText(limit)} limit for ${OF[key]}.` });
    }
  }

  private reached(): { key: LimitKey; limit: number }[] {
    const usd = this.deps.settings.get().limits?.usd ?? {};
    const set = LIMIT_KEYS.flatMap((key) => (usd[key] === undefined ? [] : [{ key, limit: usd[key] }]));
    if (set.length === 0) return [];
    const spent = this.spent();
    return set.filter(({ key, limit }) => spent[key] >= limit);
  }

  private spent(): Spend["usd"] {
    return spendOf(this.deps.usage(monthStart(new Date(this.now())))?.rows ?? []).usd;
  }
}
