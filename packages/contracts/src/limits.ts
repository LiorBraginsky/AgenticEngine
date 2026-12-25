import type { ModelActivity, UsageRow } from "./route-io/usage.js";

export const SILENCE_MINUTES = [1, 2, 5, 10, "never"] as const;
export type SilenceMinutes = (typeof SILENCE_MINUTES)[number];
export const DEFAULT_SILENCE_MINUTES = 2 satisfies SilenceMinutes;

export const SPEND_GROUPS = ["task", "conversation", "memory"] as const;
export type SpendGroup = (typeof SPEND_GROUPS)[number];

const GROUP_OF: Readonly<Record<ModelActivity, SpendGroup>> = { task: "task", ritual: "task", conversation: "conversation", memory: "memory" };

export interface Spend {
  usd: Record<SpendGroup | "total", number>;
  unknownCalls: number;
}

export function spendOf(rows: readonly UsageRow[]): Spend {
  const spend: Spend = { usd: { total: 0, task: 0, conversation: 0, memory: 0 }, unknownCalls: 0 };
  for (const { activity, billing, cost } of rows) {
    if (billing !== "metered") continue;
    spend.usd.total += cost.usd ?? 0;
    spend.usd[GROUP_OF[activity]] += cost.usd ?? 0;
    spend.unknownCalls += cost.unknownCalls;
  }
  return spend;
}

export const monthStart = (now: Date): number => new Date(now.getFullYear(), now.getMonth(), 1).getTime();

export const LIMIT_KEYS = ["total", ...SPEND_GROUPS] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type LimitAmounts = { [K in LimitKey]?: number | undefined };
export const LIMIT_CHOICES = [2, 5, 10, 20, 50, 100] as const;
export const MAX_LIMIT_USD = 100_000;

export interface MonthMark {
  month: string;
  usd: LimitAmounts;
}

export interface MonthLimits {
  usd: LimitAmounts;
  told?: MonthMark | undefined;
}

export const monthName = (now: Date): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

export const limitText = (usd: number): string => `$${Number.isInteger(usd) ? usd.toLocaleString("en-US") : usd.toFixed(2)}`;

export function marked(mark: MonthMark | undefined, month: string, key: LimitKey, limit: number): boolean {
  return mark?.month === month && (mark.usd[key] ?? 0) >= limit;
}

export function withMark(mark: MonthMark | undefined, month: string, key: LimitKey, limit: number): MonthMark {
  return { month, usd: { ...(mark?.month === month ? mark.usd : {}), [key]: limit } };
}
