import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MonthLimits, UsageRow } from "@agentic/contracts";
import { MonthLimitsWatch } from "./month-limits.js";
import { SettingsStore } from "./store.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "month-limits-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const paid = (activity: UsageRow["activity"], usd: number): UsageRow => ({
  provider: "p", model: "m", endpoint: null, activity, billing: "metered", calls: 1,
  tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, unknownCalls: 0 }, cost: { usd, unknownCalls: 0 },
});

function watch(usd: MonthLimits["usd"]) {
  const settings = new SettingsStore(dir);
  settings.save({ ...settings.get(), limits: { ...settings.get().limits, usd } });
  const at = { now: new Date(2026, 11, 25, 12).getTime(), from: 0 };
  const rows: UsageRow[] = [];
  const said: string[] = [];
  const open = (): MonthLimitsWatch => new MonthLimitsWatch({ settings, now: () => at.now, usage: (from) => { at.from = from; return { since: 1, rows }; }, tell: ({ text }) => said.push(text) });
  return { settings, at, rows, said, open, limits: open(), limit: (next: MonthLimits["usd"]) => settings.save({ ...settings.get(), limits: { ...settings.get().limits, usd: next } }) };
}

test("a reached limit is told once in a month, also after a restart, and again when a raised one is reached", () => {
  const w = watch({ task: 2, conversation: 5 });
  w.rows.push(paid("task", 1.5));
  w.limits.check();
  expect(w.said).toStrictEqual([]);
  w.rows.push(paid("ritual", 0.5));
  w.limits.check();
  w.limits.check();
  w.open().check();
  expect(w.said).toStrictEqual(["You reached your $2 limit for tasks this month."]);
  w.limit({ task: 2.5 });
  w.limits.check();
  expect(w.said).toHaveLength(1);
  w.rows.push(paid("task", 1));
  w.limits.check();
  expect(w.said.slice(1)).toStrictEqual(["You reached your $2.50 limit for tasks this month."]);
});

test("a new month counts from its own first day and tells again", () => {
  const w = watch({ total: 1 });
  w.rows.push(paid("conversation", 1));
  w.limits.check();
  expect(w.at.from).toBe(new Date(2026, 11, 1).getTime());
  w.at.now = new Date(2027, 0, 2).getTime();
  w.limits.check();
  expect(w.at.from).toBe(new Date(2027, 0, 1).getTime());
  expect(w.said).toStrictEqual(["You reached your $1 limit for this month.", "You reached your $1 limit for this month."]);
});

test("with no limit nothing is counted and nothing is told", () => {
  const w = watch({});
  w.rows.push(paid("task", 500));
  w.limits.check();
  expect([w.at.from, w.said]).toStrictEqual([0, []]);
});
