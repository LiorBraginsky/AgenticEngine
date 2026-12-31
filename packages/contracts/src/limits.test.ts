import { expect, test } from "bun:test";
import { monthStart, spendOf } from "./limits.js";
import type { UsageRow } from "./route-io/index.js";

const row = (activity: UsageRow["activity"], billing: UsageRow["billing"], usd: number | null, unknownCalls = 0): UsageRow => ({
  provider: "p", model: "m", endpoint: null, activity, billing, calls: 1,
  tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, unknownCalls: 0 },
  cost: { usd, unknownCalls },
});

test("only paid calls with a known price are money; rituals are background work, and calls with no price are counted apart", () => {
  const spend = spendOf([
    row("task", "metered", 1.5), row("ritual", "metered", 0.25), row("conversation", "metered", 0.5, 2), row("memory", "metered", null, 3),
    row("task", "local", 0), row("conversation", "plan", null),
  ]);
  expect(spend).toStrictEqual({ usd: { total: 2.25, task: 1.75, conversation: 0.5, memory: 0 }, unknownCalls: 5 });
});

test("a month starts at local midnight of its first day", () => {
  expect(monthStart(new Date(2026, 11, 31, 23, 59))).toBe(new Date(2026, 11, 1).getTime());
  expect(monthStart(new Date(2027, 0, 1))).toBe(new Date(2027, 0, 1).getTime());
});
