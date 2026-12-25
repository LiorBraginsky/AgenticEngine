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
